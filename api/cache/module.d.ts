import type { DurationInput } from '../support/index.ts';
import type { Cache, Lock } from './cache.ts';
export declare const cache: Readonly<{
    /** The value of `key`, or null when there is none or it has expired: `await cache.get<Rates>('rates')`. */
    get: <T = unknown>(key: string) => Promise<T | null>;
    /** The values of `keys`, each null when missing. */
    many: <T = unknown>(keys: readonly string[]) => Promise<Record<string, T | null>>;
    /** Whether `key` holds a value. */
    has: (key: string) => Promise<boolean>;
    /** Stores `value` under `key` for `ttl`: `await cache.put('rates', rates, '10 minutes')`. */
    put: (key: string, value: unknown, ttl: DurationInput) => Promise<void>;
    /** Stores `value` under `key` until it is forgotten. */
    forever: (key: string, value: unknown) => Promise<void>;
    /** Stores several values for `ttl`. */
    putMany: (values: Readonly<Record<string, unknown>>, ttl: DurationInput) => Promise<void>;
    /** Stores `value` only if `key` holds none; whether it did. */
    add: (key: string, value: unknown, ttl: DurationInput) => Promise<boolean>;
    /** The value of `key`, which is then forgotten. */
    pull: <T = unknown>(key: string) => Promise<T | null>;
    /** Removes `key`; whether it held a value. */
    forget: (key: string) => Promise<boolean>;
    /** Adds `by` (1 by default) to the whole number under `key`, atomically; returns the result. */
    increment: (key: string, by?: number) => Promise<number>;
    /** Subtracts `by` (1 by default) from the whole number under `key`, atomically; returns the result. */
    decrement: (key: string, by?: number) => Promise<number>;
    /** The value of `key`, or else the result of `compute`, stored for `ttl`; concurrent misses share one computation. */
    remember: <T>(key: string, ttl: DurationInput, compute: () => T | Promise<T>) => Promise<Awaited<T>>;
    /** Fresh for the first duration, then served stale up to the second while it is computed again in the background. */
    flexible: <T>(key: string, durations: readonly [fresh: DurationInput, stale: DurationInput], compute: () => T | Promise<T>) => Promise<Awaited<T>>;
    /** Removes every entry of the default store under this application's prefix. Locks stay. */
    flush: () => Promise<void>;
    /** An atomic lock: `const lock = cache.lock('reports:monthly', '30s')`. */
    lock: (name: string, ttl: DurationInput) => Lock;
    /** The lock `name` as held by `owner`, to release it from another process. */
    restoreLock: (name: string, owner: string) => Lock;
    /** The cache on another store: `cache.store('redis')`. */
    store: (name: string) => Cache;
    /** Makes the tables of the `database` store, in a migration: `await cache.createTables()`. */
    createTables: () => Promise<void>;
}>;
