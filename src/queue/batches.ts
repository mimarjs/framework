// Chains and batches. A chain runs jobs one after another: each job carries the rest of the chain in its envelope, and
// the worker dispatches the next when it is done; when one fails for good, the rest is dropped and the chain's `catch`
// job is dispatched. A batch runs jobs side by side and keeps their progress in the `job_batches` table, updated under
// a row lock so concurrent workers count right; its callbacks are jobs: `then` when every job is done, `catch` at the
// first failure, `finally` when every job has run once. Callbacks are jobs, never closures, because they are stored.
import { MimarError } from '../errors/index.ts'
import type { DatabaseConnection } from '../db/index.ts'
import type { Clock, DurationInput } from '../support/index.ts'
import { milliseconds } from '../time/index.ts'
import type { StoredCall } from './envelope.ts'
import type { AnyJobCall } from './job.ts'

type BatchRow = {
    id: string
    name: string
    total_jobs: number
    pending_jobs: number
    failed_jobs: number
    failed_job_ids: string
    options: string | null
    cancelled_at: number | string | null
    created_at: number | string
    finished_at: number | string | null
}

/** A batch's callbacks and settings, as stored. */
export interface BatchOptions {
    readonly thenJob: StoredCall | null
    readonly catchJob: StoredCall | null
    readonly finallyJob: StoredCall | null
    /** Whether the batch goes on after a job fails; otherwise the first failure cancels it. */
    readonly allowFailures: boolean
}

function instant(value: number | string | null): Temporal.Instant | null {
    return value === null ? null : Temporal.Instant.fromEpochMilliseconds(Number(value))
}

/** A batch as it stood when it was read: `await queue.findBatch(id)`. */
export class Batch {
    readonly id: string
    readonly name: string
    /** Jobs in the batch. */
    readonly total: number
    /** Jobs not done yet: waiting, running, or failed. */
    readonly pending: number
    /** Jobs that failed for good. */
    readonly failed: number
    /** The ids of the jobs that failed, which `queue:retry` takes. */
    readonly failedJobIds: readonly string[]
    readonly createdAt: Temporal.Instant
    readonly cancelledAt: Temporal.Instant | null
    /** When every job was done (or the batch was cancelled). */
    readonly finishedAt: Temporal.Instant | null
    readonly #cancel: (id: string) => Promise<void>

    constructor(
        fields: {
            id: string
            name: string
            total: number
            pending: number
            failed: number
            failedJobIds: readonly string[]
            createdAt: Temporal.Instant
            cancelledAt: Temporal.Instant | null
            finishedAt: Temporal.Instant | null
        },
        cancel: (id: string) => Promise<void>,
    ) {
        this.id = fields.id
        this.name = fields.name
        this.total = fields.total
        this.pending = fields.pending
        this.failed = fields.failed
        this.failedJobIds = Object.freeze([...fields.failedJobIds])
        this.createdAt = fields.createdAt
        this.cancelledAt = fields.cancelledAt
        this.finishedAt = fields.finishedAt
        this.#cancel = cancel
    }

    /** Jobs done. */
    get processed(): number {
        return this.total - this.pending
    }

    /** The share of jobs done, from 0 to 100. */
    get progress(): number {
        return this.total === 0 ? 100 : Math.round((this.processed / this.total) * 100)
    }

    get finished(): boolean {
        return this.finishedAt !== null
    }

    get cancelled(): boolean {
        return this.cancelledAt !== null
    }

    get hasFailures(): boolean {
        return this.failed > 0
    }

    /** Cancels the batch: its jobs that have not run are skipped. Jobs running finish. */
    cancel(): Promise<void> {
        return this.#cancel(this.id)
    }
}

/** Which callbacks a job's end calls for. */
export interface BatchUpdate {
    readonly batch: Batch
    readonly options: BatchOptions
    readonly runThen: boolean
    readonly runCatch: boolean
    readonly runFinally: boolean
}

/** The `job_batches` table. */
export class BatchStore {
    readonly #connection: () => DatabaseConnection
    readonly #table: string
    readonly #clock: Clock

    constructor(options: { connection: () => DatabaseConnection; table: string; clock: Clock }) {
        this.#connection = options.connection
        this.#table = options.table
        this.#clock = options.clock
    }

