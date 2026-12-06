// The `database` driver: jobs in the `jobs` table, made by `queue.createTables()` in a migration. A worker reserves
// jobs in one short transaction: it selects due rows with `for update skip locked` (PostgreSQL, MySQL), so two workers
// never take one row, or under SQLite's `begin immediate`, which holds the database's write lock; then it marks them
// reserved and counts the attempt. A reservation is known by its attempt count, so a worker whose job was reserved
// again after QUEUE_RETRY_AFTER cannot delete or release it. Times are epoch milliseconds from the application's clock.
import { ConfigRepository } from '../config/index.ts'
import type { DatabaseConnection } from '../db/index.ts'
import type { Blueprint } from '../schema/index.ts'
import { schema } from '../schema/index.ts'
import { currentApplication } from '../scope/index.ts'
import type { Clock } from '../support/index.ts'
import type { QueueDriver, ReservedJob } from './driver.ts'

interface JobRow {
    id: number | string
    queue: string
    payload: string
    attempts: number
    reserved_at: number | null
    available_at: number
    created_at: number
}

export interface DatabaseQueueDriverOptions {
    /** The database connection, looked up on every call. */
    readonly connection: () => DatabaseConnection
    readonly table: string
    readonly clock: Clock
    /** Milliseconds after which a reserved job is due again. */
    readonly retryAfter: number
}

export class DatabaseQueueDriver implements QueueDriver {
    readonly #connection: () => DatabaseConnection
    readonly #table: string
    readonly #clock: Clock
    readonly #retryAfter: number

    constructor(options: DatabaseQueueDriverOptions) {
        this.#connection = options.connection
        this.#table = options.table
        this.#clock = options.clock
        this.#retryAfter = options.retryAfter
    }

    #now(): number {
        return this.#clock.now().epochMilliseconds
    }

    #jobs(connection = this.#connection()) {
        return connection.table<JobRow>(this.#table)
    }

    async push(queue: string, envelope: string, delay: number): Promise<void> {
        const now = this.#now()
        await this.#jobs().insert({
            queue,
            payload: envelope,
            attempts: 0,
            reserved_at: null,
            available_at: now + Math.max(0, delay),
            created_at: now,
        })
    }

    async pushMany(queue: string, envelopes: readonly string[]): Promise<void> {
        if (envelopes.length === 0) return
        const now = this.#now()
        await this.#jobs().insert(
            envelopes.map((payload) => ({ queue, payload, attempts: 0, reserved_at: null, available_at: now, created_at: now })),
        )
    }

    async pop(queues: readonly string[], count: number): Promise<ReservedJob[]> {
        if (count < 1 || queues.length === 0) return []
        const connection = this.#connection()
        return connection.transaction(async () => {
            const now = this.#now()
            const reserved: ReservedJob[] = []
            for (const queue of queues) {
                const wanted = count - reserved.length
                if (wanted <= 0) break
                const rows = await this.#jobs(connection)
                    .select('id', 'payload', 'attempts')
                    .where('queue', queue)
                    .where((due) =>
                        due
                            .where((waiting) => waiting.whereNull('reserved_at').where('available_at', '<=', now))
                            .orWhere('reserved_at', '<=', now - this.#retryAfter),
                    )
                    .orderBy('id')
                    .limit(wanted)
                    .skipLocked()
                    .get()
                if (rows.length === 0) continue
                await this.#jobs(connection)
                    .whereIn(
                        'id',
                        rows.map((row) => row.id),
                    )
                    .increment('attempts', 1, { reserved_at: now })
                for (const row of rows) {
                    reserved.push({ id: String(row.id), queue, envelope: String(row.payload), attempts: Number(row.attempts) + 1 })
                }
            }
            return reserved
        })
    }

    async ack(job: ReservedJob): Promise<void> {
        await this.#jobs().where('id', job.id).where('attempts', job.attempts).delete()
    }

    async release(job: ReservedJob, delay: number, envelope: string): Promise<void> {
        await this.#jobs()
            .where('id', job.id)
            .where('attempts', job.attempts)
            .update({ payload: envelope, reserved_at: null, available_at: this.#now() + Math.max(0, delay) })
    }

    async size(queue: string): Promise<number> {
        return this.#jobs().where('queue', queue).count()
    }

    async clear(queue: string): Promise<number> {
        return this.#jobs().where('queue', queue).whereNull('reserved_at').delete()
    }
}

/** The columns of the jobs table. */
export function jobColumns(table: Blueprint): void {
    table.id()
    table.string('queue').index()
    table.longText('payload')
    table.integer('attempts')
    table.bigInteger('reserved_at').nullable()
    table.bigInteger('available_at')
    table.bigInteger('created_at')
}

/** The columns of the failed jobs table. */
export function failedJobColumns(table: Blueprint): void {
    table.id()
    table.string('uuid').unique()
    table.string('connection')
    table.string('queue')
    table.longText('payload')
    table.longText('exception')
    table.bigInteger('failed_at').index()
}

/** The columns of the job batches table. */
export function jobBatchColumns(table: Blueprint): void {
    table.string('id').primary()
    table.string('name')
    table.integer('total_jobs')
    table.integer('pending_jobs')
    table.integer('failed_jobs')
    table.longText('failed_job_ids')
    table.longText('options').nullable()
    table.bigInteger('cancelled_at').nullable()
    table.bigInteger('created_at')
    table.bigInteger('finished_at').nullable()
}

/**
 * Makes the queue's tables: DB_QUEUE_TABLE (`jobs`), QUEUE_FAILED_TABLE (`failed_jobs`) and `job_batches`, on
 * DB_QUEUE_CONNECTION, or on the migration's connection when that is unset. Call it in a migration.
 */
export async function createQueueTables(): Promise<void> {
    const config = currentApplication('queue.createTables()').resolve(ConfigRepository).framework.queue
    const jobs = config.connections.database
    const builder = (name: string | null | undefined) => (name === null || name === undefined ? schema : schema.connection(name))
    await builder(jobs?.connection).create(jobs?.table ?? 'jobs', jobColumns)
    await builder(config.failed.connection).create(config.failed.table, failedJobColumns)
    await builder(config.batches.connection).create(config.batches.table, jobBatchColumns)
}
