// The worker behind `queue:work`: one process, up to `concurrency` jobs in flight as async tasks. It reserves jobs from
// its queues in the order given, runs each attempt (runner.ts), and owns what follows: acknowledging, retrying with
// backoff, failing for good and recording the failure. Between reservations it checks the restart signal, paused
// queues and its limits.
//
// A stop signal (SIGTERM, Ctrl+C) stops reserving; jobs in flight get SERVER_SHUTDOWN_TIMEOUT to finish, then their
// signals abort and they go back on the queue without counting as an attempt. An attempt still running past its
// timeout plus QUEUE_TIMEOUT_GRACE is hung: the other jobs get the grace to finish and the worker exits with code 1,
// for its supervisor to restart. When the event loop itself is blocked, no timer can run, so a watchdog on a
// worker_threads thread kills the process instead.
import { randomUUID } from 'node:crypto'
import { Worker as Thread } from 'node:worker_threads'
import { MimarError } from '../errors/index.ts'
import { openScope, type ScopeApplication } from '../scope/index.ts'
import { humanize } from '../time/index.ts'
import type { ReservedJob } from './driver.ts'
import { type Envelope, encodeEnvelope } from './envelope.ts'
import { type AnyJob, backoffAfter } from './job.ts'
import type { QueueManager, RestoredJob } from './manager.ts'
import { type AttemptOutcome, runAttempt, runFailedHook } from './runner.ts'

/** Thrown into the failed record of a job no worker could run: its name is not registered on this application. */
export class UnknownJobError extends MimarError {
    constructor(name: string, version: string) {
        super(
            'E_UNKNOWN_JOB',
            `The job "${name}" is not registered on the application running this worker (version ${version}). It may have been renamed or removed, or dispatched by a newer release: deploy the code that defines it, then run queue:retry.`,
        )
    }
}

/** Recorded when a job comes back with no attempts left: an earlier attempt ended without a result. */
export class MaxAttemptsExceededError extends MimarError {
    constructor(name: string, tries: number) {
        super(
            'E_MAX_ATTEMPTS',
            `The job "${name}" was reserved more than its ${tries === 1 ? 'one attempt' : `${tries} attempts`} allow. An earlier attempt ended without a result: its worker died or was killed, or the job ran longer than QUEUE_RETRY_AFTER.`,
        )
    }
}

/** Recorded when a job's `retryUntil` has passed. */
export class RetryUntilPassedError extends MimarError {
    constructor(name: string) {
        super('E_RETRY_UNTIL', `The job "${name}" ran out of time: its retryUntil has passed since it was dispatched.`)
    }
}

export interface WorkerOptions {
    /** The connection to work (QUEUE_CONNECTION when omitted). */
    readonly connection?: string
    /** The queues to take jobs from, earlier names first. Default: the connection's queue. */
    readonly queues?: readonly string[]
    /** Jobs in flight at once. Default 1. */
    readonly concurrency?: number
    /** Milliseconds to wait when the queues are empty. Default 3000. */
    readonly sleep?: number
    /** Stop after taking this many jobs. */
    readonly maxJobs?: number
    /** Stop after this many milliseconds. */
    readonly maxTime?: number
    /** Stop when the queues are empty. */
    readonly stopWhenEmpty?: boolean
    /** Milliseconds jobs in flight get to finish once `signal` aborts. Default: SERVER_SHUTDOWN_TIMEOUT. */
    readonly shutdownTimeout?: number
    /** Stops the worker gracefully. */
    readonly signal?: AbortSignal
    /** Receives a line for each job that starts and ends. */
    readonly log?: (line: string) => void
    /** Ends the process after a hung job. Default: `process.exit`. */
    readonly exit?: (code: number) => void
    /** Watches for a blocked event loop from a thread. Default true. */
    readonly watchdog?: boolean
}

/** Why a worker stopped. */
export type WorkerStop = 'signal' | 'restart' | 'max-jobs' | 'max-time' | 'empty' | 'hung'

export interface WorkerResult {
    readonly stop: WorkerStop
    /** Jobs taken from the queues. */
    readonly processed: number
}

function pause(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
        if (signal?.aborted) return resolve()
        const timer = setTimeout(done, ms)
        function done() {
            clearTimeout(timer)
            signal?.removeEventListener('abort', done)
            resolve()
        }
        signal?.addEventListener('abort', done, { once: true })
    })
}

function errorText(error: unknown): string {
    return error instanceof Error ? error.message : String(error)
}

