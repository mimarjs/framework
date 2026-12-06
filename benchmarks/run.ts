// The benchmark harness. One fixed methodology for every HTTP benchmark:
//
//   - the server runs in its own process; the load generator (autocannon) in this one;
//   - a warm-up run, then a measured run, with fixed connection count and duration;
//   - every result records the Node version, the machine and the methodology next to the numbers;
//   - results are compared only with results from the same machine.
//
//   pnpm bench scope            run the scope-overhead benchmark and write results/scope.json
//   pnpm bench overhead         the framework's request overhead (http/app.ts) against bare node:http
//   pnpm bench database         a post list from PostgreSQL (database/app.ts) against a hand-written pg handler;
//                               BENCH_POSTGRES_URL (or TEST_POSTGRES_URL) names the database, whose bench_* tables it
//                               makes and drops
//   pnpm bench websockets       the WebSocket server (websockets/server.ts): memory with 10,000 idle connections, and
//                               the latency of events fanned out to 1,000 of them, from one process and from two
//                               scaled through Redis; BENCH_REDIS_URL (or TEST_REDIS_URL) names the Redis server
//   pnpm bench:check            check the recorded results against budgets.json
import { spawn } from 'node:child_process'
import { createHash, createHmac, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { cpus, totalmem } from 'node:os'
import { join } from 'node:path'
import autocannon from 'autocannon'
import { createClient } from 'redis'
import WebSocket from 'ws'
import { seed, unseed } from './database/seed.ts'

const method = { warmupSeconds: 3, durationSeconds: 10, connections: 50, pipelining: 1 }
const directory = import.meta.dirname

/** The environment of a framework application started for a benchmark. */
const productionEnv = {
    APP_ENV: 'production',
    APP_KEY: `base64:${Buffer.alloc(32, 1).toString('base64')}`,
    APP_URL: 'http://127.0.0.1',
    LOG_CHANNEL: 'null',
}

interface Scenario {
    name: string
    args: string[]
    /** The path requested; `/` when omitted. */
    path?: string
}

interface Measurement {
    scenario: string
    requestsPerSecond: number
    latencyAverage: number
    latencyP50: number
    latencyP99: number
    errors: number
}

function machine() {
    return {
        node: process.version,
        cpu: cpus()[0]?.model ?? 'unknown',
        cores: cpus().length,
        memoryGigabytes: Math.round(totalmem() / 1024 ** 3),
        platform: `${process.platform}/${process.arch}`,
    }
}

interface Started {
    port: number
    stop: () => Promise<void>
}

async function start(scenario: Scenario): Promise<Started> {
    return startProcess([join(directory, 'http', 'server.ts'), ...scenario.args], /listening (\d+)/)
}

async function startProcess(args: string[], ready: RegExp, env: Record<string, string> = {}): Promise<Started> {
    const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'inherit'], env: { PATH: process.env.PATH ?? '', ...env } })
    let output = ''
    const port = await new Promise<number>((resolve, reject) => {
        child.once('error', reject)
        child.once('exit', () => reject(new Error(`The server exited before it was ready: ${output}`)))
        child.stdout.on('data', (chunk: Buffer) => {
            output += chunk.toString()
            const match = ready.exec(output)
            if (match) resolve(Number(match[1]))
        })
    })
    return {
        port,
        stop: () =>
            new Promise<void>((resolve) => {
                child.once('exit', () => resolve())
                child.kill('SIGTERM')
            }),
    }
}

async function load(port: number, seconds: number, path = '/') {
    return autocannon({
        url: `http://127.0.0.1:${port}${path}`,
        connections: method.connections,
        pipelining: method.pipelining,
        duration: seconds,
    })
}

async function measure(scenario: Scenario, server?: Started): Promise<Measurement> {
    server ??= await start(scenario)
    try {
        await load(server.port, method.warmupSeconds, scenario.path)
        const result = await load(server.port, method.durationSeconds, scenario.path)
        return {
            scenario: scenario.name,
            requestsPerSecond: Math.round(result.requests.average),
            latencyAverage: Math.round(result.latency.average * 1000) / 1000,
            latencyP50: result.latency.p50,
            latencyP99: result.latency.p99,
            errors: result.errors + result.non2xx,
        }
    } finally {
        await server.stop()
    }
}

