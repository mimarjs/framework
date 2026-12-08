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
import type { RedisClient } from '../redis/index.ts'
import { type ContextKey, contextKeyNamed, currentScope, refuseOutsideStep, type ScopeApplication } from '../scope/index.ts'
import type { Clock, Frozen, JsonValue } from '../support/index.ts'
import { tracing } from '../tracing/index.ts'
import { Batch, type BatchOptions, type BatchSpec, BatchStore, type ChainSpec, PendingBatch, PendingChain } from './batches.ts'
import { DatabaseQueueDriver } from './database.ts'
import { NullQueueDriver, type QueueDriver, type QueueDriverFactory } from './driver.ts'
import {
    checkPayload,
    decodeEnvelope,
    type Envelope,
    encodeEnvelope,
    encodeStoredEnvelope,
    type StoredCall,
    type StoredChain,
} from './envelope.ts'
import { FailedJobStore } from './failed.ts'
import { QueueFake } from './fake.ts'
import { type AnyJob, type DispatchOptions, type AnyJobCall, JobDispatcher } from './job.ts'
import { RedisQueueDriver } from './redis.ts'
import { SqsQueueDriver } from './sqs.ts'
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

/** Where a job goes. */
interface Where {
    readonly connection: string
    readonly queue: string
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
    /** The application's Redis connections, by name. */
    readonly redis: (name: string) => RedisClient
    /** Encrypts the hidden context values that travel with a job. */
    readonly encrypter: () => Encrypter
    /** The cache that keeps pauses, the restart signal and unique-job locks: one that every worker shares. */
    readonly cache: () => Cache
    /** The application's version, named when a worker meets a job it does not know. */
    readonly version: string
}

export class QueueManager extends JobDispatcher {
    static readonly builtInDrivers: readonly string[] = ['database', 'null', 'redis', 'sqs', 'sync']

    readonly config: Frozen<QueueConfig>
    readonly #options: QueueManagerOptions
    readonly #jobs = new Map<string, AnyJob>()
    readonly #drivers = new Map<string, QueueDriver>()
    #failed: FailedJobStore | null = null
    #batches: BatchStore | null = null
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
        const { clock, database, redis, cache } = this.#options
        let driver: QueueDriver
        const custom = this.#options.drivers?.get(config.driver)
        if (custom !== undefined) driver = custom({ name, config, clock, retryAfter, database, redis, cache })
        else if (config.driver === 'database') {
            driver = new DatabaseQueueDriver({
                connection: () => database(config.connection ?? null),
                table: config.table ?? 'jobs',
                clock,
                retryAfter,
            })
        } else if (config.driver === 'redis') {
            driver = new RedisQueueDriver({
                client: () => redis(config.connection ?? 'default'),
                prefix: config.prefix ?? 'queues:',
                clock,
                retryAfter,
                blockFor: config.blockFor == null ? 0 : config.blockFor.total('milliseconds'),
            })
        } else if (config.driver === 'sqs') {
            driver = SqsQueueDriver.fromConfig(name, config, { clock, retryAfter, cache })
        } else if (config.driver === 'null') driver = new NullQueueDriver()
        else if (config.driver === 'sync') {
            throw new MimarError(
                'E_SYNC_QUEUE',
                `The queue connection "${name}" is sync: its jobs run when they are dispatched, so there is nothing to work, list or clear.`,
            )
        } else {
            throw new MimarError(
                'E_UNKNOWN_DRIVER',
                `The queue connection "${name}" uses the driver "${config.driver}", which is not a queue driver. Use ${QueueManager.builtInDrivers.join(', ')}, or register one with app.queue().extend().`,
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

    /** A new envelope for `job`, with the current scope's context, or with the context of the job `from`. */
    #envelope(job: AnyJob, payload: unknown, from?: Envelope): Envelope {
        return {
            id: randomUUID(),
            name: job.name,
            payload,
            exceptions: 0,
            interrupted: 0,
            ...(from === undefined ? this.#context() : { context: from.context, hidden: from.hidden }),
            // A chain's next job is the child of the job that dispatched it, when that job was traced.
            traceparent: tracing.traceparent() ?? from?.traceparent ?? null,
            dispatchedAt: this.#options.clock.now().epochMilliseconds,
            maxTries: job.tries,
            backoff: job.backoff,
            timeout: job.timeout,
            retryUntil: job.retryUntil,
        }
    }

    #registered(job: AnyJob): void {
        if (this.#jobs.get(job.name) !== job) throw new UnregisteredJobError(job.name)
    }

    prepare(job: AnyJob, payload: unknown, helper: string): (options: DispatchOptions) => Promise<string | null> {
        refuseOutsideStep(`dispatched the job "${job.name}"`)
        this.#registered(job)
        checkPayload(job.name, payload)
        // The context is the dispatcher's at the moment of the call.
        const envelope = this.#envelope(job, payload)
        return async (options) =>
            this.#afterCommit(
                options.beforeCommit,
                helper,
                envelope.id,
                this.#stage(job, envelope, this.#where(job, options), options.delay),
            )
    }

    /** Where a job goes: the dispatch's choice, else the job's own, else the connection's queue. */
    #where(job: AnyJob, options: { readonly queue: string | null; readonly connection: string | null }): Where {
        const connection = options.connection ?? job.connection ?? this.config.default
        return { connection, queue: options.queue ?? job.queue ?? this.defaultQueue(connection) }
    }