// The watchdog thread. It reads the main thread's heartbeat and the earliest deadline of the jobs in flight from shared
// memory; when the deadline has passed and the heartbeat has stopped, the event loop is blocked and only the operating
// system can stop the process. `process.exit` in a thread ends only the thread, so it sends SIGKILL.
const watchdogSource = `
const { workerData, parentPort } = require('node:worker_threads')
const { writeSync } = require('node:fs')
const shared = new BigInt64Array(workerData.buffer)
const job = { name: '' }
parentPort.on('message', (message) => { job.name = message })
setInterval(() => {
    const now = BigInt(Temporal.Now.instant().epochMilliseconds)
    const heartbeat = Atomics.load(shared, 0)
    const deadline = Atomics.load(shared, 1)
    if (deadline > 0n && now > deadline + 1000n && now - heartbeat > 2000n) {
        writeSync(2, 'The job "' + job.name + '" has blocked the event loop for ' + Math.round(Number(now - heartbeat) / 1000) + ' seconds, past its timeout and QUEUE_TIMEOUT_GRACE, so its worker is killed for its supervisor to restart. A job that blocks the event loop belongs in a worker_threads task, or on a queue of its own with --concurrency=1.\\n')
        process.kill(process.pid, 'SIGKILL')
    }
}, 250)
`

class Watchdog {
    readonly #shared = new BigInt64Array(new SharedArrayBuffer(16))
    readonly #thread: Thread
    readonly #beat: ReturnType<typeof setInterval>
    readonly #deadlines = new Map<symbol, { at: number; name: string }>()
    #name = ''

    constructor() {
        this.#thread = new Thread(watchdogSource, { eval: true, workerData: { buffer: this.#shared.buffer } })
        this.#thread.unref()
        this.#beatNow()
        this.#beat = setInterval(() => this.#beatNow(), 500)
        this.#beat.unref()
    }

    #beatNow(): void {
        Atomics.store(this.#shared, 0, BigInt(Temporal.Now.instant().epochMilliseconds))
    }

