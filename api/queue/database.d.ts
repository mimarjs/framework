import type { DatabaseConnection } from '../db/index.ts';
import type { Blueprint } from '../schema/index.ts';
import type { Clock } from '../support/index.ts';
import type { QueueDriver, ReservedJob } from './driver.ts';
export interface DatabaseQueueDriverOptions {
    /** The database connection, looked up on every call. */
    readonly connection: () => DatabaseConnection;
    readonly table: string;
    readonly clock: Clock;
    /** Milliseconds after which a reserved job is due again. */
    readonly retryAfter: number;
}
export declare class DatabaseQueueDriver implements QueueDriver {
    #private;
    constructor(options: DatabaseQueueDriverOptions);
    push(queue: string, envelope: string, delay: number): Promise<void>;
    pushMany(queue: string, envelopes: readonly string[]): Promise<void>;
    pop(queues: readonly string[], count: number): Promise<ReservedJob[]>;
    ack(job: ReservedJob): Promise<void>;
    release(job: ReservedJob, delay: number, envelope: string): Promise<void>;
    size(queue: string): Promise<number>;
    clear(queue: string): Promise<number>;
}
/** The columns of the jobs table. */
export declare function jobColumns(table: Blueprint): void;
/** The columns of the failed jobs table. */
export declare function failedJobColumns(table: Blueprint): void;
/** The columns of the job batches table. */
export declare function jobBatchColumns(table: Blueprint): void;
/**
 * Makes the queue's tables: DB_QUEUE_TABLE (`jobs`), QUEUE_FAILED_TABLE (`failed_jobs`) and `job_batches`, on
 * DB_QUEUE_CONNECTION, or on the migration's connection when that is unset. Call it in a migration.
 */
export declare function createQueueTables(): Promise<void>;
