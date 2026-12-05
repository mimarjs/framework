import diagnostics from 'node:diagnostics_channel';
import { MimarError } from '../errors/index.ts';
import { type Clock, type DurationInput, NotPlainDataError } from '../support/index.ts';
import type { CacheStore } from './store.ts';
/** What `mimar:cache.operation` carries: one call on a store. */
export interface CacheOperationEvent {
    /** The store's name: `memory`, `redis`, … */
    readonly store: string;
    readonly operation: string;
    /** The key or lock name, without the prefix; null for an operation on the whole store. */
    readonly key: string | null;
    /** For reads: whether the key held a value. */
    hit?: boolean;
}
/** Traces every cache operation: subscribe with `diagnostics.tracingChannel('mimar:cache.operation')`. */
export declare const cacheOperationChannel: diagnostics.TracingChannel<CacheOperationEvent, CacheOperationEvent>;
/** A value that cannot be cached: not plain data. */
export declare class CacheValueError extends MimarError {
    constructor(key: string, problem: NotPlainDataError);
}
/** `increment()` on a key whose value is not a whole number. */
export declare class CacheIntegerError extends MimarError {
    constructor(message: string);
}
/** A key or lock name that is not a non-empty string. */
export declare class CacheKeyError extends MimarError {
    constructor(what: string, value: unknown);
}
/** `lock.block()` waited as long as it was told to, and the lock stayed taken. */
export declare class LockTimeoutError extends MimarError {
    readonly lock: string;
    constructor(name: string, waited: DurationInput);
}
export interface CacheOptions {
    /** The store's name, for messages and traces. */
    readonly name: string;
    readonly store: CacheStore;
    /** Put before every key and lock name (CACHE_PREFIX). */
    readonly prefix: string;
    readonly clock: Clock;
    /**
     * Whether other processes see the store's locks (false for `memory` and `null`). `remember` and `flexible` only
     * take a lock against other processes when they do.
     */
    readonly shared?: boolean;
    /** Records a failure of background work (a `flexible` refresh outside a unit of work). */
    readonly report?: (error: unknown) => void;
}
export declare class Cache {
    #private;
    /** The store's name: `memory`, `redis`, … */
    readonly name: string;
    constructor(options: CacheOptions);
    /** The value of `key`, or null when there is none or it has expired. */
    get<T = unknown>(key: string): Promise<T | null>;
    /** The values of `keys`, each null when missing: `await cache.many(['a', 'b'])` → `{ a: 1, b: null }`. */
    many<T = unknown>(keys: readonly string[]): Promise<Record<string, T | null>>;
    /** Whether `key` holds a value (null counts as none). */
    has(key: string): Promise<boolean>;
    /** Stores `value` under `key` for `ttl`: `await cache.put('rates', rates, '10 minutes')`. A ttl of zero or less forgets the key. */
    put(key: string, value: unknown, ttl: DurationInput): Promise<void>;
    /** Stores `value` under `key` until it is forgotten or flushed. */
    forever(key: string, value: unknown): Promise<void>;
    /** Stores several values for `ttl`: `await cache.putMany({ a: 1, b: 2 }, '1 hour')`. */
    putMany(values: Readonly<Record<string, unknown>>, ttl: DurationInput): Promise<void>;
    /** Stores `value` only if `key` holds none; whether it did. Of two callers racing on one key, one wins. */
    add(key: string, value: unknown, ttl: DurationInput): Promise<boolean>;
    /** The value of `key`, which is then forgotten. */
    pull<T = unknown>(key: string): Promise<T | null>;
    /** Removes `key`; whether it held a value. */
    forget(key: string): Promise<boolean>;
    /**
     * Adds `by` (1 by default) to the whole number under `key`, atomically, and returns the result. A missing key starts
     * from 0 and does not expire; an existing one keeps its expiry.
     */
    increment(key: string, by?: number): Promise<number>;
    /** Subtracts `by` (1 by default) from the whole number under `key`; see `increment`. */
    decrement(key: string, by?: number): Promise<number>;
    /**
     * The value of `key`, or else the result of `compute`, stored for `ttl`. Callers that miss together share one call of
     * `compute`: in this process always, and across processes when the store's locks are shared.
     */
    remember<T>(key: string, ttl: DurationInput, compute: () => T | Promise<T>): Promise<Awaited<T>>;
    /**
     * Stale while revalidate: the value is fresh for `fresh`, then served as it is while `compute` runs in the background,
     * after the response (or the command, or the job); after `stale` it is computed again before it is returned.
     */
    flexible<T>(key: string, [fresh, stale]: readonly [DurationInput, DurationInput], compute: () => T | Promise<T>): Promise<Awaited<T>>;
    /** Removes every entry of this cache: the keys with its prefix. Locks stay. */
    flush(): Promise<void>;
    /**
     * An atomic lock: `const lock = cache.lock('reports:monthly', '30s')`, then `if (await lock.acquire()) { … }`. Its
     * owner is a random token; only the owner can release it, and it frees itself after `ttl`.
     */
    lock(name: string, ttl: DurationInput): Lock;
    /** The lock `name` as held by `owner`, to release or refresh it from another process: `cache.restoreLock(name, owner).release()`. */
    restoreLock(name: string, owner: string): Lock;
}
interface LockOptions {
    readonly cache: string;
    readonly store: CacheStore;
    readonly name: string;
    readonly stored: string;
    readonly owner: string;
    /** Milliseconds; null for a restored lock, which takes a ttl when it is acquired or refreshed. */
    readonly ttl: number | null;
}
/** An atomic lock in a cache store. Only its owner can release it, and it frees itself when its time runs out. */
export declare class Lock {
    #private;
    readonly name: string;
    /** The random token that identifies this holder: pass it to another process to release the lock there. */
    readonly owner: string;
    constructor(options: LockOptions);
    /** Takes the lock if it is free; whether this owner holds it now. Never waits. */
    acquire(): Promise<boolean>;
    /** Releases the lock if this owner still holds it; whether it did. A lock that expired and was taken by another owner stays theirs. */
    release(): Promise<boolean>;
    /** Extends the lock to `ttl` (its own duration by default) from now, if this owner still holds it; whether it did. */
    refresh(ttl?: DurationInput): Promise<boolean>;
    /** Waits up to `wait` for the lock, then resolves true; throws LockTimeoutError if it stays taken. */
    block(wait: DurationInput): Promise<true>;
    /** Waits up to `wait` for the lock, runs `work`, releases the lock and returns what `work` returned. */
    block<R>(wait: DurationInput, work: () => R | Promise<R>): Promise<Awaited<R>>;
    /** Runs `work` if the lock is free, then releases it and returns what `work` returned; false when the lock was taken. */
    get<R>(work: () => R | Promise<R>): Promise<Awaited<R> | false>;
}
export {};