    #rows(connection = this.#connection()) {
        return connection.table<BatchRow>(this.#table)
    }

    #now(): number {
        return this.#clock.now().epochMilliseconds
    }

    #batch(row: BatchRow): Batch {
        return new Batch(
            {
                id: row.id,
                name: row.name,
                total: Number(row.total_jobs),
                pending: Number(row.pending_jobs),
                failed: Number(row.failed_jobs),
                failedJobIds: JSON.parse(row.failed_job_ids) as string[],
                createdAt: instant(row.created_at)!,
                cancelledAt: instant(row.cancelled_at),
                finishedAt: instant(row.finished_at),
            },
            (id) => this.cancel(id),
        )
    }

    static #options(row: BatchRow): BatchOptions {
        const options = (row.options === null ? {} : JSON.parse(row.options)) as Partial<BatchOptions>
        return {
            thenJob: options.thenJob ?? null,
            catchJob: options.catchJob ?? null,
            finallyJob: options.finallyJob ?? null,
            allowFailures: options.allowFailures === true,
        }
    }

    async create(id: string, name: string, total: number, options: BatchOptions): Promise<Batch> {
        const now = this.#now()
        const row: BatchRow = {
            id,
            name,
            total_jobs: total,
            pending_jobs: total,
            failed_jobs: 0,
            failed_job_ids: '[]',
            options: JSON.stringify(options),
            cancelled_at: null,
            created_at: now,
            finished_at: total === 0 ? now : null,
        }
        await this.#rows().insert(row)
        return this.#batch(row)
    }

    async find(id: string): Promise<Batch | null> {
        const row = await this.#rows().where('id', id).first()
        return row === null || row === undefined ? null : this.#batch(row)
    }

    /** Batches, the most recent first. */
    async all(limit = 50): Promise<Batch[]> {
        const rows = await this.#rows().orderBy('created_at', 'desc').orderBy('id', 'desc').limit(limit).get()
        return rows.map((row) => this.#batch(row))
    }

    async isCancelled(id: string): Promise<boolean> {
        const row = await this.#rows().select('cancelled_at').where('id', id).first()
        return row !== null && row !== undefined && row.cancelled_at !== null
    }

    async cancel(id: string): Promise<void> {
        const now = this.#now()
        await this.#rows().where('id', id).whereNull('cancelled_at').update({ cancelled_at: now })
        await this.#rows().where('id', id).whereNull('finished_at').update({ finished_at: now })
    }

    /** Counts a job of the batch done; says which callbacks are due. Null when the batch is gone. */
    recordSuccess(id: string, jobId: string): Promise<BatchUpdate | null> {
        return this.#update(id, (row) => {
            const pending = Number(row.pending_jobs) - 1
            const failed = Number(row.failed_jobs)
            const ids = (JSON.parse(row.failed_job_ids) as string[]).filter((failedId) => failedId !== jobId)
            return {
                changes: {
                    pending_jobs: pending,
                    failed_job_ids: JSON.stringify(ids),
                    ...(pending === 0 && row.finished_at === null ? { finished_at: this.#now() } : {}),
                },
                runThen: pending === 0 && row.cancelled_at === null,
                runCatch: false,
                runFinally: pending - failed === 0,
            }
        })
    }

    /** Counts a job of the batch failed for good; cancels the batch at its first failure unless it allows failures. */
    recordFailure(id: string, jobId: string): Promise<BatchUpdate | null> {
        return this.#update(id, (row, options) => {
            const failed = Number(row.failed_jobs) + 1
            const ids = [...(JSON.parse(row.failed_job_ids) as string[]).filter((failedId) => failedId !== jobId), jobId]
            const cancel = failed === 1 && !options.allowFailures && row.cancelled_at === null
            const now = this.#now()
            return {
                changes: {
                    failed_jobs: failed,
                    failed_job_ids: JSON.stringify(ids),
                    ...(cancel ? { cancelled_at: now, ...(row.finished_at === null ? { finished_at: now } : {}) } : {}),
                },
                runThen: false,
                runCatch: failed === 1,
                runFinally: Number(row.pending_jobs) - failed === 0,
            }
        })
    }

    /** Reads, changes and writes one batch in a transaction that holds its row, so concurrent jobs count right. */
    #update(
        id: string,
        change: (
            row: BatchRow,
            options: BatchOptions,
        ) => { changes: Partial<BatchRow>; runThen: boolean; runCatch: boolean; runFinally: boolean },
    ): Promise<BatchUpdate | null> {
        const connection = this.#connection()
        return connection.transaction(async () => {
            const row = await this.#rows(connection).where('id', id).lockForUpdate().first()
            if (row === null || row === undefined) return null
            const options = BatchStore.#options(row)
            const { changes, ...due } = change(row, options)
            await this.#rows(connection).where('id', id).update(changes)
            return { batch: this.#batch({ ...row, ...changes }), options, ...due }
        })
    }

    /**
     * Deletes batches: finished ones older than `finished`, and, when given, unfinished ones and cancelled ones created
     * before those times. Returns how many.
     */
    async prune(before: { finished: Temporal.Instant; unfinished?: Temporal.Instant; cancelled?: Temporal.Instant }): Promise<number> {
        let removed = await this.#rows().whereNotNull('finished_at').where('finished_at', '<', before.finished.epochMilliseconds).delete()
        if (before.unfinished !== undefined) {
            removed += await this.#rows().whereNull('finished_at').where('created_at', '<', before.unfinished.epochMilliseconds).delete()
        }
        if (before.cancelled !== undefined) {
            removed += await this.#rows().whereNotNull('cancelled_at').where('created_at', '<', before.cancelled.epochMilliseconds).delete()
        }
        return removed
    }
}

