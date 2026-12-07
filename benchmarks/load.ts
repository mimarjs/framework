// The load generator of the HTTP benchmarks: closed-loop keep-alive connections over raw sockets, spread over worker
// threads so that the client is never what limits a bare node:http server. Each connection sends one request, waits
// for the whole response, and sends the next; the time from writing a request to reading the end of its response is
// recorded in nanoseconds, so sub-millisecond latencies compare exactly (autocannon, used before, records whole
// milliseconds).
//
//   const result = await load({ port, paths: ['/api/posts'], connections: 50, warmupSeconds: 3, durationSeconds: 10 })
import { connect, type Socket } from 'node:net'
import { availableParallelism } from 'node:os'
import { createHistogram, type RecordableHistogram } from 'node:perf_hooks'
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'

export interface LoadOptions {
    readonly port: number
    readonly host?: string
    /** The paths requested, each connection taking them in turn; repeat a path to weight it. */
    readonly paths: readonly string[]
    readonly connections: number
    readonly warmupSeconds: number
    readonly durationSeconds: number
    /** Send this many requests and stop, recording every one; the warm-up and duration are then not used. */
    readonly requests?: number
    /** Worker threads sending the requests; by default two, or one on a machine with two cores or fewer. */
    readonly threads?: number
    readonly headers?: Readonly<Record<string, string>>
}

export interface LoadResult {
    readonly requests: number
    readonly requestsPerSecond: number
    /** Latencies in milliseconds, to the microsecond. */
    readonly latency: { readonly mean: number; readonly p50: number; readonly p90: number; readonly p99: number; readonly max: number }
    /** Responses with a status other than 2xx, and connections that failed. */
    readonly errors: number
}

interface WorkerSetup {
    readonly options: LoadOptions
    readonly connections: number
    /** This thread's share of `options.requests`. */
    readonly requests: number | null
    /** Where in `paths` this thread's connections start, so that the threads together request every path. */
    readonly offset: number
}

interface WorkerReport {
    readonly histogram: RecordableHistogram
    readonly requests: number
    readonly errors: number
    readonly seconds: number
}

const crlfcrlf = Buffer.from('\r\n\r\n')

