import type { Cache } from '../cache/index.ts';
import type { QueueConfig } from '../config/index.ts';
import type { Encrypter } from '../crypt/index.ts';
import type { DatabaseConnection } from '../db/index.ts';
import { MimarError } from '../errors/index.ts';
import type { RedisClient } from '../redis/index.ts';
import { type ContextKey, type ScopeApplication } from '../scope/index.ts';
import type { Clock, Frozen } from '../support/index.ts';
import { BatchStore, PendingBatch, PendingChain } from './batches.ts';
import { type QueueDriver, type QueueDriverFactory } from './driver.ts';
import { type Envelope } from './envelope.ts';
import { FailedJobStore } from './failed.ts';
import { QueueFake } from './fake.ts';
import { type AnyJob, type DispatchOptions, type AnyJobCall, JobDispatcher } from './job.ts';
/** Thrown when a job is dispatched on an application that does not know it. */
export declare class UnregisteredJobError extends MimarError {
    constructor(name: string);
}
/** Thrown when a dispatch or command names a queue connection that is not configured. */
export declare class UnknownQueueConnectionError extends MimarError {
    constructor(name: string, known: readonly string[]);
}
/** A job read back for running: its envelope and the context its dispatcher had. */
export interface RestoredJob {
    readonly envelope: Envelope;
    readonly values: [ContextKey<unknown>, unknown][];
    readonly hidden: [ContextKey<unknown>, unknown][];
}
export interface QueueManagerOptions {
    readonly config: Frozen<QueueConfig>;
    readonly app: ScopeApplication;
    readonly clock: Clock;
    /** Drivers registered with `app.queue().extend()`, by name. */
    readonly drivers?: ReadonlyMap<string, QueueDriverFactory>;
    /** The application's database connections: null for the default one. */
    readonly database: (name: string | null) => DatabaseConnection;
    /** The application's Redis connections, by name. */
    readonly redis: (name: string) => RedisClient;
    /** Encrypts the hidden context values that travel with a job. */
    readonly encrypter: () => Encrypter;
    /** The cache that keeps pauses, the restart signal and unique-job locks: one that every worker shares. */
    readonly cache: () => Cache;
    /** The application's version, named when a worker meets a job it does not know. */
    readonly version: string;
}
export declare class QueueManager extends JobDispatcher {
    #private;
    static readonly builtInDrivers: readonly string[];
    readonly config: Frozen<QueueConfig>;
    constructor(options: QueueManagerOptions);
    /** Whether `driver` is built in or registered. */
    static knows(driver: string, drivers: ReadonlyMap<string, unknown>): boolean;
    get version(): string;
    /** The application whose jobs these are. */
    get app(): ScopeApplication;
    get clock(): Clock;
    /** The cache of pauses and the restart signal. */
    get cache(): Cache;
    /** Registers a job discovery found. Returns the job already registered under its name, when that is another. */
    register(job: AnyJob): AnyJob | null;
    /** The job named `name`, or undefined. */
    job(name: string): AnyJob | undefined;
    /** Every registered job. */
    jobs(): AnyJob[];
    /** The configured connection names. */
    connections(): string[];
    /** The queue a connection uses when neither the job nor the dispatch names one. */
    defaultQueue(connection: string): string;
    /** The driver of connection `name` (QUEUE_CONNECTION when omitted). The `sync` connection has none. */
    driver(name?: string): QueueDriver;
    /** Whether connection `name` runs its jobs when they are dispatched. */
    isSync(name: string): boolean;
    prepare(job: AnyJob, payload: unknown, helper: string): (options: DispatchOptions) => Promise<string | null>;
    /** Jobs that run one after another: `await queue.chain([A.with(a), B.with(b)]).catch(C.with(c)).dispatch()`. */
    chain(jobs: readonly AnyJobCall[]): PendingChain;
    /**
     * Jobs that run side by side, with their progress kept in `job_batches`:
     * `await queue.batch([ImportRow.with(row), …]).then(ImportDone.with({ id })).dispatch()`.
     */
    batch(jobs: readonly AnyJobCall[]): PendingBatch;
    /** Queues several jobs at once, with one push per queue where the driver allows it. Gives their ids, as dispatch does. */
    bulk(jobs: readonly AnyJobCall[]): Promise<(string | null)[]>;
    /** The `job_batches` table (on DB_QUEUE_CONNECTION). */
    batches(): BatchStore;
    /** What follows a job that is done: its batch counts it, and the next job of its chain is dispatched. */
    completed(envelope: Envelope): Promise<void>;
    /** What follows a job that failed for good: its batch counts it, and its chain's catch job is dispatched. */
    failedForGood(envelope: Envelope): Promise<void>;
    /** Whether the batch `id` was cancelled, so its jobs are skipped. */
    batchCancelled(id: string): Promise<boolean>;
    /**
     * Frees a unique job's lock: it is done, or failed for good. The lock's key is worked out again from the job's
     * definition and payload, as at dispatch, so a stored job frees only the lock its own job and payload take; one that
     * names another key, or a job this application does not know, frees nothing. A key that no longer matches after a
     * deploy changed `uniqueBy` is left to expire after `uniqueFor`.
     */
    releaseUnique(envelope: Envelope): Promise<void>;
    /** Reads a stored job back, with its dispatcher's context. */
    restore(text: string): RestoredJob;
    runNow(job: AnyJob, payload: unknown): Promise<void>;
    /** Milliseconds after a job's timeout before its attempt is given up (QUEUE_TIMEOUT_GRACE). */
    get grace(): number;
    /** The record of failed jobs (QUEUE_FAILED_TABLE). */
    failed(): FailedJobStore;
    /** Queues a failed job again, from its stored envelope, with its errors forgotten. */
    retry(id: string): Promise<boolean>;
    /** Stops workers from taking jobs from `queue` until `resume`. Jobs can still be dispatched to it. */
    pause(connection: string, queue: string): Promise<void>;
    resume(connection: string, queue: string): Promise<void>;
    /** The queues of `queues` that are not paused, in their order. */
    active(connection: string, queues: readonly string[]): Promise<string[]>;
    isPaused(connection: string, queue: string): Promise<boolean>;
    /** Asks every worker to stop after its current jobs: `queue:restart`. */
    restart(): Promise<void>;
    /** When the last restart was asked for, in epoch milliseconds, or null. */
    restartedAt(): Promise<number | null>;
    /** Catches dispatched jobs instead of queueing them (only `jobs`, when given), for assertions. */
    fake(jobs?: readonly AnyJob[]): QueueFake;
    close(): Promise<void>;
}
