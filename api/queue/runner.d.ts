import diagnostics from 'node:diagnostics_channel';
import { MimarError } from '../errors/index.ts';
import { type ContextKey, type ScopeApplication } from '../scope/index.ts';
import type { AnyJob } from './job.ts';
/** What `mimar:queue.job` publishes for each attempt. */
export interface QueueJobEvent {
    readonly connection: string;
    readonly queue: string;
    readonly name: string;
    readonly id: string;
    readonly attempt: number;
    /** The dispatching trace the job carries, as a W3C traceparent, or null. */
    readonly traceparent: string | null;
    /** How the attempt ended, set before the trace ends: done, released, failed, fail, timed-out or hung. */
    outcome?: AttemptOutcome['kind'];
    /** What the attempt failed with, when it did. */
    failure?: unknown;
}
/** Traces every job attempt: subscribe with `diagnostics.tracingChannel('mimar:queue.job')`. */
export declare const queueJobChannel: diagnostics.TracingChannel<QueueJobEvent, QueueJobEvent>;
/** The error a job's signal aborts with at its timeout, and the error recorded for an attempt that timed out. */
export declare class JobTimeoutError extends MimarError {
    constructor(job: string, timeout: number, hung?: boolean);
}
/** The error of `job.fail()` when it is given none. */
export declare class JobFailedError extends MimarError {
    constructor(job: string);
}
export type AttemptOutcome = {
    readonly kind: 'done';
}
/** `job.release(delay)`: back on the queue, not counted as an error. */
 | {
    readonly kind: 'released';
    readonly delay: number;
}
/** The handler threw. */
 | {
    readonly kind: 'failed';
    readonly error: unknown;
}
/** `job.fail(error)`: failed for good, without retries. */
 | {
    readonly kind: 'fail';
    readonly error: unknown;
}
/** The handler ended after its timeout aborted its signal. */
 | {
    readonly kind: 'timed-out';
    readonly error: JobTimeoutError;
}
/** The handler had not ended a grace period after its timeout; it is still running. */
 | {
    readonly kind: 'hung';
    readonly error: JobTimeoutError;
};
export interface Attempt {
    readonly app: ScopeApplication;
    readonly job: AnyJob;
    readonly id: string;
    readonly payload: unknown;
    readonly attempt: number;
    readonly queue: string;
    readonly connection: string;
    /** The batch the job belongs to or is a callback of, or null. */
    readonly batchId?: string | null;
    readonly values: Iterable<[ContextKey<unknown>, unknown]>;
    readonly hidden: Iterable<[ContextKey<unknown>, unknown]>;
    /** Milliseconds after the timeout before the attempt is given up as hung. */
    readonly grace: number;
    /** Aborts the attempt's signal from outside: the worker is stopping. */
    readonly stop?: AbortSignal;
    /** Called when the attempt starts and ends, with the real time by which it must end (timeout plus grace), or null. */
    readonly deadline?: (at: number | null) => void;
    /** The dispatching trace, from the job's envelope. */
    readonly traceparent?: string | null;
}
/** Runs one attempt and says how it ended. Never throws for the job's own errors. */
export declare function runAttempt(attempt: Attempt): Promise<AttemptOutcome>;
/** Runs a job's `failed` hook in a scope of its own. Its error is reported, never thrown. */
export declare function runFailedHook(app: ScopeApplication, job: AnyJob, payload: unknown, error: unknown, restore: {
    values: Iterable<[ContextKey<unknown>, unknown]>;
    hidden: Iterable<[ContextKey<unknown>, unknown]>;
}): Promise<void>;
