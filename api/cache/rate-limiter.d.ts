import type { Clock, DurationInput } from '../support/index.ts';
import type { Cache } from './cache.ts';
/** How many attempts, over how long: `{ perMinute: 60 }`, `{ per: [100, '1 day'] }`. */
export type Limit = {
    perMinute: number;
} | {
    perHour: number;
} | {
    perDay: number;
} | {
    per: readonly [number | string, DurationInput];
};
/** The state of one bucket: tokens left, as of `at` (epoch milliseconds). */
export interface BucketState {
    readonly tokens: number;
    readonly at: number;
}
/**
 * Where buckets are kept. `update` must be atomic per key: it reads the state (null when there is none), applies
 * `change`, and stores the result for `ttl` milliseconds. The cache's stores implement it.
 */
export interface RateLimitStore {
    update<R>(key: string, change: (state: BucketState | null) => {
        state: BucketState;
        result: R;
    }, ttl: number): Promise<R>;
    forget(key: string): Promise<void>;
}
/**
 * Buckets in a cache store. An update holds the bucket's cache lock while it reads and writes, so attempts from other
 * processes are counted one after the other; attempts from this process queue per bucket before they take the lock.
 */
export declare class CacheRateLimitStore implements RateLimitStore {
    #private;
    /** `cache` is called on each update, so the store is chosen on first use. */
    constructor(cache: () => Cache);
    update<R>(key: string, change: (state: BucketState | null) => {
        state: BucketState;
        result: R;
    }, ttl: number): Promise<R>;
    forget(key: string): Promise<void>;
}
/** Buckets in this process's memory: limits are per process. */
export declare class MemoryRateLimitStore implements RateLimitStore {
    #private;
    constructor(clock: Clock);
    update<R>(key: string, change: (state: BucketState | null) => {
        state: BucketState;
        result: R;
    }, ttl: number): Promise<R>;
    forget(key: string): Promise<void>;
}
/** The outcome of an attempt. */
export interface Attempt {
    readonly allowed: boolean;
    readonly limit: number;
    /** Attempts left now. */
    readonly remaining: number;
    /** Seconds until the next attempt is allowed (0 when allowed). */
    readonly retryAfter: number;
}
export declare class RateLimiter {
    #private;
    constructor(options: {
        clock: Clock;
        store?: RateLimitStore;
    });
    /** Throws E_INVALID_LIMIT for a limit that cannot work, where it is declared. */
    static check(limit: Limit): void;
    /** Takes one attempt from the key's bucket. */
    hit(key: string, limit: Limit): Promise<Attempt>;
    /** The attempts left, without taking one. */
    remaining(key: string, limit: Limit): Promise<number>;
    clear(key: string): Promise<void>;
}