/** Where a chain or batch sends its jobs and callbacks, unless a job's own definition says otherwise. */
interface Placement {
    readonly queue: string | null
    readonly connection: string | null
}

function stored(call: AnyJobCall, where: Placement): StoredCall {
    return { name: call.job.name, payload: call.payload, queue: where.queue, connection: where.connection }
}

function checkCall(call: unknown, helper: string): AnyJobCall {
    const candidate = call as Partial<AnyJobCall> | null
    if (candidate === null || typeof candidate !== 'object' || typeof candidate.job !== 'object' || !('payload' in candidate)) {
        throw new MimarError('E_INVALID_JOB_CALL', `${helper} takes jobs with their payloads: Job.with(payload).`)
    }
    return candidate as AnyJobCall
}

/** A chain, as `queue.chain()` builds it. */
export interface ChainSpec {
    readonly jobs: readonly AnyJobCall[]
    readonly catchJob: AnyJobCall | null
    readonly queue: string | null
    readonly connection: string | null
    /** Milliseconds before the first job. */
    readonly delay: number
    /** The rest of the chain, stored with the first job. */
    readonly rest: readonly StoredCall[]
    readonly storedCatch: StoredCall | null
}

/** `queue.chain([A.with(a), B.with(b)]).catch(C.with(c)).dispatch()`: jobs that run one after another. */
export class PendingChain {
    readonly #jobs: readonly AnyJobCall[]
    readonly #send: (spec: ChainSpec) => Promise<string | null>
    #catch: AnyJobCall | null = null
    #queue: string | null = null
    #connection: string | null = null
    #delay = 0

    constructor(jobs: readonly AnyJobCall[], send: (spec: ChainSpec) => Promise<string | null>) {
        if (!Array.isArray(jobs) || jobs.length === 0) {
            throw new MimarError(
                'E_EMPTY_CHAIN',
                'queue.chain() needs at least one job: queue.chain([Transcode.with({ id }), Publish.with({ id })]).',
            )
        }
        this.#jobs = jobs.map((job) => checkCall(job, 'queue.chain()'))
        this.#send = send
    }

    /** The job dispatched when a job of the chain fails for good. The rest of the chain does not run. */
    catch(job: AnyJobCall): this {
        this.#catch = checkCall(job, 'catch()')
        return this
    }

    /** Puts every job of the chain on `name`, whatever queue each job names. */
    onQueue(name: string): this {
        this.#queue = name
        return this
    }

    onConnection(name: string): this {
        this.#connection = name
        return this
    }

    /** Runs the first job no sooner than `time` from now. */
    delay(time: DurationInput): this {
        this.#delay = milliseconds(time)
        return this
    }