async function scopeBenchmark() {
    const scenarios: Scenario[] = []
    for (const database of [0, 1]) {
        const suffix = database ? ', 1 ms database call' : ''
        scenarios.push({ name: `bare node:http${suffix}`, args: ['--db', String(database)] })
        scenarios.push({ name: `one AsyncLocalStorage.run per request${suffix}`, args: ['--scope', 'run', '--db', String(database)] })
        for (const reads of [5, 20, 50]) {
            scenarios.push({
                name: `${reads} awaited helper calls, no scope${suffix}`,
                args: ['--reads', String(reads), '--db', String(database)],
            })
            scenarios.push({
                name: `${reads} awaited helper calls reading the scope${suffix}`,
                args: ['--scope', 'run', '--reads', String(reads), '--db', String(database)],
            })
        }
    }

    const results: Measurement[] = []
    for (const scenario of scenarios) {
        const measurement = await measure(scenario)
        results.push(measurement)
        console.log(
            `${measurement.scenario}: ${measurement.requestsPerSecond.toLocaleString('en')} req/s, p50 ${measurement.latencyP50} ms, p99 ${measurement.latencyP99} ms`,
        )
    }

    const rate = (name: string) => results.find((result) => result.scenario === name)!.requestsPerSecond
    const cost = (baseline: string, scoped: string) => Math.round((1 - rate(scoped) / rate(baseline)) * 1000) / 10
    const overhead = {
        runOnlyPercent: cost('bare node:http', 'one AsyncLocalStorage.run per request'),
        runOnlyWithDatabasePercent: cost('bare node:http, 1 ms database call', 'one AsyncLocalStorage.run per request, 1 ms database call'),
        reads: Object.fromEntries(
            [5, 20, 50].map((reads) => [
                reads,
                {
                    withoutDatabasePercent: cost(
                        `${reads} awaited helper calls, no scope`,
                        `${reads} awaited helper calls reading the scope`,
                    ),
                    withDatabasePercent: cost(
                        `${reads} awaited helper calls, no scope, 1 ms database call`,
                        `${reads} awaited helper calls reading the scope, 1 ms database call`,
                    ),
                },
            ]),
        ),
    }
    const report = {
        benchmark: 'scope',
        measured: new Date().toISOString().slice(0, 10),
        machine: machine(),
        method: { ...method, loadGenerator: 'autocannon 9, same machine, separate process' },
        note: 'Throughput lost to the scope, in percent, compared with the same server without it. Negative numbers are noise.',
        overhead,
        results,
    }
    writeFileSync(join(directory, 'results', 'scope.json'), `${JSON.stringify(report, null, 4)}\n`)
    console.log(`\nScope overhead (throughput lost): ${JSON.stringify(overhead)}`)
}

async function overheadBenchmark() {
    const bare = await measure({ name: 'bare node:http, JSON', args: [] })
    const hello = await measure(
        { name: 'http/app.ts GET /api/greetings through the full stack', args: [], path: '/api/greetings' },
        await startProcess(
            ['--conditions=mimar-source', join(directory, 'http', 'app.ts'), 'serve', '--port=0'],
            /at http:\/\/[^:]+:(\d+) /,
            productionEnv,
        ),
    )
    for (const result of [bare, hello]) {
        console.log(
            `${result.scenario}: ${result.requestsPerSecond.toLocaleString('en')} req/s, average ${result.latencyAverage} ms, p99 ${result.latencyP99} ms`,
        )
    }
    const ratio = Math.round((hello.latencyAverage / bare.latencyAverage) * 100) / 100
    const report = {
        benchmark: 'request overhead',
        measured: new Date().toISOString().slice(0, 10),
        machine: machine(),
        method: {
            ...method,
            loadGenerator: 'autocannon 9, same machine, separate process',
            notes: 'APP_ENV=production, LOG_CHANNEL=null; global middleware: securityHeaders, trustHosts, cors',
        },
        latencyRatio: ratio,
        throughputShare: Math.round((hello.requestsPerSecond / bare.requestsPerSecond) * 1000) / 10,
        results: [bare, hello],
    }
    writeFileSync(join(directory, 'results', 'request-overhead.json'), `${JSON.stringify(report, null, 4)}\n`)
    console.log(`\nThe framework's average latency is ${ratio}x bare node:http; its throughput is ${report.throughputShare}% of bare.`)
}

