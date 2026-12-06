import type { DatabaseConnection } from '../db/index.ts';
import type { Clock, DurationInput } from '../support/index.ts';
import type { StoredCall } from './envelope.ts';
import type { AnyJobCall } from './job.ts';
/** A batch's callbacks and settings, as stored. */
export interface BatchOptions {
    readonly thenJob: StoredCall | null;
    readonly catchJob: StoredCall | null;
    readonly finallyJob: StoredCall | null;
    /** Whether the batch goes on after a job fails; otherwise the first failure cancels it. */
    readonly allowFailures: boolean;
}
/** A batch as it stood when it was read: `await queue.findBatch(id)`. */
export declare class Batch {
    #private;
    readonly id: string;
    readonly name: string;
    /** Jobs in the batch. */
    readonly total: number;
    /** Jobs not done yet: waiting, running, or failed. */
    readonly pending: number;
    /** Jobs that failed for good. */
    readonly failed: number;
    /** The ids of the jobs that failed, which `queue:retry` takes. */
    readonly failedJobIds: readonly string[];
    readonly createdAt: Temporal.Instant;
    readonly cancelledAt: Temporal.Instant | null;
    /** When every job was done (or the batch was cancelled). */
    readonly finishedAt: Temporal.Instant | null;
    constructor(fields: {
        id: string;
        name: string;
        total: number;
        pending: number;
        failed: number;
        failedJobIds: readonly string[];
        createdAt: Temporal.Instant;
        cancelledAt: Temporal.Instant | null;
        finishedAt: Temporal.Instant | null;
    }, cancel: (id: string) => Promise<void>);
    /** Jobs done. */
    get processed(): number;
    /** The share of jobs done, from 0 to 100. */
    get progress(): number;
    get finished(): boolean;
    get cancelled(): boolean;
    get hasFailures(): boolean;
    /** Cancels the batch: its jobs that have not run are skipped. Jobs running finish. */
    cancel(): Promise<void>;
}
/** Which callbacks a job's end calls for. */
export interface BatchUpdate {
    readonly batch: Batch;
    readonly options: BatchOptions;
    readonly runThen: boolean;
    readonly runCatch: boolean;
    readonly runFinally: boolean;
}
/** The `job_batches` table. */
export declare class BatchStore {
    #private;
    constructor(options: {
        connection: () => DatabaseConnection;
        table: string;
        clock: Clock;
    });
    create(id: string, name: string, total: number, options: BatchOptions): Promise<Batch>;
    find(id: string): Promise<Batch | null>;
    /** Batches, the most recent first. */
    all(limit?: number): Promise<Batch[]>;
    isCancelled(id: string): Promise<boolean>;
    cancel(id: string): Promise<void>;
    /** Counts a job of the batch done; says which callbacks are due. Null when the batch is gone. */
    recordSuccess(id: string, jobId: string): Promise<BatchUpdate | null>;
    /** Counts a job of the batch failed for good; cancels the batch at its first failure unless it allows failures. */
    recordFailure(id: string, jobId: string): Promise<BatchUpdate | null>;
    /**
     * Deletes batches: finished ones older than `finished`, and, when given, unfinished ones and cancelled ones created
     * before those times. Returns how many.
     */
    prune(before: {
        finished: Temporal.Instant;
        unfinished?: Temporal.Instant;
        cancelled?: Temporal.Instant;
    }): Promise<number>;
}
/** A chain, as `queue.chain()` builds it. */
export interface ChainSpec {
    readonly jobs: readonly AnyJobCall[];
    readonly catchJob: AnyJobCall | null;
    readonly queue: string | null;
    readonly connection: string | null;
    /** Milliseconds before the first job. */
    readonly delay: number;
    /** The rest of the chain, stored with the first job. */
    readonly rest: readonly StoredCall[];
    readonly storedCatch: StoredCall | null;
}
/** `queue.chain([A.with(a), B.with(b)]).catch(C.with(c)).dispatch()`: jobs that run one after another. */
export declare class PendingChain {
    #private;
    constructor(jobs: readonly AnyJobCall[], send: (spec: ChainSpec) => Promise<string | null>);
    /** The job dispatched when a job of the chain fails for good. The rest of the chain does not run. */
    catch(job: AnyJobCall): this;
    /** Puts every job of the chain on `name`, whatever queue each job names. */
    onQueue(name: string): this;
    onConnection(name: string): this;
    /** Runs the first job no sooner than `time` from now. */
    delay(time: DurationInput): this;
    /** Queues the first job; it carries the rest. Gives the first job's id. */
    dispatch(): Promise<string | null>;
}
/** A batch, as `queue.batch()` builds it. */
export interface BatchSpec {
    readonly name: string;
    readonly jobs: readonly AnyJobCall[];
    readonly thenJob: AnyJobCall | null;
    readonly catchJob: AnyJobCall | null;
    readonly finallyJob: AnyJobCall | null;
    readonly allowFailures: boolean;
    readonly queue: string | null;
    readonly connection: string | null;
    /** The callbacks as stored. */
    readonly options: BatchOptions;
}
/**
 * `queue.batch([…]).then(Done.with(p)).catch(Failed.with(p)).finally(Cleanup.with(p)).dispatch()`: jobs that run side
 * by side, with their progress kept. End with `dispatch()`: the batch is not a promise.
 */
export declare class PendingBatch {
    #private;
    constructor(jobs: readonly AnyJobCall[], send: (spec: BatchSpec) => Promise<Batch>);
    /** A name, for listing and logs. */
    name(name: string): this;
    /**
     * The job dispatched when every job of the batch is done.
     * Not a promise's `then`: a batch awaited before `dispatch()` is refused with an error saying so.
     */
    then(job: AnyJobCall, ...awaited: unknown[]): this;
    /** The job dispatched when a job of the batch first fails for good. */
    catch(job: AnyJobCall): this;
    /** The job dispatched when every job of the batch has run once, done or failed. */
    finally(job: AnyJobCall): this;
    /** Lets the batch go on after a job fails. Otherwise the first failure cancels it. */
    allowFailures(allow?: boolean): this;
    /** Puts the batch's jobs and callbacks on `name`, whatever queue each job names. */
    onQueue(name: string): this;
    onConnection(name: string): this;
    /** Records the batch and queues its jobs. Gives the batch. */
    dispatch(): Promise<Batch>;
}
