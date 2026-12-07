// `mimar serve --workers`: a node:cluster primary runs the same command in n worker processes, which share the port.
// The primary serves nothing itself. It replaces a worker that exits on its own, stops everything when a worker cannot
// start, and on SIGTERM asks each worker to stop gracefully and waits for them.
import cluster, { type Worker } from 'node:cluster'
import { availableParallelism } from 'node:os'

/** The message a primary sends a worker to stop it gracefully: a signal on every platform, Windows included. */
export const stopMessage = 'mimar:stop'

/** The number of workers `--workers` or SERVER_WORKERS asks for: `auto` is one per CPU core. */
export function workerCount(value: number | 'auto'): number {
    return value === 'auto' ? availableParallelism() : value
}

/** Reads `--workers=<n|auto>`: a whole number of at least 1, or auto; null when it is neither. */
export function parseWorkers(value: string): number | 'auto' | null {
    if (value === 'auto') return 'auto'
    return /^[1-9][0-9]*$/.test(value) ? Number(value) : null
}

export interface WorkersOptions {
    readonly count: number
    /** Aborts when the primary is asked to stop. */
    readonly signal: AbortSignal
    /** How long workers get to finish their requests; the primary waits that long and a little more. */
    readonly shutdownTimeoutMs: number
    /** Once every worker listens, with the address they share. */
    readonly onListening: (address: { address: string; port: number }) => void
    /** A worker exited on its own and another was started. */
    readonly onReplaced: (pid: number | undefined, code: number | null, signal: string | null) => void
}

export class WorkerStartError extends Error {
    readonly code = 'E_WORKER_START'
}

/** Runs the workers until `signal` aborts, then stops them; throws when a worker stops before it listens. */
export async function runWorkers(options: WorkersOptions): Promise<void> {
    const listening = new Set<Worker>()
    let announced = false
    let stopping = false
    const outcome: { failure: WorkerStartError | null } = { failure: null }
    const { promise: done, resolve: finish } = Promise.withResolvers<void>()
    const workers = new Set<Worker>()

    const stopAll = () => {
        if (stopping) return
        stopping = true
        if (workers.size === 0) finish()
        for (const worker of workers) {
            if (worker.isConnected()) worker.send(stopMessage)
            else worker.process.kill('SIGTERM')
        }
        const timer = setTimeout(() => {
            for (const worker of workers) worker.process.kill('SIGKILL')
        }, options.shutdownTimeoutMs + 5_000)
        timer.unref()
    }

    const start = () => {
        const worker = cluster.fork()
        workers.add(worker)
        worker.on('listening', (address) => {
            listening.add(worker)
            if (!announced && listening.size === options.count) {
                announced = true
                options.onListening({ address: address.address ?? '0.0.0.0', port: address.port })
            }
        })
        worker.on('exit', (code, signal) => {
            workers.delete(worker)
            const listened = listening.delete(worker)
            if (stopping) {
                if (workers.size === 0) finish()
                return
            }
            if (!listened) {
                outcome.failure = new WorkerStartError(
                    `A worker stopped before it could serve (${signal === null ? `exit code ${code}` : signal}); its error is above. The other workers were stopped.`,
                )
                stopAll()
                return
            }
            options.onReplaced(worker.process.pid, code, signal)
            start()
        })
    }

    for (let index = 0; index < options.count; index++) start()
    if (options.signal.aborted) stopAll()
    else options.signal.addEventListener('abort', stopAll, { once: true })
    await done
    options.signal.removeEventListener('abort', stopAll)
    if (outcome.failure !== null) throw outcome.failure
}