async function databaseBenchmark() {
    const url = process.env.BENCH_POSTGRES_URL ?? process.env.TEST_POSTGRES_URL ?? 'postgres://mimar:mimar@127.0.0.1:55432/mimar_test'
    await seed(url)
    try {
        const path = '/api/posts'
        const bare = await measure(
            { name: 'hand-written pg handler, GET /api/posts', args: [], path },
            await startProcess([join(directory, 'database', 'bare.ts')], /listening (\d+)/, { DATABASE_URL: url }),
        )
        const framework = await measure(
            { name: 'database/app.ts GET /api/posts through the full stack', args: [], path },
            await startProcess(
                ['--conditions=mimar-source', join(directory, 'database', 'app.ts'), 'serve', '--port=0'],
                /at http:\/\/[^:]+:(\d+) /,
                { ...productionEnv, DATABASE_URL: url },
            ),
        )
        for (const result of [bare, framework]) {
            console.log(
                `${result.scenario}: ${result.requestsPerSecond.toLocaleString('en')} req/s, average ${result.latencyAverage} ms, p99 ${result.latencyP99} ms, ${result.errors} errors`,
            )
        }
        const report = {
            benchmark: 'database request',
            measured: new Date().toISOString().slice(0, 10),
            machine: machine(),
            method: {
                ...method,
                loadGenerator: 'autocannon 9, same machine, separate process',
                notes: 'PostgreSQL on the same machine; 10 authors, 200 posts; GET /api/posts returns the latest 20 with their author (two queries); pools of 10 connections; APP_ENV=production, LOG_CHANNEL=null',
            },
            latencyRatio: Math.round((framework.latencyAverage / bare.latencyAverage) * 100) / 100,
            throughputShare: Math.round((framework.requestsPerSecond / bare.requestsPerSecond) * 1000) / 10,
            results: [bare, framework],
        }
        writeFileSync(join(directory, 'results', 'database-request.json'), `${JSON.stringify(report, null, 4)}\n`)
        console.log(`\nThe framework's throughput is ${report.throughputShare}% of the hand-written handler's.`)
    } finally {
        await unseed(url)
    }
}

/** The WebSocket benchmark's sizes. */
const sockets = { idle: 10_000, subscribers: 1_000, events: 50, burst: 200, openAtOnce: 100, waitSeconds: 15 }

interface WebSocketServerProcess {
    readonly port: number
    /** The server's memory after a garbage collection, in bytes. */
    memory(): Promise<{ rss: number; heapUsed: number; external: number }>
    stop(): Promise<void>
}

async function startWebSocketServer(args: string[] = []): Promise<WebSocketServerProcess> {
    const child = spawn(
        process.execPath,
        ['--expose-gc', '--conditions=mimar-source', join(directory, 'websockets', 'server.ts'), ...args],
        { stdio: ['ignore', 'pipe', 'inherit', 'ipc'], env: { PATH: process.env.PATH ?? '' } },
    )
    let output = ''
    const port = await new Promise<number>((resolve, reject) => {
        child.once('error', reject)
        child.once('exit', () => reject(new Error(`The WebSocket server exited before it was ready: ${output}`)))
        child.stdout!.on('data', (chunk: Buffer) => {
            output += chunk.toString()
            const match = /listening (\d+)/.exec(output)
            if (match) resolve(Number(match[1]))
        })
    })
    return {
        port,
        memory: () =>
            new Promise((resolve) => {
                child.once('message', (message) => resolve(message as { rss: number; heapUsed: number; external: number }))
                child.send('memory')
            }),
        stop: () =>
            new Promise<void>((resolve) => {
                if (child.exitCode !== null) return resolve()
                child.once('exit', () => resolve())
                child.disconnect()
            }),
    }
}

