// The application's queue: its connections and their drivers, the jobs discovery found, dispatching, the `sync`
// connection, the fake, failed jobs, pausing and the restart signal. The worker is in worker.ts.
//
// A dispatch inside a database transaction is queued after the transaction commits, and dropped if it rolls back,
// whatever the connection: a job never sees rows its dispatcher did not commit. `.beforeCommit()` opts out.
import { randomUUID } from 'node:crypto'
import type { Cache } from '../cache/index.ts'
import type { QueueConfig } from '../config/index.ts'
import type { Encrypter } from '../crypt/index.ts'
import type { DatabaseConnection } from '../db/index.ts'
import { MimarError } from '../errors/index.ts'
import { type ContextKey, contextKeyNamed, currentScope, type ScopeApplication } from '../scope/index.ts'
import type { Clock, Frozen, JsonValue } from '../support/index.ts'
import { DatabaseQueueDriver } from './database.ts'
import { NullQueueDriver, type QueueDriver, type QueueDriverFactory } from './driver.ts'
import { checkPayload, decodeEnvelope, type Envelope, encodeEnvelope } from './envelope.ts'
import { FailedJobStore } from './failed.ts'
import { QueueFake } from './fake.ts'
import { type AnyJob, type DispatchOptions, JobDispatcher } from './job.ts'
import { runAttempt, runFailedHook } from './runner.ts'

/** Thrown when a job is dispatched on an application that does not know it. */
export class UnregisteredJobError extends MimarError {
    constructor(name: string) {
        super(
            'E_UNREGISTERED_JOB',
            `The job "${name}" is not registered on this application, so no worker could run it. Put its file in app/jobs/, or add it with app.add() in a provider.`,
        )
    }
}

/** Thrown when a dispatch or command names a queue connection that is not configured. */
export class UnknownQueueConnectionError extends MimarError {
    constructor(name: string, known: readonly string[]) {
        super('E_UNKNOWN_QUEUE_CONNECTION', `There is no queue connection named "${name}". The connections are: ${known.join(', ')}.`)
    }
}

/** A job read back for running: its envelope and the context its dispatcher had. */
export interface RestoredJob {
    readonly envelope: Envelope
    readonly values: [ContextKey<unknown>, unknown][]
    readonly hidden: [ContextKey<unknown>, unknown][]
}

export interface QueueManagerOptions {
    readonly config: Frozen<QueueConfig>
    readonly app: ScopeApplication
    readonly clock: Clock
    /** Drivers registered with `app.queue().extend()`, by name. */
    readonly drivers?: ReadonlyMap<string, QueueDriverFactory>
    /** The application's database connections: null for the default one. */
    readonly database: (name: string | null) => DatabaseConnection
    /** Encrypts the hidden context values that travel with a job. */
    readonly encrypter: () => Encrypter
    /** The cache that keeps pauses, the restart signal and unique-job locks: one that every worker shares. */
    readonly cache: () => Cache
    /** The application's version, named when a worker meets a job it does not know. */
    readonly version: string
}

export class QueueManager extends JobDispatcher {
    static readonly builtInDrivers: readonly string[] = ['database', 'null', 'sync']

    readonly config: Frozen<QueueConfig>
    readonly #options: QueueManagerOptions
    readonly #jobs = new Map<string, AnyJob>()
    readonly #drivers = new Map<string, QueueDriver>()
    #failed: FailedJobStore | null = null
    #fake: { fake: QueueFake; only: ReadonlySet<string> | null } | null = null

    constructor(options: QueueManagerOptions) {
        super()
        this.config = options.config
        this.#options = options
    }

    /** Whether `driver` is built in or registered. */
    static knows(driver: string, drivers: ReadonlyMap<string, unknown>): boolean {
        return QueueManager.builtInDrivers.includes(driver) || drivers.has(driver)
    }

    get version(): string {
        return this.#options.version
    }

    /** The application whose jobs these are. */
    get app(): ScopeApplication {
        return this.#options.app
    }

    get clock(): Clock {
        return this.#options.clock
    }