    #faked(job: AnyJob): boolean {
        return this.#fake !== null && (this.#fake.only === null || this.#fake.only.has(job.name))
    }

    /**
     * Makes one job ready to queue, and gives what queues it: the fake catches it, a sync connection runs it, or its
     * driver stores it. A job too large to store is refused here, at its dispatch, even when it is queued after a
     * commit. What it gives resolves to the job's id, or to null when a unique job like it is queued already.
     */
    #stage(job: AnyJob, envelope: Envelope, where: Where, delay: number): () => Promise<string | null> {
        if (this.#faked(job)) {
            return async () => {
                this.#fake!.fake.record(job, envelope, { ...where, delay })
                return envelope.id
            }
        }
        if (this.isSync(where.connection)) {
            return async () => {
                await this.#runSync(job, envelope, where.connection, where.queue)
                return envelope.id
            }
        }
        const driver = this.driver(where.connection)
        const lock = job.uniqueFor === null ? null : this.cache.lock(this.#uniqueKey(job, envelope.payload), `${job.uniqueFor}ms`)
        const stored = lock === null ? envelope : { ...envelope, unique: { key: lock.name, owner: lock.owner } }
        const text = this.#encode(where.connection, stored)
        return async () => {
            if (lock !== null && !(await lock.acquire())) return null
            await driver.push(where.queue, text, delay)
            return envelope.id
        }
    }

    /** The envelope as `connection` stores it; refused when too large, unless the connection keeps nothing (`null`). */
    #encode(connection: string, envelope: Envelope): string {
        return this.driver(connection) instanceof NullQueueDriver ? encodeEnvelope(envelope) : encodeStoredEnvelope(envelope)
    }

    /** Runs `work` now, or, inside a database transaction, once it commits, and never if it rolls back. */
    async #afterCommit<T>(beforeCommit: boolean, helper: string, held: T, work: () => Promise<T>): Promise<T> {
        if (beforeCommit) return work()
        const database = this.#transactionConnection()
        if (database === null) return work()
        await database.afterCommit(() =>
            work().then(
                () => {},
                (error: unknown) => {
                    this.#options.app.report(error, { during: `${helper} after the transaction committed` })
                },
            ),
        )
        return held
    }

    // ── chains, batches and bulk dispatch ────────────────────────────────────────────────────────────────────────────

    /** Jobs that run one after another: `await queue.chain([A.with(a), B.with(b)]).catch(C.with(c)).dispatch()`. */
    chain(jobs: readonly AnyJobCall[]): PendingChain {
        return new PendingChain(jobs, (spec) => this.#dispatchChain(spec))
    }

    async #dispatchChain(spec: ChainSpec): Promise<string | null> {
        refuseOutsideStep('dispatched a chain of jobs')
        for (const call of [...spec.jobs, ...(spec.catchJob === null ? [] : [spec.catchJob])]) this.#registered(call.job)
        const first = spec.jobs[0]!
        const where = this.#where(first.job, spec)
        if (spec.jobs.some((call) => this.#faked(call.job))) {
            this.#fake!.fake.recordChain({ jobs: spec.jobs, catchJob: spec.catchJob, ...where, delay: spec.delay })
            return randomUUID()
        }
        const chain: StoredChain = { next: spec.rest, catchJob: spec.storedCatch }
        const envelope: Envelope = { ...this.#envelope(first.job, first.payload), chain }
        return this.#afterCommit(false, 'queue.chain().dispatch()', envelope.id, this.#stage(first.job, envelope, where, spec.delay))
    }

    /**
     * Jobs that run side by side, with their progress kept in `job_batches`:
     * `await queue.batch([ImportRow.with(row), …]).then(ImportDone.with({ id })).dispatch()`.
     */
    batch(jobs: readonly AnyJobCall[]): PendingBatch {
        return new PendingBatch(jobs, (spec) => this.#dispatchBatch(spec))
    }

    async #dispatchBatch(spec: BatchSpec): Promise<Batch> {
        refuseOutsideStep('dispatched a batch of jobs')
        const callbacks = [spec.thenJob, spec.catchJob, spec.finallyJob].filter((call) => call !== null)
        for (const call of [...spec.jobs, ...callbacks]) this.#registered(call.job)
        const id = randomUUID()
        if (spec.jobs.some((call) => this.#faked(call.job))) {
            this.#fake!.fake.recordBatch({
                id,
                name: spec.name,
                jobs: spec.jobs,
                thenJob: spec.thenJob,
                catchJob: spec.catchJob,
                finallyJob: spec.finallyJob,
                allowFailures: spec.allowFailures,
            })
            const total = spec.jobs.length
            const fields = { id, name: spec.name, total, pending: total, failed: 0, failedJobIds: [] }
            return new Batch({ ...fields, createdAt: this.#options.clock.now(), cancelledAt: null, finishedAt: null }, async () => {})
        }
        // Encoded before the batch is recorded, so that a job too large to store leaves no batch behind.
        const prepared = spec.jobs.map((call) => {
            const envelope: Envelope = { ...this.#envelope(call.job, call.payload), batch: id }
            const where = this.#where(call.job, spec)
            return { call, envelope, where, text: this.isSync(where.connection) ? null : this.#encode(where.connection, envelope) }
        })
        const batch = await this.batches().create(id, spec.name, spec.jobs.length, spec.options)
        await this.#afterCommit(false, 'queue.batch().dispatch()', undefined, async () => {
            if (prepared.length === 0) {
                await this.#callbacks(id, spec.options, { runThen: true, runCatch: false, runFinally: true }, null)
                return
            }
            const groups = new Map<string, Where & { envelopes: string[] }>()
            for (const { call, envelope, where, text } of prepared) {
                if (text === null) {
                    // A job that fails is the batch's to count: the others still run.
                    await this.#runSync(call.job, envelope, where.connection, where.queue).catch((error: unknown) => {
                        this.#options.app.report(error, { job: call.job.name, id: envelope.id, batch: id })
                    })
                    continue
                }
                // Batched jobs skip uniqueFor: a skipped job would leave its batch waiting for ever.
                const key = `${where.connection}\u0000${where.queue}`
                const group = groups.get(key) ?? { ...where, envelopes: [] }
                group.envelopes.push(text)
                groups.set(key, group)
            }
            for (const group of groups.values()) await this.driver(group.connection).pushMany(group.queue, group.envelopes)
        })
        return batch
    }

    /** Queues several jobs at once, with one push per queue where the driver allows it. Gives their ids, as dispatch does. */
    async bulk(jobs: readonly AnyJobCall[]): Promise<(string | null)[]> {
        refuseOutsideStep('dispatched jobs with queue.bulk()')
        for (const call of jobs) this.#registered(call.job)
        // Each job is made ready first, so that one too large to store refuses them all before any is queued.
        const prepared = jobs.map((call) => {
            const envelope = this.#envelope(call.job, call.payload)
            const where = this.#where(call.job, { queue: null, connection: null })
            if (this.#faked(call.job) || this.isSync(where.connection) || call.job.uniqueFor !== null) {
                return { envelope, where, push: this.#stage(call.job, envelope, where, 0), text: null }
            }
            return { envelope, where, push: null, text: this.#encode(where.connection, envelope) }
        })
        const held = prepared.map(({ envelope }) => envelope.id)
        return this.#afterCommit(false, 'queue.bulk()', held, async () => {
            const ids: (string | null)[] = []
            const groups = new Map<string, Where & { envelopes: string[] }>()
            for (const { envelope, where, push, text } of prepared) {
                if (push !== null) {
                    ids.push(await push())
                    continue
                }
                const key = `${where.connection}\u0000${where.queue}`
                const group = groups.get(key) ?? { ...where, envelopes: [] }
                group.envelopes.push(text!)
                groups.set(key, group)
                ids.push(envelope.id)
            }
            for (const group of groups.values()) await this.driver(group.connection).pushMany(group.queue, group.envelopes)
            return ids
        })
    }

    /** The `job_batches` table (on DB_QUEUE_CONNECTION). */
    batches(): BatchStore {
        if (this.#batches === null) {
            const { connection, table } = this.config.batches
            this.#batches = new BatchStore({ connection: () => this.#options.database(connection), table, clock: this.#options.clock })
        }
        return this.#batches
    }

    /** What follows a job that is done: its batch counts it, and the next job of its chain is dispatched. */
    async completed(envelope: Envelope): Promise<void> {
        if (envelope.batch !== undefined) {
            const update = await this.batches().recordSuccess(envelope.batch, envelope.id)
            if (update !== null) await this.#callbacks(envelope.batch, update.options, update, envelope)
        }
        const chain = envelope.chain
        const next = chain?.next[0]
        if (chain !== undefined && next !== undefined)
            await this.#dispatchStored(next, envelope, { next: chain.next.slice(1), catchJob: chain.catchJob })
    }

    /** What follows a job that failed for good: its batch counts it, and its chain's catch job is dispatched. */
    async failedForGood(envelope: Envelope): Promise<void> {
        if (envelope.batch !== undefined) {
            const update = await this.batches().recordFailure(envelope.batch, envelope.id)
            if (update !== null) await this.#callbacks(envelope.batch, update.options, update, envelope)
        }
        const handler = envelope.chain?.catchJob
        if (handler != null) await this.#dispatchStored(handler, envelope, null)
    }

    async #callbacks(
        batch: string,
        options: BatchOptions,
        due: { runThen: boolean; runCatch: boolean; runFinally: boolean },
        from: Envelope | null,
    ): Promise<void> {
        const calls = [
            [due.runThen, options.thenJob],
            [due.runCatch, options.catchJob],
            [due.runFinally, options.finallyJob],
        ] as const
        for (const [run, call] of calls) {
            if (run && call !== null) await this.#dispatchStored(call, from, null, batch)
        }
    }

    /** Dispatches a stored job (a chain's next job, a callback) with the context of the job it follows. */
    async #dispatchStored(call: StoredCall, from: Envelope | null, chain: StoredChain | null, batchCallback?: string): Promise<void> {
        const job = this.#jobs.get(call.name)
        if (job === undefined) throw new UnregisteredJobError(call.name)
        const envelope: Envelope = {
            ...this.#envelope(job, call.payload, from ?? undefined),
            ...(chain !== null && (chain.next.length > 0 || chain.catchJob !== null) ? { chain } : {}),
            ...(batchCallback !== undefined ? { batchCallback } : {}),
        }
        await this.#stage(job, envelope, this.#where(job, call), 0)()
    }

    /** Whether the batch `id` was cancelled, so its jobs are skipped. */
    async batchCancelled(id: string): Promise<boolean> {
        return this.batches().isCancelled(id)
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

    /**
     * Frees a unique job's lock: it is done, or failed for good. The lock's key is worked out again from the job's
     * definition and payload, as at dispatch, so a stored job frees only the lock its own job and payload take; one that
     * names another key, or a job this application does not know, frees nothing. A key that no longer matches after a
     * deploy changed `uniqueBy` is left to expire after `uniqueFor`.
     */
    async releaseUnique(envelope: Envelope): Promise<void> {
        const unique = envelope.unique
        const job = this.#jobs.get(envelope.name)
        if (unique === undefined || job === undefined) return
        try {
            const key = this.#uniqueKey(job, envelope.payload)
            if (unique.key !== key) return
            await this.cache.restoreLock(key, unique.owner).release()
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

    /**
     * Runs a job inline: one attempt, then what follows it (its chain, its batch). On failure its `failed` hook runs and
     * the error is thrown.
     */
    async #runSync(job: AnyJob, envelope: Envelope, connection: string, queue: string): Promise<void> {
        if (envelope.batch !== undefined && (await this.batchCancelled(envelope.batch))) {
            await this.completed(envelope)
            return
        }
        const restored = this.restore(encodeEnvelope(envelope))
        const outcome = await runAttempt({
            app: this.#options.app,
            job,
            id: envelope.id,
            payload: restored.envelope.payload,
            attempt: 1,
            queue,
            connection,
            batchId: envelope.batch ?? envelope.batchCallback ?? null,
            values: restored.values,
            hidden: restored.hidden,
            grace: this.#grace(),
            traceparent: envelope.traceparent,
        })
        // A job released on a sync connection cannot run later: it counts as done.
        if (outcome.kind === 'done' || outcome.kind === 'released') {
            await this.completed(envelope)
            return
        }
        await runFailedHook(this.#options.app, job, restored.envelope.payload, outcome.error, restored)
        await this.failedForGood(envelope).catch((error: unknown) => {
            this.#options.app.report(error, { during: `what follows the failed job "${job.name}"` })
        })
        throw outcome.error
    }

    async runNow(job: AnyJob, payload: unknown): Promise<void> {
        refuseOutsideStep(`ran the job "${job.name}"`)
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