    /** Queues the first job; it carries the rest. Gives the first job's id. */
    dispatch(): Promise<string | null> {
        const where = { queue: this.#queue, connection: this.#connection }
        return this.#send({
            jobs: this.#jobs,
            catchJob: this.#catch,
            ...where,
            delay: this.#delay,
            rest: this.#jobs.slice(1).map((job) => stored(job, where)),
            storedCatch: this.#catch === null ? null : stored(this.#catch, where),
        })
    }
}

/** A batch, as `queue.batch()` builds it. */
export interface BatchSpec {
    readonly name: string
    readonly jobs: readonly AnyJobCall[]
    readonly thenJob: AnyJobCall | null
    readonly catchJob: AnyJobCall | null
    readonly finallyJob: AnyJobCall | null
    readonly allowFailures: boolean
    readonly queue: string | null
    readonly connection: string | null
    /** The callbacks as stored. */
    readonly options: BatchOptions
}

/**
 * `queue.batch([…]).then(Done.with(p)).catch(Failed.with(p)).finally(Cleanup.with(p)).dispatch()`: jobs that run side
 * by side, with their progress kept. End with `dispatch()`: the batch is not a promise.
 */
export class PendingBatch {
    readonly #jobs: readonly AnyJobCall[]
    readonly #send: (spec: BatchSpec) => Promise<Batch>
    #name = ''
    #then: AnyJobCall | null = null
    #catch: AnyJobCall | null = null
    #finally: AnyJobCall | null = null
    #allowFailures = false
    #queue: string | null = null
    #connection: string | null = null

    constructor(jobs: readonly AnyJobCall[], send: (spec: BatchSpec) => Promise<Batch>) {
        if (!Array.isArray(jobs))
            throw new MimarError('E_INVALID_JOB_CALL', 'queue.batch() takes a list of jobs: queue.batch([ImportRow.with(row), …]).')
        this.#jobs = jobs.map((job) => checkCall(job, 'queue.batch()'))
        this.#send = send
    }

    /** A name, for listing and logs. */
    name(name: string): this {
        this.#name = name
        return this
    }

    /**
     * The job dispatched when every job of the batch is done.
     * Not a promise's `then`: a batch awaited before `dispatch()` is refused with an error saying so.
     */
    // biome-ignore lint/suspicious/noThenProperty: the batch's callbacks are named as Laravel names them.
    then(job: AnyJobCall, ...awaited: unknown[]): this {
        if (typeof job === 'function') {
            // The batch was awaited (or returned from an async function) instead of dispatched.
            const reject = awaited[0] as ((error: unknown) => void) | undefined
            reject?.(
                new MimarError(
                    'E_BATCH_NOT_DISPATCHED',
                    'A batch was awaited before it was dispatched. End it with dispatch(): await queue.batch([…]).dispatch().',
                ),
            )
            return this
        }
        this.#then = checkCall(job, 'then()')
        return this
    }

    /** The job dispatched when a job of the batch first fails for good. */
    catch(job: AnyJobCall): this {
        this.#catch = checkCall(job, 'catch()')
        return this
    }

    /** The job dispatched when every job of the batch has run once, done or failed. */
    finally(job: AnyJobCall): this {
        this.#finally = checkCall(job, 'finally()')
        return this
    }

    /** Lets the batch go on after a job fails. Otherwise the first failure cancels it. */
    allowFailures(allow = true): this {
        this.#allowFailures = allow
        return this
    }

    /** Puts the batch's jobs and callbacks on `name`, whatever queue each job names. */
    onQueue(name: string): this {
        this.#queue = name
        return this
    }

    onConnection(name: string): this {
        this.#connection = name
        return this
    }

    /** Records the batch and queues its jobs. Gives the batch. */
    dispatch(): Promise<Batch> {
        const where = { queue: this.#queue, connection: this.#connection }
        const callback = (job: AnyJobCall | null) => (job === null ? null : stored(job, where))
        return this.#send({
            name: this.#name,
            jobs: this.#jobs,
            thenJob: this.#then,
            catchJob: this.#catch,
            finallyJob: this.#finally,
            allowFailures: this.#allowFailures,
            ...where,
            options: {
                thenJob: callback(this.#then),
                catchJob: callback(this.#catch),
                finallyJob: callback(this.#finally),
                allowFailures: this.#allowFailures,
            },
        })
    }
}
