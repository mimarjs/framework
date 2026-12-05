import type { DatabaseConnection } from '../db/index.ts';
import type { Clock } from '../support/index.ts';
/** A job that failed for good. */
export interface FailedJob {
    /** The job's id, as `dispatch` returned it. */
    readonly id: string;
    readonly connection: string;
    readonly queue: string;
    /** The job's name, read from its envelope. */
    readonly name: string;
    /** The stored envelope, which `queue:retry` queues again. */
    readonly envelope: string;
    /** The error, with its stack. */
    readonly exception: string;
    readonly failedAt: Temporal.Instant;
}
/** The text recorded for an error: its stack, or what it says. */
export declare function describeError(error: unknown): string;
export declare class FailedJobStore {
    #private;
    constructor(options: {
        connection: () => DatabaseConnection;
        table: string;
        clock: Clock;
    });
    /** Records a job that failed for good. A record with the same id is replaced. */
    record(job: {
        id: string;
        connection: string;
        queue: string;
        envelope: string;
    }, error: unknown): Promise<void>;
    /** Every failed job, the most recent first. */
    all(): Promise<FailedJob[]>;
    find(id: string): Promise<FailedJob | null>;
    /** Removes one record; whether there was one. */
    forget(id: string): Promise<boolean>;
    /** Removes every record; returns how many. */
    flush(): Promise<number>;
    /** Removes the records of jobs that failed before `before`; returns how many. */
    prune(before: Temporal.Instant): Promise<number>;
}