/** Opens a connection to the application `bench`, and resolves once the server says it is established. */
function openSocket(port: number): Promise<WebSocket> {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/app/bench-key?protocol=7&client=js&version=8.4.0&flash=false`)
    return new Promise((resolve, reject) => {
        socket.once('error', reject)
        socket.once('message', () => {
            socket.off('error', reject)
            socket.on('error', () => {})
            resolve(socket)
        })
    })
}

/** Opens `count` connections, a batch at a time, so the handshakes stay within the system's listen backlog. */
async function openSockets(port: number, count: number): Promise<WebSocket[]> {
    const opened: WebSocket[] = []
    // A handshake refused when the backlog is full anyway is tried again.
    const open = async (tries = 3): Promise<WebSocket> => {
        try {
            return await openSocket(port)
        } catch (error) {
            if (tries <= 1) throw error
            await new Promise((resolve) => setTimeout(resolve, 50))
            return open(tries - 1)
        }
    }
    for (let start = 0; start < count; start += sockets.openAtOnce) {
        const size = Math.min(sockets.openAtOnce, count - start)
        opened.push(...(await Promise.all(Array.from({ length: size }, () => open()))))
    }
    return opened
}

function subscribe(socket: WebSocket, channel: string): Promise<void> {
    return new Promise((resolve) => {
        const answer = (raw: unknown) => {
            if (!String(raw).includes('pusher_internal:subscription_succeeded')) return
            socket.off('message', answer)
            resolve()
        }
        socket.on('message', answer)
        socket.send(JSON.stringify({ event: 'pusher:subscribe', data: { auth: '', channel } }))
    })
}

/** Publishes an event through the signed HTTP API, as the application's broadcaster does. */
async function publish(port: number, name: string, channel: string, data: string): Promise<void> {
    const body = JSON.stringify({ name, channel, data })
    const path = '/apps/bench/events'
    const params = new URLSearchParams({
        auth_key: 'bench-key',
        auth_timestamp: String(Math.floor(Date.now() / 1000)),
        auth_version: '1.0',
        body_md5: createHash('md5').update(body).digest('hex'),
    })
    params.sort()
    params.set('auth_signature', createHmac('sha256', 'bench-secret').update(`POST\n${path}\n${params.toString()}`).digest('hex'))
    const response = await fetch(`http://127.0.0.1:${port}${path}?${params}`, {
        method: 'POST',
        body,
        headers: { 'content-type': 'application/json' },
    })
    if (!response.ok) throw new Error(`Publishing failed with ${response.status}: ${await response.text()}`)
    await response.text()
}

function percentile(sorted: readonly number[], share: number): number {
    if (sorted.length === 0) return 0
    return Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))]! * 100) / 100
}

function latencies(values: number[]) {
    const sorted = [...values].sort((a, b) => a - b)
    return { latencyP50: percentile(sorted, 0.5), latencyP99: percentile(sorted, 0.99), latencyMax: percentile(sorted, 1) }
}

/**
 * Fans events out to `subscribers` (each with its group's name), published through the server at `port`: first one
 * at a time, each timed from just before its request to its arrival at every subscriber; then a burst, sent back to
 * back, for the deliveries per second.
 */
async function fanOut(port: number, subscribers: readonly { socket: WebSocket; group: string }[], channel: string) {
    const arrivals = new Map<number, { at: number; group: string }[]>()
    let waiting: { event: number; resolve: () => void } | null = null
    let expected = subscribers.length
    for (const { socket, group } of subscribers) {
        socket.on('message', (raw) => {
            const text = String(raw)
            if (!text.includes('"event":"tick"')) return
            const event = (JSON.parse((JSON.parse(text) as { data: string }).data) as { n: number }).n
            const list = arrivals.get(event) ?? []
            list.push({ at: performance.now(), group })
            arrivals.set(event, list)
            if (waiting !== null && list.length === expected && (waiting.event === event || waiting.event === -1)) waiting.resolve()
        })
    }
    const settle = (event: number, check: () => boolean) =>
        new Promise<void>((resolve) => {
            if (check()) return resolve()
            const timer = setTimeout(resolve, sockets.waitSeconds * 1000)
            waiting = {
                event,
                resolve: () => {
                    if (!check()) return
                    clearTimeout(timer)
                    resolve()
                },
            }
        })

    const sent = new Map<number, number>()
    for (let event = 0; event < sockets.events; event++) {
        sent.set(event, performance.now())
        await publish(port, 'tick', channel, JSON.stringify({ n: event }))
        await settle(event, () => (arrivals.get(event)?.length ?? 0) === expected)
        waiting = null
    }
    const timed = [...arrivals.entries()].filter(([event]) => event < sockets.events)
    const byGroup = new Map<string, number[]>()
    for (const [event, list] of timed) {
        for (const { at, group } of list) {
            const values = byGroup.get(group) ?? []
            values.push(at - sent.get(event)!)
            byGroup.set(group, values)
        }
    }
    const all = [...byGroup.values()].flat()

    // The burst: every event sent before any is waited for.
    expected = subscribers.length
    const first = performance.now()
    const burst = Array.from({ length: sockets.burst }, (_, index) => sockets.events + index)
    for (const event of burst) await publish(port, 'tick', channel, JSON.stringify({ n: event }))
    const delivered = () => burst.reduce((total, event) => total + (arrivals.get(event)?.length ?? 0), 0)
    await settle(-1, () => delivered() === burst.length * subscribers.length)
    waiting = null
    let last = first
    for (const event of burst) for (const arrival of arrivals.get(event) ?? []) last = Math.max(last, arrival.at)
    return {
        subscribers: subscribers.length,
        events: sockets.events,
        deliveries: all.length,
        lost: sockets.events * subscribers.length - all.length,
        ...latencies(all),
        ...(byGroup.size > 1 ? { byProcess: Object.fromEntries([...byGroup].map(([group, values]) => [group, latencies(values)])) } : {}),
        burst: {
            events: sockets.burst,
            deliveries: delivered(),
            lost: burst.length * subscribers.length - delivered(),
            deliveriesPerSecond: Math.round(delivered() / ((last - first) / 1000)),
        },
    }
}