    /** The cache of pauses and the restart signal. */
    get cache(): Cache {
        return this.#options.cache()
    }

    // ── jobs ─────────────────────────────────────────────────────────────────────────────────────────────────────────

    /** Registers a job discovery found. Returns the job already registered under its name, when that is another. */
    register(job: AnyJob): AnyJob | null {
        const earlier = this.#jobs.get(job.name)
        if (earlier !== undefined && earlier !== job) return earlier
        this.#jobs.set(job.name, job)
        return null
    }

    /** The job named `name`, or undefined. */
    job(name: string): AnyJob | undefined {
        return this.#jobs.get(name)
    }

    /** Every registered job. */
    jobs(): AnyJob[] {
        return [...this.#jobs.values()]
    }

    // ── connections ──────────────────────────────────────────────────────────────────────────────────────────────────

    /** The configured connection names. */
    connections(): string[] {
        return Object.keys(this.config.connections)
    }

    #connectionConfig(name: string) {
        const config = this.config.connections[name]
        if (config === undefined) throw new UnknownQueueConnectionError(name, this.connections())
        return config
    }

    /** The queue a connection uses when neither the job nor the dispatch names one. */
    defaultQueue(connection: string): string {
        return this.#connectionConfig(connection).queue
    }

    /** The driver of connection `name` (QUEUE_CONNECTION when omitted). The `sync` connection has none. */
    driver(name: string = this.config.default): QueueDriver {
        const existing = this.#drivers.get(name)
        if (existing !== undefined) return existing
        const config = this.#connectionConfig(name)
        const retryAfter = Temporal.Duration.from(this.config.retryAfter).total('milliseconds')
        const { clock, database } = this.#options
        let driver: QueueDriver
        const custom = this.#options.drivers?.get(config.driver)
        if (custom !== undefined) driver = custom({ name, config, clock, retryAfter, database })
        else if (config.driver === 'database') {
            driver = new DatabaseQueueDriver({
                connection: () => database(config.connection ?? null),
                table: config.table ?? 'jobs',
                clock,
                retryAfter,
            })
        } else if (config.driver === 'null') driver = new NullQueueDriver()
        else if (config.driver === 'sync') {
            throw new MimarError(
                'E_SYNC_QUEUE',
                `The queue connection "${name}" is sync: its jobs run when they are dispatched, so there is nothing to work, list or clear.`,
            )
        } else {
            throw new MimarError(
                'E_UNKNOWN_DRIVER',
                `The queue connection "${name}" uses the driver "${config.driver}", which is not a queue driver. Use database, null or sync, or register one with app.queue().extend().`,
            )
        }
        this.#drivers.set(name, driver)
        return driver
    }

    /** Whether connection `name` runs its jobs when they are dispatched. */
    isSync(name: string): boolean {
        return this.#connectionConfig(name).driver === 'sync' && !this.#options.drivers?.has('sync')
    }

    // ── dispatching ──────────────────────────────────────────────────────────────────────────────────────────────────

