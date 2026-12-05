import { type Limit } from '../cache/index.ts';
import type { DurationInput } from '../support/index.ts';
import type { JobMiddleware } from './job.ts';
type KeyOf<P> = string | ((payload: P) => string | number);
export interface WithoutOverlappingOptions {
    /** When the job is already running elsewhere, run this one again after this long. Default `0s`. */
    readonly releaseAfter?: DurationInput;
    /** How long the lock lasts if its worker dies without freeing it. Default `1 hour`. */
    readonly expireAfter?: DurationInput;
}
/**
 * Runs one job of a kind at a time (per key, when given): `middleware: [withoutOverlapping((p) => p.userId)]`. A job
 * that finds another running is released, to try again after `releaseAfter`.
 */
export declare function withoutOverlapping<P = any>(key?: KeyOf<P>, options?: WithoutOverlappingOptions): JobMiddleware<P>;
/**
 * Limits how often jobs run, on a key they share: `middleware: [rateLimited('mailchimp', { perMinute: 10 })]`. A job
 * over the limit is released until an attempt is free.
 */
export declare function rateLimited<P = any>(key: KeyOf<P>, limit: Limit): JobMiddleware<P>;
export interface ThrottlesExceptionsOptions<P> {
    /** Counts errors per key instead of per job. */
    readonly key?: KeyOf<P>;
}
/**
 * Stops running a job for a while after it throws `maxExceptions` times within `period`, as when the service it calls
 * is down: `middleware: [throttlesExceptions(5, '10 minutes')]`, usually with `retryUntil`. Each error still counts as
 * an attempt and is retried with the job's backoff; while throttled, the job is released until the period ends. A
 * success forgets the errors.
 */
export declare function throttlesExceptions<P = any>(maxExceptions: number, period: DurationInput, options?: ThrottlesExceptionsOptions<P>): JobMiddleware<P>;
export {};
