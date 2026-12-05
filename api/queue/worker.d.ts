import { MimarError } from '../errors/index.ts';
import type { QueueManager } from './manager.ts';
/** Thrown into the failed record of a job no worker could run: its name is not registered on this application. */
export declare class UnknownJobError extends MimarError {
    constructor(name: string, version: string);
}
/** Recorded when a job comes back with no attempts left: an earlier attempt ended without a result. */
export declare class MaxAttemptsExceededError extends MimarError {
    constructor(name: string, tries: number);
}
/** Recorded when a job's `retryUntil` has passed. */
export declare class RetryUntilPassedError extends MimarError {
    constructor(name: string);
}
export interface WorkerOptions {
    /** The connection to work (QUEUE_CONNECTION when omitted). */
    readonly connection?: string;
    /** The queues to take jobs from, earlier names first. Default: the connection's queue. */
    readonly queues?: readonly string[];
    /** Jobs in flight at once. Default 1. */
    readonly concurrency?: number;
    /** Milliseconds to wait when the queues are empty. Default 3000. */
    readonly sleep?: number;
    /** Stop after taking this many jobs. */
    readonly maxJobs?: number;
    /** Stop after this many milliseconds. */
    readonly maxTime?: number;
    /** Stop when the queues are empty. */
    readonly stopWhenEmpty?: boolean;
    /** Milliseconds jobs in flight get to finish once `signal` aborts. Default: SERVER_SHUTDOWN_TIMEOUT. */
    readonly shutdownTimeout?: number;
    /** Stops the worker gracefully. */
    readonly signal?: AbortSignal;
    /** Receives a line for each job that starts and ends. */
    readonly log?: (line: string) => void;
    /** Ends the process after a hung job. Default: `process.exit`. */
    readonly exit?: (code: number) => void;
    /** Watches for a blocked event loop from a thread. Default true. */
    readonly watchdog?: boolean;
}
/** Why a worker stopped. */
export type WorkerStop = 'signal' | 'restart' | 'max-jobs' | 'max-time' | 'empty' | 'hung';
export interface WorkerResult {
    readonly stop: WorkerStop;
    /** Jobs taken from the queues. */
    readonly processed: number;
}
/** Works one connection's queues until it is told to stop. */
export declare class QueueWorker {
    #private;
    constructor(manager: QueueManager, options: WorkerOptions & {
        shutdownTimeout: number;
    });
    get connection(): string;
    get queues(): readonly string[];
    /** Works until a stop: the signal, `queue:restart`, a limit, empty queues (`stopWhenEmpty`) or a hung job. */
    run(): Promise<WorkerResult>;
}