    /** Sets or clears the deadline of one attempt. */
    deadline(attempt: symbol, name: string, at: number | null): void {
        if (at === null) this.#deadlines.delete(attempt)
        else this.#deadlines.set(attempt, { at, name })
        let earliest: { at: number; name: string } | null = null
        for (const entry of this.#deadlines.values()) if (earliest === null || entry.at < earliest.at) earliest = entry
        if (earliest !== null && earliest.name !== this.#name) {
            this.#name = earliest.name
            this.#thread.postMessage(earliest.name)
        }
        this.#beatNow()
        Atomics.store(this.#shared, 1, BigInt(earliest?.at ?? 0))
    }

    async stop(): Promise<void> {
        clearInterval(this.#beat)
        await this.#thread.terminate()
    }
}

/** Works one connection's queues until it is told to stop. */
export class QueueWorker {
    readonly #manager: QueueManager
    readonly #app: ScopeApplication
    readonly #connection: string
    readonly #queues: readonly string[]
    readonly #concurrency: number
    readonly #options: WorkerOptions
    readonly #shutdownTimeout: number
    readonly #inFlight = new Map<ReservedJob, Promise<void>>()
    /** Aborts the signals of the attempts in flight when the worker stops before they end. */
    readonly #interrupt = new AbortController()
    /** Wakes the loop from a wait when a job hangs. */
    readonly #wake = new AbortController()
    /** Aborts on the stop signal or a hung job: what every wait of the loop listens to. */
    readonly #halt: AbortSignal
    #halted: Promise<void> | null = null
    #watchdog: Watchdog | null = null
    #interrupting = false
    #abandoned = false
    /** The hung job's processing, which ends once its attempt is recorded. */
    #hung: Promise<void> | null = null

    constructor(manager: QueueManager, options: WorkerOptions & { shutdownTimeout: number }) {
        this.#manager = manager
        this.#app = manager.app
        this.#connection = options.connection ?? manager.config.default
        this.#queues = options.queues !== undefined && options.queues.length > 0 ? options.queues : [manager.defaultQueue(this.#connection)]
        const concurrency = options.concurrency ?? 1
        if (!Number.isInteger(concurrency) || concurrency < 1) {
            throw new MimarError('E_INVALID_WORKER', `A worker's concurrency is a whole number of at least 1, not ${concurrency}.`)
        }
        this.#concurrency = concurrency
        this.#options = options
        this.#shutdownTimeout = options.shutdownTimeout
        this.#halt = options.signal === undefined ? this.#wake.signal : AbortSignal.any([options.signal, this.#wake.signal])
    }

    get connection(): string {
        return this.#connection
    }

    get queues(): readonly string[] {
        return this.#queues
    }

    #log(line: string): void {
        if (this.#options.log === undefined) return
        const time = Temporal.Instant.fromEpochMilliseconds(this.#manager.clock.now().epochMilliseconds)
            .toZonedDateTimeISO(Temporal.Now.timeZoneId())
            .toPlainDateTime()
            .toString({ smallestUnit: 'second' })
            .replace('T', ' ')
        this.#options.log(`${time} ${line}`)
    }

    /**
     * Runs the worker's own reads and writes (reserving, acknowledging, recording) in a unit of work of their own: not
     * the command's, whose signal aborts on Ctrl+C while those writes must still happen.
     */
    async #unit<T>(work: () => Promise<T>): Promise<T> {
        const handle = openScope(this.#app, 'job')
        try {
            return await handle.run(work)
        } finally {
            await handle.finish()
        }
    }

    /** Works until a stop: the signal, `queue:restart`, a limit, empty queues (`stopWhenEmpty`) or a hung job. */
    async run(): Promise<WorkerResult> {
        const manager = this.#manager
        const driver = manager.driver(this.#connection)
        const signal = this.#options.signal
        const startedAt = performance.now()
        const restartAtStart = await this.#unit(() => manager.restartedAt())
        const halt = this.#halt
        this.#halted = new Promise<void>((resolve) => {
            if (halt.aborted) resolve()
            else halt.addEventListener('abort', () => resolve(), { once: true })
        })
        const sleep = this.#options.sleep ?? 3000
        const maxJobs = this.#options.maxJobs ?? null
        const maxTime = this.#options.maxTime ?? null
        if (this.#options.watchdog !== false) this.#watchdog = new Watchdog()
        let processed = 0
        let stop: WorkerStop | null = null
        try {
            while (stop === null) {
                if (signal?.aborted) stop = 'signal'
                else if (this.#hung !== null) stop = 'hung'
                else if (maxTime !== null && performance.now() - startedAt >= maxTime) stop = 'max-time'
                else if (maxJobs !== null && processed >= maxJobs) stop = 'max-jobs'
                if (stop !== null) break

                if (this.#inFlight.size >= this.#concurrency) {
                    await this.#settleOne()
                    continue
                }
                let reserved: ReservedJob[] = []
                try {
                    const wanted = Math.min(
                        this.#concurrency - this.#inFlight.size,
                        maxJobs === null ? Number.POSITIVE_INFINITY : maxJobs - processed,
                    )
                    const next = await this.#unit(async () => {
                        // Between jobs: a restart asked for since this worker started stops it.
                        if ((await manager.restartedAt()) !== restartAtStart) return 'restart' as const
                        const queues = await manager.active(this.#connection, this.#queues)
                        if (queues.length === 0) return []
                        // A driver may wait for a job only while nothing runs, so a finished job frees its slot at once.
                        const wait = this.#inFlight.size === 0 && this.#options.stopWhenEmpty !== true
                        return driver.pop(queues, wanted, { wait, signal: halt })
                    })
                    if (next === 'restart') {
                        stop = 'restart'
                        break
                    }
                    reserved = next
                } catch (error) {
                    this.#app.report(error, { during: `reserving jobs on the queue connection "${this.#connection}"` })
                    await pause(sleep, halt)
                    continue
                }
                if (reserved.length === 0) {
                    if (this.#inFlight.size > 0) {
                        if (this.#options.stopWhenEmpty) await this.#settleOne()
                        else await Promise.race([this.#settleOne(), pause(sleep, halt)])
                    } else if (this.#options.stopWhenEmpty) stop = 'empty'
                    else await pause(sleep, halt)
                    continue
                }
                for (const job of reserved) {
                    processed++
                    const running: Promise<void> = this.#unit(() => this.#process(job))
                        .catch((error: unknown) => this.#app.report(error, { during: 'processing a queued job' }))
                        .finally(() => this.#inFlight.delete(job))
                    this.#inFlight.set(job, running)
                }
            }
            if (stop === 'hung') {
                // The other jobs have had the grace; the hung one stays running until the process ends.
                await this.#hung
                this.#abandoned = true
            } else await this.#drain(stop === 'signal')
        } finally {
            await this.#watchdog?.stop()
            this.#watchdog = null
        }
        if (stop === 'hung') {
            this.#log('A job is hung: the worker exits with code 1.')
            ;(this.#options.exit ?? ((code: number) => process.exit(code)))(1)
        }
        return { stop, processed }
    }

    /** Waits for one job in flight to end, for the stop signal or for a job to hang. */
    async #settleOne(): Promise<void> {
        await Promise.race([...this.#inFlight.values(), this.#halted])
    }

    /**
     * Waits for the jobs in flight. On a stop signal they get the shutdown timeout, then their signals abort and they
     * get the grace; any still running are left reserved, to be retried after QUEUE_RETRY_AFTER.
     */
    async #drain(signalled: boolean): Promise<void> {
        if (this.#inFlight.size === 0) return
        const all = () => Promise.allSettled([...this.#inFlight.values()]).then(() => true as const)
        if (!signalled) {
            const stopped = this.#halted!.then(() => false as const)
            if ((await Promise.race([all(), stopped])) === true) return
            if (this.#hung !== null) {
                await this.#hung
                this.#abandoned = true
                return
            }
        }
        this.#log(
            `Stopping: waiting up to ${humanize(`${this.#shutdownTimeout}ms`, { exact: true })} for ${this.#inFlight.size === 1 ? 'one job' : `${this.#inFlight.size} jobs`} to finish.`,
        )
        if ((await Promise.race([all(), pause(this.#shutdownTimeout).then(() => false as const)])) === true) return
        this.#interrupting = true
        this.#interrupt.abort(new MimarError('E_WORKER_STOPPING', 'The worker is stopping.'))
        if ((await Promise.race([all(), pause(this.#manager.grace).then(() => false as const)])) === true) return
        this.#abandoned = true
        this.#log(
            `${this.#inFlight.size === 1 ? 'One job is' : `${this.#inFlight.size} jobs are`} still running and stay reserved: they will be retried after QUEUE_RETRY_AFTER.`,
        )
    }

    async #process(reserved: ReservedJob): Promise<void> {
        const manager = this.#manager
        let restored: RestoredJob
        try {
            restored = manager.restore(reserved.envelope)
        } catch (error) {
            await this.#failUnreadable(reserved, error)
            return
        }
        const { envelope } = restored
        const job = manager.job(envelope.name)
        if (job === undefined) {
            await this.#failForGood(reserved, restored, null, new UnknownJobError(envelope.name, manager.version), true)
            return
        }
        if (envelope.batch !== undefined && (await manager.batchCancelled(envelope.batch))) {
            // The batch's other jobs still count this one, so its finally callback comes.
            await this.#follow(envelope, () => manager.completed(envelope))
            await this.#ack(reserved)
            await manager.releaseUnique(envelope)
            this.#log(`${job.name} ${envelope.id} skipped: its batch was cancelled`)
            return
        }
        const attempt = reserved.attempts - envelope.interrupted
        if (attempt > job.tries) {
            await this.#failForGood(reserved, restored, job, new MaxAttemptsExceededError(job.name, job.tries), true)
            return
        }
        if (this.#outOfTime(job, envelope)) {
            await this.#failForGood(reserved, restored, job, new RetryUntilPassedError(job.name), true)
            return
        }

        const label = `${job.name} ${envelope.id}`
        this.#log(`${label} running (attempt ${attempt})`)
        const started = performance.now()
        const key = Symbol(job.name)
        const outcome = await runAttempt({
            app: this.#app,
            job,
            id: envelope.id,
            payload: envelope.payload,
            attempt,
            queue: reserved.queue,
            connection: this.#connection,
            batchId: envelope.batch ?? envelope.batchCallback ?? null,
            values: restored.values,
            hidden: restored.hidden,
            grace: manager.grace,
            stop: this.#interrupt.signal,
            traceparent: envelope.traceparent,
            deadline: (at) => this.#watchdog?.deadline(key, job.name, at),
        })
        if (this.#abandoned) return
        const took = `${Math.round(performance.now() - started)} ms`
        if (this.#interrupting && outcome.kind !== 'done') {
            await this.#release(reserved, { ...envelope, interrupted: envelope.interrupted + 1 }, 0)
            this.#log(`${label} interrupted, back on the queue`)
            return
        }
        await this.#settle(reserved, restored, job, attempt, outcome, label, took)
    }

    async #settle(
        reserved: ReservedJob,
        restored: RestoredJob,
        job: AnyJob,
        attempt: number,
        outcome: AttemptOutcome,
        label: string,
        took: string,
    ): Promise<void> {
        const { envelope } = restored
        switch (outcome.kind) {
            case 'done':
                // Before the job leaves its queue: a worker that dies here runs the job again, rather than lose what follows.
                await this.#follow(envelope, () => this.#manager.completed(envelope))
                await this.#ack(reserved)
                await this.#manager.releaseUnique(envelope)
                this.#log(`${label} done in ${took}`)
                return
            case 'released':
                await this.#release(reserved, envelope, outcome.delay)
                this.#log(`${label} released${outcome.delay > 0 ? ` for ${humanize(`${outcome.delay}ms`, { exact: true })}` : ''}`)
                return
            case 'fail':
                this.#app.report(outcome.error, { job: job.name, id: envelope.id, attempt })
                await this.#failForGood(reserved, restored, job, outcome.error, false)
                return
            default: {
                if (outcome.kind === 'hung' && this.#hung === null) {
                    // The handler cannot be stopped: the worker stops reserving, gives the other jobs the grace, records
                    // this attempt and exits. Recording it last keeps another worker from taking the job while it runs.
                    this.#hung = this.#inFlight.get(reserved) ?? Promise.resolve()
                    this.#wake.abort()
                    const others = [...this.#inFlight].filter(([other]) => other !== reserved).map(([, running]) => running)
                    await Promise.race([Promise.allSettled(others), pause(this.#manager.grace)])
                }
                this.#app.report(outcome.error, { job: job.name, id: envelope.id, attempt })
                const counted: Envelope = { ...envelope, exceptions: envelope.exceptions + 1 }
                const settled = { ...restored, envelope: counted }
                if (attempt >= job.tries || counted.exceptions >= job.maxExceptions || this.#outOfTime(job, envelope)) {
                    await this.#failForGood(reserved, settled, job, outcome.error, false)
                    return
                }
                const delay = backoffAfter(job, attempt)
                await this.#release(reserved, counted, delay)
                this.#log(
                    `${label} failed (${errorText(outcome.error)}), retrying${delay > 0 ? ` in ${humanize(`${delay}ms`, { exact: true })}` : ''}`,
                )
            }
        }
    }

    #outOfTime(job: AnyJob, envelope: Envelope): boolean {
        return job.retryUntil !== null && this.#manager.clock.now().epochMilliseconds >= envelope.dispatchedAt + job.retryUntil
    }

    async #ack(reserved: ReservedJob): Promise<void> {
        try {
            await this.#manager.driver(this.#connection).ack(reserved)
        } catch (error) {
            this.#app.report(error, { during: `removing a finished job from the queue connection "${this.#connection}"` })
        }
    }

    async #release(reserved: ReservedJob, envelope: Envelope, delay: number): Promise<void> {
        try {
            await this.#manager.driver(this.#connection).release(reserved, delay, encodeEnvelope(envelope))
        } catch (error) {
            this.#app.report(error, { during: `putting a job back on the queue connection "${this.#connection}"` })
        }
    }

    /** Runs the job's `failed` hook, records the failure, and removes the job from its queue. */
    async #failForGood(reserved: ReservedJob, restored: RestoredJob, job: AnyJob | null, error: unknown, report: boolean): Promise<void> {
        const { envelope } = restored
        if (report) this.#app.report(error, { job: envelope.name, id: envelope.id })
        if (job !== null) await runFailedHook(this.#app, job, envelope.payload, error, restored)
        await this.#record({ id: envelope.id, queue: reserved.queue, envelope: encodeEnvelope(envelope) }, error)
        await this.#follow(envelope, () => this.#manager.failedForGood(envelope))
        await this.#ack(reserved)
        await this.#manager.releaseUnique(envelope)
        this.#log(`${envelope.name} ${envelope.id} failed: ${errorText(error)}`)
    }

    /** Runs what follows a job (its chain, its batch); an error there is reported, and the job still leaves its queue. */
    async #follow(envelope: Envelope, work: () => Promise<void>): Promise<void> {
        try {
            await work()
        } catch (error) {
            this.#app.report(error, { during: `dispatching what follows the job "${envelope.name}"`, id: envelope.id })
        }
    }

    async #failUnreadable(reserved: ReservedJob, error: unknown): Promise<void> {
        this.#app.report(error, { during: `reading a job on the queue connection "${this.#connection}"` })
        await this.#record({ id: randomUUID(), queue: reserved.queue, envelope: reserved.envelope }, error)
        await this.#ack(reserved)
        this.#log(`An unreadable job failed: ${errorText(error)}`)
    }

    async #record(job: { id: string; queue: string; envelope: string }, error: unknown): Promise<void> {
        try {
            await this.#manager.failed().record({ ...job, connection: this.#connection }, error)
        } catch (recordError) {
            this.#app.report(recordError, { during: 'recording a failed job' })
        }
    }
}
