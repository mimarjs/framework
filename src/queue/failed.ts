// Failed jobs: each job that fails for good is recorded in QUEUE_FAILED_TABLE (`failed_jobs`), with its envelope and
// the error, so `queue:failed` can list it and `queue:retry` can queue it again.
import type { DatabaseConnection } from '../db/index.ts'
import type { Clock } from '../support/index.ts'

/** A job that failed for good. */
export interface FailedJob {
    /** The job's id, as `dispatch` returned it. */
    readonly id: string
    readonly connection: string
    readonly queue: string
    /** The job's name, read from its envelope. */
    readonly name: string
    /** The stored envelope, which `queue:retry` queues again. */
    readonly envelope: string
    /** The error, with its stack. */
    readonly exception: string
    readonly failedAt: Temporal.Instant
}

interface FailedRow {
    id: number | string
    uuid: string
    connection: string
    queue: string
    payload: string
    exception: string
    failed_at: number | string
}

/** The text recorded for an error: its stack, or what it says. */
export function describeError(error: unknown): string {
    if (error instanceof Error) return error.stack ?? `${error.name}: ${error.message}`
    return String(error)
}

function nameIn(envelope: string): string {
    try {
        const parsed = JSON.parse(envelope) as { name?: unknown }
        return typeof parsed.name === 'string' ? parsed.name : '(unknown)'
    } catch {
        return '(unreadable)'
    }
}

export class FailedJobStore {
    readonly #connection: () => DatabaseConnection
    readonly #table: string
    readonly #clock: Clock

    constructor(options: { connection: () => DatabaseConnection; table: string; clock: Clock }) {
        this.#connection = options.connection
        this.#table = options.table
        this.#clock = options.clock
    }

    #rows() {
        return this.#connection().table<FailedRow>(this.#table)
    }

    #failed(row: FailedRow): FailedJob {
        return {
            id: String(row.uuid),
            connection: String(row.connection),
            queue: String(row.queue),
            name: nameIn(String(row.payload)),
            envelope: String(row.payload),
            exception: String(row.exception),
            failedAt: Temporal.Instant.fromEpochMilliseconds(Number(row.failed_at)),
        }
    }

    /** Records a job that failed for good. A record with the same id is replaced. */
    async record(job: { id: string; connection: string; queue: string; envelope: string }, error: unknown): Promise<void> {
        // Outside the unit of work's transactions: the record must outlive a rollback. SQLite has one writer, which an
        // open transaction holds, so there it is written in that transaction. (Workers record outside any transaction.)
        const connection = this.#connection()
        const write = () =>
            connection.table<FailedRow>(this.#table).upsert(
                {
                    uuid: job.id,
                    connection: job.connection,
                    queue: job.queue,
                    payload: job.envelope,
                    exception: describeError(error),
                    failed_at: this.#clock.now().epochMilliseconds,
                },
                'uuid',
                ['connection', 'queue', 'payload', 'exception', 'failed_at'],
            )
        await (connection.inTransaction() && !connection.driver.singleWriter ? connection.outsideTransaction(write) : write())
    }

    /** Every failed job, the most recent first. */
    async all(): Promise<FailedJob[]> {
        const rows = await this.#rows().orderBy('failed_at', 'desc').orderBy('id', 'desc').get()
        return rows.map((row) => this.#failed(row))
    }

    async find(id: string): Promise<FailedJob | null> {
        const row = await this.#rows().where('uuid', id).first()
        return row === null || row === undefined ? null : this.#failed(row)
    }

    /** Removes one record; whether there was one. */
    async forget(id: string): Promise<boolean> {
        return (await this.#rows().where('uuid', id).delete()) > 0
    }

    /** Removes every record; returns how many. */
    async flush(): Promise<number> {
        return this.#rows().all().delete()
    }

    /** Removes the records of jobs that failed before `before`; returns how many. */
    async prune(before: Temporal.Instant): Promise<number> {
        return this.#rows().where('failed_at', '<', before.epochMilliseconds).delete()
    }
}
