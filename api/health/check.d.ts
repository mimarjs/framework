import { MimarError } from '../errors/index.ts';
import type { HealthCheck } from '../http/index.ts';
import type { DurationInput } from '../support/index.ts';
export interface HealthCheckOptions {
    /** The name the health route lists when the check fails; each built-in check has its own. */
    name?: string;
    /** How long the check may take before it fails: `'2s'` by default. */
    timeout?: DurationInput;
}
/** Thrown by a check that found what it checks unwell. Its message goes to the log, never to the caller. */
export declare class HealthCheckFailedError extends MimarError {
    constructor(message: string);
}
/**
 * A check of your own: `check('billing', () => resolve(Billing).ping())`. It fails when the function throws or
 * returns `false`.
 */
declare function custom(name: string, run: (signal: AbortSignal) => unknown, options?: Omit<HealthCheckOptions, 'name'>): HealthCheck;
export declare const check: typeof custom & {
    /** Runs `select 1` on the default connection, or on `connection`. */
    database(options?: HealthCheckOptions & {
        connection?: string;
    }): HealthCheck;
    /** Stores a value in the default cache store, or in `store`, reads it back and forgets it. */
    cache(options?: HealthCheckOptions & {
        store?: string;
    }): HealthCheck;
    /**
     * Counts the jobs on the default queue, or on `queue` of `connection`: it fails when the queue cannot be read, or
     * holds more than `maxSize` jobs.
     */
    queue(options?: HealthCheckOptions & {
        connection?: string;
        queue?: string;
        maxSize?: number;
    }): HealthCheck;
    /** Sends PING on the default Redis connection, or on `connection`. */
    redis(options?: HealthCheckOptions & {
        connection?: string;
    }): HealthCheck;
};
export {};
