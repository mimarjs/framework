import { MimarError } from '../errors/index.ts';
import type { DurationInput } from '../support/index.ts';
declare const jobBrand: unique symbol;
/** What a job's `handle` receives besides its payload. */
export interface JobContext {
    /** The id `dispatch` returned. */
    readonly id: string;
    readonly name: string;
    /** This attempt's number, from 1. */
    readonly attempt: number;
    /** The attempts the job has in all (`tries`). */
    readonly maxTries: number;
    readonly queue: string;
    readonly connection: string;
    /** The batch the job was dispatched in (`queue.batch()`), or whose `then`, `catch` or `finally` job it is; else null. `await queue.findBatch(job.batchId)`. */
    readonly batchId: string | null;
    /** Aborted at the job's timeout and when its worker stops. Pass it to work that can be cancelled. */
    readonly signal: AbortSignal;
    /** Puts the job back on its queue, to run again after `delay`. Counts as an attempt, not as an error. */
    release(delay?: DurationInput): void;
    /** Fails the job now, without another attempt; its `failed` hook runs. */
    fail(error?: unknown): void;
}
/**
 * Job middleware: runs around `handle`. Call `next()` to run the job; return without calling it to skip this attempt,
 * usually after `job.release(delay)`.
 */
export type JobMiddleware<P = any> = (job: JobContext, next: () => Promise<void>, payload: P) => Promise<void>;
export interface JobOptions<P> {
    /** The stable identity stored with each queued job. Renaming it orphans the jobs already queued. */
    name: string;
    /** The queue it goes on unless the dispatch says otherwise. Default: the connection's queue, `default`. */
    queue?: string;
    /** The queue connection it goes to unless the dispatch says otherwise. Default: QUEUE_CONNECTION. */
    connection?: string;
    /** Attempts in all. Default 1. */
    tries?: number;
    /** The wait before each retry: one duration, or one per retry (the last repeats). Default none. */
    backoff?: DurationInput | readonly DurationInput[];
    /** How long an attempt may run before its signal aborts. Default 60 seconds. */
    timeout?: DurationInput;
    /** Gives up this long after the first dispatch, whatever `tries` says. */
    retryUntil?: DurationInput;
    /** Fails after this many thrown errors, even with attempts left. Default: `tries`. */
    maxExceptions?: number;
    /** Skips a dispatch while an identical job is queued or running, for at most this long. */
    uniqueFor?: DurationInput;
    /** What makes two dispatches identical, for `uniqueFor`. Default: the whole payload. */
    uniqueBy?: (payload: P) => string | number;
    middleware?: readonly JobMiddleware<NoInfer<P>>[];
    handle(payload: P, job: JobContext): void | Promise<void>;
    /** Runs once when the job fails for good. */
    failed?(payload: NoInfer<P>, error: unknown): void | Promise<void>;
}
/** Where and when a dispatch goes, as its chained calls set them. */
export interface DispatchOptions {
    readonly delay: number;
    readonly queue: string | null;
    readonly connection: string | null;
    readonly beforeCommit: boolean;
}
/** What dispatches and runs jobs: the application's queue manager, registered under this key. */
export declare abstract class JobDispatcher {
    /** Checks and encodes the payload now; the returned function queues it. */
    abstract prepare(job: AnyJob, payload: unknown, helper: string): (options: DispatchOptions) => Promise<string | null>;
    /** Runs the job now, in this process; its error is thrown. */
    abstract runNow(job: AnyJob, payload: unknown): Promise<void>;
}
/** Thrown when a job's options cannot work, when it is defined. */
export declare class InvalidJobError extends MimarError {
    constructor(name: string, problem: string);
}
/**
 * A dispatch, sent when the current synchronous code finishes, so its chained calls apply first:
 * `await ProcessPodcast.dispatch({ podcastId }).delay('10 minutes').onQueue('low')`. Awaiting it gives the job's id,
 * or null when a unique job (`uniqueFor`) like it is already queued.
 */
export declare class PendingDispatch implements PromiseLike<string | null> {
    #private;
    constructor(send: (options: DispatchOptions) => Promise<string | null>, helper: string);
    /** Runs the job no sooner than `time` from now. */
    delay(time: DurationInput): this;
    onQueue(name: string): this;
    onConnection(name: string): this;
    /** Queues the job at once, even inside a database transaction, instead of after it commits. */
    beforeCommit(): this;
    then<A = string | null, B = never>(onFulfilled?: ((id: string | null) => A | PromiseLike<A>) | null, onRejected?: ((reason: unknown) => B | PromiseLike<B>) | null): Promise<A | B>;
}
/** The arguments of `dispatch`: the payload, which may be left out when the job takes none (or takes null). */
export type PayloadArgs<P> = unknown extends P ? [payload?: P] : undefined extends P ? [payload?: P] : null extends P ? [payload?: P] : [payload: P];
/** A job with its payload, to dispatch later: a link of a chain, a job of a batch, or a callback. `Job.with(payload)`. */
export interface JobCall<P = unknown> {
    readonly job: JobDefinition<P>;
    readonly payload: P;
}
export type AnyJobCall = JobCall<any>;
export interface JobDefinition<P> {
    readonly [jobBrand]: true;
    readonly name: string;
    readonly queue: string | null;
    readonly connection: string | null;
    readonly tries: number;
    /** Milliseconds before each retry; the last repeats. */
    readonly backoff: readonly number[];
    /** Milliseconds. */
    readonly timeout: number;
    /** Milliseconds after the first dispatch, or null. */
    readonly retryUntil: number | null;
    readonly maxExceptions: number;
    /** Milliseconds, or null. */
    readonly uniqueFor: number | null;
    readonly uniqueBy: ((payload: P) => string | number) | null;
    readonly middleware: readonly JobMiddleware[];
    readonly handle: (payload: P, job: JobContext) => void | Promise<void>;
    readonly failed: ((payload: P, error: unknown) => void | Promise<void>) | null;
    /** Queues the job: `await ProcessPodcast.dispatch({ podcastId: 1 })` gives its id. */
    dispatch(...payload: PayloadArgs<P>): PendingDispatch;
    /** Runs the job now, in this process, in a scope of its own; its error is thrown. */
    dispatchSync(...payload: PayloadArgs<P>): Promise<void>;
    /** The job with its payload, to chain, batch or call back later: `queue.chain([Transcode.with({ id }), Publish.with({ id })])`. */
    with(...payload: PayloadArgs<P>): JobCall<P>;
}
export type AnyJob = JobDefinition<any>;
/** The payload type of a job. */
export type JobPayload<J> = J extends JobDefinition<infer P> ? P : never;
/**
 * Defines a job. The payload type comes from `handle` and is checked at every dispatch:
 * `export const ProcessPodcast = defineJob({ name: 'podcasts.process', tries: 3, async handle(payload: { podcastId: number }) {…} })`.
 * The options that read the payload (`uniqueBy`, `middleware`, `failed`) get its type when they come after `handle`;
 * before it, annotate their parameter.
 */
export declare function defineJob<P>(options: JobOptions<P>): JobDefinition<P>;
export declare function isJob(value: unknown): value is AnyJob;
/** The wait before the retry that follows attempt `attempt` (from 1): the backoff list's entry, the last repeating. */
export declare function backoffAfter(job: AnyJob, attempt: number): number;
export {};