/** Runs one thread's connections: a warm-up whose requests are not recorded, then the measured run. */
async function run(setup: WorkerSetup): Promise<WorkerReport> {
    const { options } = setup
    const host = options.host ?? '127.0.0.1'
    const extra = Object.entries(options.headers ?? {})
        .map(([name, value]) => `${name}: ${value}\r\n`)
        .join('')
    const requests = options.paths.map((path) =>
        Buffer.from(`GET ${path} HTTP/1.1\r\nHost: ${host}:${options.port}\r\n${extra}\r\n`, 'latin1'),
    )
    const histogram = createHistogram({ lowest: 1, highest: 60_000_000_000, figures: 3 })
    const quota = setup.requests
    let recording = quota !== null
    let stopping = false
    let sent = 0
    let completed = 0
    let errors = 0
    let measuredFrom = 0
    let measuredTo = 0

    const sockets: Socket[] = []
    const finished: Promise<void>[] = []
    for (let index = 0; index < setup.connections; index++) {
        finished.push(
            new Promise<void>((resolve) => {
                let next = (setup.offset + index) % requests.length
                let started = 0
                let pending: Buffer | null = null
                let bodyLeft = -1
                let status = 0
                const socket = connect({ port: options.port, host, noDelay: true })
                sockets.push(socket)
                const send = () => {
                    if (stopping || (quota !== null && sent >= quota)) {
                        socket.end()
                        return
                    }
                    sent++
                    const request = requests[next]!
                    next = (next + 1) % requests.length
                    started = performance.now()
                    socket.write(request)
                }
                const done = (status: number) => {
                    if (recording) {
                        histogram.record(Math.max(1, Math.round((performance.now() - started) * 1_000_000)))
                        completed++
                        if (status < 200 || status > 299) errors++
                    }
                    send()
                }
                socket.on('connect', send)
                socket.on('data', (chunk: Buffer) => {
                    let data = pending === null ? chunk : Buffer.concat([pending, chunk])
                    pending = null
                    while (data.length > 0) {
                        if (bodyLeft >= 0) {
                            if (data.length < bodyLeft) {
                                bodyLeft -= data.length
                                return
                            }
                            data = data.subarray(bodyLeft)
                            bodyLeft = -1
                            done(status)
                            continue
                        }
                        const end = data.indexOf(crlfcrlf)
                        if (end === -1) {
                            pending = data
                            return
                        }
                        const head = data.toString('latin1', 0, end)
                        status = Number(head.slice(9, 12))
                        const length = /\r\ncontent-length:\s*(\d+)/i.exec(head)
                        if (length === null) {
                            // The servers measured always send Content-Length; anything else is an error.
                            if (recording) errors++
                            socket.destroy()
                            return
                        }
                        bodyLeft = Number(length[1])
                        data = data.subarray(end + 4)
                        if (bodyLeft === 0 && data.length === 0) {
                            bodyLeft = -1
                            done(status)
                            return
                        }
                    }
                })
                socket.on('error', () => {
                    if (recording) errors++
                })
                socket.on('close', () => resolve())
            }),
        )
    }

    if (quota !== null) {
        measuredFrom = performance.now()
        await Promise.all(finished)
        return { histogram, requests: completed, errors, seconds: (performance.now() - measuredFrom) / 1000 }
    }
    await new Promise((resolve) => setTimeout(resolve, options.warmupSeconds * 1000))
    recording = true
    measuredFrom = performance.now()
    await new Promise((resolve) => setTimeout(resolve, options.durationSeconds * 1000))
    recording = false
    measuredTo = performance.now()
    stopping = true
    // A connection waiting on a slow response is closed rather than waited for.
    const closing = setTimeout(() => {
        for (const socket of sockets) socket.destroy()
    }, 5000)
    await Promise.all(finished)
    clearTimeout(closing)
    return { histogram, requests: completed, errors, seconds: (measuredTo - measuredFrom) / 1000 }
}

const milliseconds = (nanoseconds: number) => Math.round(nanoseconds / 1000) / 1000

/** Loads a server with `options.connections` connections and reports its throughput and latencies. */
export async function load(options: LoadOptions): Promise<LoadResult> {
    const threads = Math.max(1, Math.min(options.threads ?? (availableParallelism() > 2 ? 2 : 1), options.connections))
    const reports = await Promise.all(
        Array.from({ length: threads }, (_, thread) => {
            const connections = Math.floor(options.connections / threads) + (thread < options.connections % threads ? 1 : 0)
            const offset = thread * Math.ceil(options.connections / threads)
            const requests =
                options.requests === undefined
                    ? null
                    : Math.floor(options.requests / threads) + (thread < options.requests % threads ? 1 : 0)
            const worker = new Worker(new URL(import.meta.url), {
                workerData: { options, connections, offset, requests } satisfies WorkerSetup,
            })
            return new Promise<WorkerReport>((resolve, reject) => {
                worker.once('message', resolve)
                worker.once('error', reject)
                worker.once('exit', (code) => reject(new Error(`A load generator thread exited with code ${code}.`)))
            })
        }),
    )
    const histogram = createHistogram({ lowest: 1, highest: 60_000_000_000, figures: 3 })
    for (const report of reports) histogram.add(report.histogram)
    const requests = reports.reduce((sum, report) => sum + report.requests, 0)
    const seconds = Math.max(...reports.map((report) => report.seconds))
    return {
        requests,
        requestsPerSecond: Math.round(requests / seconds),
        latency: {
            mean: milliseconds(histogram.mean),
            p50: milliseconds(histogram.percentile(50)),
            p90: milliseconds(histogram.percentile(90)),
            p99: milliseconds(histogram.percentile(99)),
            max: milliseconds(histogram.max),
        },
        errors: reports.reduce((sum, report) => sum + report.errors, 0),
    }
}

if (!isMainThread && parentPort !== null) {
    const report = await run(workerData as WorkerSetup)
    parentPort.postMessage(report)
    parentPort.close()
}