async function websocketsBenchmark() {
    const megabytes = (bytes: number) => Math.round((bytes / 1024 ** 2) * 10) / 10

    // One process: memory with the idle connections, then events fanned out to some of them while all stay open.
    const alone = await startWebSocketServer()
    let idle: Record<string, number>
    let single: Awaited<ReturnType<typeof fanOut>>
    try {
        const before = await alone.memory()
        const started = performance.now()
        const opened = await openSockets(alone.port, sockets.idle)
        const seconds = Math.round((performance.now() - started) / 10) / 100
        const after = await alone.memory()
        idle = {
            connections: opened.length,
            secondsToConnect: seconds,
            rssMegabytesBefore: megabytes(before.rss),
            rssMegabytesAfter: megabytes(after.rss),
            heapMegabytesBefore: megabytes(before.heapUsed),
            heapMegabytesAfter: megabytes(after.heapUsed),
            kilobytesPerConnection: Math.round(((after.rss - before.rss) / opened.length / 1024) * 10) / 10,
            heapKilobytesPerConnection: Math.round(((after.heapUsed - before.heapUsed) / opened.length / 1024) * 10) / 10,
        }
        console.log(
            `${opened.length.toLocaleString('en')} idle connections in ${seconds} s: ${idle.rssMegabytesBefore} → ${idle.rssMegabytesAfter} MB RSS, ${idle.kilobytesPerConnection} KB each (heap ${idle.heapKilobytesPerConnection} KB)`,
        )
        const subscribers = opened.slice(0, sockets.subscribers)
        await Promise.all(subscribers.map((socket) => subscribe(socket, 'news')))
        single = await fanOut(
            alone.port,
            subscribers.map((socket) => ({ socket, group: 'one' })),
            'news',
        )
        console.log(
            `One process, ${single.subscribers} subscribers among ${opened.length.toLocaleString('en')} connections: p50 ${single.latencyP50} ms, p99 ${single.latencyP99} ms, max ${single.latencyMax} ms; burst ${single.burst.deliveriesPerSecond.toLocaleString('en')} deliveries/s; ${single.lost + single.burst.lost} lost`,
        )
    } finally {
        // The server closes the connections, so the waits that follow a closed TCP connection keep its ports, not
        // the client's, which the next scenario needs.
        await alone.stop()
    }

    // Two processes through Redis: half the subscribers on each, every event published to the first.
    const url = process.env.BENCH_REDIS_URL ?? process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:56379'
    const channel = `mimar-bench-reverb-${randomUUID()}`
    const redis = createClient({ url, socket: { connectTimeout: 2000, reconnectStrategy: false } })
    redis.on('error', () => {})
    let scaled: Record<string, unknown>
    try {
        await redis.connect()
    } catch {
        scaled = { skipped: 'Redis was not reachable at BENCH_REDIS_URL or TEST_REDIS_URL.' }
        console.log('Two processes through Redis: skipped, no Redis.')
    }
    if (redis.isOpen) {
        const first = await startWebSocketServer(['--redis', url, '--channel', channel])
        const second = await startWebSocketServer(['--redis', url, '--channel', channel])
        try {
            const half = sockets.subscribers / 2
            const near = await openSockets(first.port, half)
            const far = await openSockets(second.port, half)
            await Promise.all([...near, ...far].map((socket) => subscribe(socket, 'news')))
            const result = await fanOut(
                first.port,
                [
                    ...near.map((socket) => ({ socket, group: 'same process' })),
                    ...far.map((socket) => ({ socket, group: 'other process' })),
                ],
                'news',
            )
            scaled = result
            console.log(
                `Two processes through Redis, ${result.subscribers} subscribers: p50 ${result.latencyP50} ms, p99 ${result.latencyP99} ms, max ${result.latencyMax} ms; burst ${result.burst.deliveriesPerSecond.toLocaleString('en')} deliveries/s; ${result.lost + result.burst.lost} lost`,
            )
        } finally {
            await Promise.all([first.stop(), second.stop()])
            for await (const keys of redis.scanIterator({ MATCH: `${channel}*`, COUNT: 1000 })) if (keys.length > 0) await redis.del(keys)
            await redis.close()
        }
    }

    const report = {
        benchmark: 'websockets',
        measured: new Date().toISOString().slice(0, 10),
        machine: machine(),
        method: {
            idleConnections: sockets.idle,
            subscribers: sockets.subscribers,
            events: sockets.events,
            burstEvents: sockets.burst,
            loadGenerator: 'ws 8 clients in the harness process, same machine; the server in its own process',
            notes: 'Each event is published through the signed HTTP API and timed from just before the request to its arrival at each subscriber, one event at a time; the burst sends every event before waiting for any. The subscribers are among the idle connections, which stay open throughout. Memory is the server process after a garbage collection. Redis on the same machine.',
        },
        idle: idle!,
        fanOut: [
            { scenario: 'one process', ...single! },
            { scenario: 'two processes through Redis, published to the first', ...scaled! },
        ],
    }
    writeFileSync(join(directory, 'results', 'websockets.json'), `${JSON.stringify(report, null, 4)}\n`)
}