    #context(): { context: Record<string, unknown>; hidden: string | null } {
        const scope = currentScope()
        if (scope === undefined) return { context: {}, hidden: null }
        const context = Object.fromEntries([...scope.values].map(([key, value]) => [key.name, value]))
        const hidden =
            scope.hidden.size === 0
                ? null
                : this.#options
                      .encrypter()
                      .encrypt(Object.fromEntries([...scope.hidden].map(([key, value]) => [key.name, value])) as JsonValue)
        return { context, hidden }
    }

    #envelope(job: AnyJob, payload: unknown, id: string = randomUUID()): Envelope {
        return {
            id,
            name: job.name,
            payload,
            exceptions: 0,
            interrupted: 0,
            ...this.#context(),
            traceparent: null,
            dispatchedAt: this.#options.clock.now().epochMilliseconds,
            maxTries: job.tries,
            backoff: job.backoff,
            timeout: job.timeout,
            retryUntil: job.retryUntil,
        }
    }

    prepare(job: AnyJob, payload: unknown, helper: string): (options: DispatchOptions) => Promise<string | null> {
        if (this.#jobs.get(job.name) !== job) throw new UnregisteredJobError(job.name)
        checkPayload(job.name, payload)
        // The context is the dispatcher's at the moment of the call.
        const envelope = this.#envelope(job, payload)
        return (options) => this.#send(job, envelope, options, helper)
    }

    async #send(job: AnyJob, envelope: Envelope, options: DispatchOptions, helper: string): Promise<string | null> {
        const connection = options.connection ?? job.connection ?? this.config.default
        const queue = options.queue ?? job.queue ?? this.defaultQueue(connection)
        const faked = this.#fake !== null && (this.#fake.only === null || this.#fake.only.has(job.name))
        const push = async (): Promise<string | null> => {
            if (faked) {
                this.#fake!.fake.record(job, envelope, { connection, queue, delay: options.delay })
                return envelope.id
            }
            if (this.isSync(connection)) {
                await this.#runSync(job, envelope, connection, queue)
                return envelope.id
            }
            const driver = this.driver(connection)
            let stored = envelope
            if (job.uniqueFor !== null) {
                const key = this.#uniqueKey(job, envelope.payload)
                const lock = this.cache.lock(key, `${job.uniqueFor}ms`)
                if (!(await lock.acquire())) return null
                stored = { ...envelope, unique: { key, owner: lock.owner } }
            }
            await driver.push(queue, encodeEnvelope(stored), options.delay)
            return envelope.id
        }
        if (options.beforeCommit) return push()
        const database = this.#transactionConnection()
        if (database === null) return push()
        // Held until the transaction commits, and dropped if it rolls back.
        await database.afterCommit(() =>
            push().catch((error: unknown) => {
                this.#options.app.report(error, { during: `${helper} after the transaction committed` })
            }),
        )
        return envelope.id
    }

    /** The database connection with an open transaction in this unit of work, or null. */
    #transactionConnection(): DatabaseConnection | null {
        if (currentScope() === undefined) return null
        let connection: DatabaseConnection
        try {
            connection = this.#options.database(null)
        } catch {
            return null
        }
        return connection.inTransaction() ? connection : null
    }

    #uniqueKey(job: AnyJob, payload: unknown): string {
        const by = job.uniqueBy === null ? JSON.stringify(payload) : String(job.uniqueBy(payload))
        return `mimar:queue:unique:${job.name}:${by}`
    }

    /** Frees a unique job's lock: it is done, or failed for good. */
    async releaseUnique(envelope: Envelope): Promise<void> {
        const unique = envelope.unique
        if (unique === undefined) return
        try {
            await this.cache.restoreLock(unique.key, unique.owner).release()
        } catch (error) {
            this.#options.app.report(error, { during: `releasing the unique lock of the job "${envelope.name}"` })
        }
    }

    /** Reads a stored job back, with its dispatcher's context. */
    restore(text: string): RestoredJob {
        const envelope = decodeEnvelope(text)
        const values = Object.entries(envelope.context).map(([name, value]): [ContextKey<unknown>, unknown] => [
            contextKeyNamed(name),
            value,
        ])
        let hidden: [ContextKey<unknown>, unknown][] = []
        if (envelope.hidden !== null) {
            const decrypted = this.#options.encrypter().decrypt<Record<string, unknown>>(envelope.hidden)
            hidden = Object.entries(decrypted).map(([name, value]): [ContextKey<unknown>, unknown] => [contextKeyNamed(name), value])
        }
        return { envelope, values, hidden }
    }

    /** Runs a job inline: one attempt; on failure its `failed` hook runs and the error is thrown. */
    async #runSync(job: AnyJob, envelope: Envelope, connection: string, queue: string): Promise<void> {
        const restored = this.restore(encodeEnvelope(envelope))
        const outcome = await runAttempt({
            app: this.#options.app,
            job,
            id: envelope.id,
            payload: restored.envelope.payload,
            attempt: 1,
            queue,
            connection,
            values: restored.values,
            hidden: restored.hidden,
            grace: this.#grace(),
        })
        if (outcome.kind === 'done' || outcome.kind === 'released') return
        await runFailedHook(this.#options.app, job, restored.envelope.payload, outcome.error, restored)
        throw outcome.error
    }

    async runNow(job: AnyJob, payload: unknown): Promise<void> {
        if (this.#jobs.get(job.name) !== job) throw new UnregisteredJobError(job.name)
        checkPayload(job.name, payload)
        await this.#runSync(job, this.#envelope(job, payload), 'sync', job.queue ?? 'default')
    }

    #grace(): number {
        return Temporal.Duration.from(this.config.timeoutGrace).total('milliseconds')
    }

    /** Milliseconds after a job's timeout before its attempt is given up (QUEUE_TIMEOUT_GRACE). */
    get grace(): number {
        return this.#grace()
    }

    // ── failed jobs ──────────────────────────────────────────────────────────────────────────────────────────────────

    /** The record of failed jobs (QUEUE_FAILED_TABLE). */
    failed(): FailedJobStore {
        if (this.#failed === null) {
            const { connection, table } = this.config.failed
            this.#failed = new FailedJobStore({ connection: () => this.#options.database(connection), table, clock: this.#options.clock })
        }
        return this.#failed
    }

    /** Queues a failed job again, from its stored envelope, with its errors forgotten. */
    async retry(id: string): Promise<boolean> {
        const record = await this.failed().find(id)
        if (record === null) return false
        const { envelope } = this.restore(record.envelope)
        const fresh: Envelope = { ...envelope, exceptions: 0, interrupted: 0 }
        if (this.isSync(record.connection)) {
            const job = this.#jobs.get(envelope.name)
            if (job === undefined) throw new UnregisteredJobError(envelope.name)
            await this.#runSync(job, fresh, record.connection, record.queue)
        } else {
            await this.driver(record.connection).push(record.queue, encodeEnvelope(fresh), 0)
        }
        await this.failed().forget(id)
        return true
    }

    // ── pausing and restarting ───────────────────────────────────────────────────────────────────────────────────────

    #pauseKey(connection: string, queue: string): string {
        return `mimar:queue:paused:${connection}:${queue}`
    }

    /** Stops workers from taking jobs from `queue` until `resume`. Jobs can still be dispatched to it. */
    async pause(connection: string, queue: string): Promise<void> {
        this.#connectionConfig(connection)
        await this.cache.forever(this.#pauseKey(connection, queue), true)
    }

    async resume(connection: string, queue: string): Promise<void> {
        this.#connectionConfig(connection)
        await this.cache.forget(this.#pauseKey(connection, queue))
    }

    /** The queues of `queues` that are not paused, in their order. */
    async active(connection: string, queues: readonly string[]): Promise<string[]> {
        const paused = await this.cache.many<boolean>(queues.map((queue) => this.#pauseKey(connection, queue)))
        return queues.filter((queue) => paused[this.#pauseKey(connection, queue)] !== true)
    }

    async isPaused(connection: string, queue: string): Promise<boolean> {
        return (await this.cache.get<boolean>(this.#pauseKey(connection, queue))) === true
    }

    /** Asks every worker to stop after its current jobs: `queue:restart`. */
    async restart(): Promise<void> {
        await this.cache.forever('mimar:queue:restart', this.#options.clock.now().epochMilliseconds)
    }

    /** When the last restart was asked for, in epoch milliseconds, or null. */
    async restartedAt(): Promise<number | null> {
        return this.cache.get<number>('mimar:queue:restart')
    }

    // ── testing ──────────────────────────────────────────────────────────────────────────────────────────────────────

    /** Catches dispatched jobs instead of queueing them (only `jobs`, when given), for assertions. */
    fake(jobs?: readonly AnyJob[]): QueueFake {
        const fake = new QueueFake()
        this.#fake = { fake, only: jobs === undefined ? null : new Set(jobs.map((job) => job.name)) }
        return fake
    }

    async close(): Promise<void> {
        const drivers = [...this.#drivers.values()]
        this.#drivers.clear()
        await Promise.all(drivers.map((driver) => driver.close?.()))
    }
}