function check() {
    const budgets = JSON.parse(readFileSync(join(directory, 'budgets.json'), 'utf8')) as {
        scope: { maxOverheadOfDatabaseRequestPercent: number }
        databaseRequest: { targetThroughputSharePercent: number; enforced: boolean }
    }
    const scope = JSON.parse(readFileSync(join(directory, 'results', 'scope.json'), 'utf8')) as {
        overhead: { reads: Record<string, { withDatabasePercent: number }> }
    }
    const worst = Math.max(...Object.values(scope.overhead.reads).map((entry) => entry.withDatabasePercent))
    const limit = budgets.scope.maxOverheadOfDatabaseRequestPercent
    if (worst > limit) {
        console.error(`bench:check: the scope costs ${worst}% of a database-backed request; the budget is ${limit}%.`)
        process.exitCode = 1
        return
    }
    console.log(`bench:check: the scope costs at most ${worst}% of a database-backed request (budget ${limit}%).`)
    const database = JSON.parse(readFileSync(join(directory, 'results', 'database-request.json'), 'utf8')) as {
        throughputShare: number
        results: { errors: number }[]
    }
    const { targetThroughputSharePercent: floor, enforced } = budgets.databaseRequest
    if (database.results.some((result) => result.errors > 0)) {
        console.error('bench:check: the recorded database-request run had failed requests; run it again.')
        process.exitCode = 1
    } else if (database.throughputShare < floor) {
        const message = `a database-backed request runs at ${database.throughputShare}% of a hand-written pg handler's throughput; the target is ${floor}%`
        if (enforced) {
            console.error(`bench:check: ${message}.`)
            process.exitCode = 1
        } else console.warn(`bench:check: ${message} (recorded, not yet enforced).`)
    } else {
        console.log(
            `bench:check: a database-backed request runs at ${database.throughputShare}% of a hand-written pg handler's throughput (budget ${floor}%).`,
        )
    }
    const websocketsFile = join(directory, 'results', 'websockets.json')
    if (!existsSync(websocketsFile)) return
    const websockets = JSON.parse(readFileSync(websocketsFile, 'utf8')) as {
        fanOut: { scenario: string; lost?: number; latencyP99?: number; burst?: { lost: number } }[]
    }
    const lossy = websockets.fanOut.filter((result) => (result.lost ?? 0) + (result.burst?.lost ?? 0) > 0)
    if (lossy.length > 0) {
        console.error(
            `bench:check: the recorded websockets run lost events (${lossy.map((result) => result.scenario).join('; ')}); run it again.`,
        )
        process.exitCode = 1
    } else {
        console.log(
            `bench:check: the WebSocket server delivered every event (p99 ${websockets.fanOut[0]?.latencyP99} ms from one process).`,
        )
    }
}

const name = process.argv[2]
if (name === '--check') check()
else if (name === 'scope') await scopeBenchmark()
else if (name === 'overhead') await overheadBenchmark()
else if (name === 'database') await databaseBenchmark()
else if (name === 'websockets') await websocketsBenchmark()
else {
    console.error('Usage: pnpm bench scope | pnpm bench overhead | pnpm bench database | pnpm bench websockets | pnpm bench:check')
    process.exitCode = 2
}
