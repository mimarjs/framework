import type { CacheConfig } from '../config/index.ts';
import type { Clock, Frozen } from '../support/index.ts';
/** A place to keep cache entries and locks. Implement it to add a store: `app.cache().extend('name', (context) => new MyStore())`. */
export interface CacheStore {
    /** The value of `key`, or null when there is none or it has expired. */
    get(key: string): Promise<string | null>;
    /** The values of `keys`, in their order. Optional: without it the cache reads one key at a time. */
    many?(keys: readonly string[]): Promise<(string | null)[]>;
    /** Stores `value` under `key` for `ttl` milliseconds (null: until it is removed), replacing what was there. */
    put(key: string, value: string, ttl: number | null): Promise<void>;
    /** Stores `value` only when `key` holds nothing (or an expired entry), atomically: of two callers, one wins. */
    add(key: string, value: string, ttl: number | null): Promise<boolean>;
    /**
     * Adds `by` to the whole number stored under `key`, atomically, keeping its expiry; a missing key starts from 0 and
     * does not expire. Returns the new number, or null when the stored value is not a whole number.
     */
    increment(key: string, by: number): Promise<number | null>;
    /** Removes `key`; whether it held a live entry. */
    forget(key: string): Promise<boolean>;
    /** Removes every entry whose key starts with `prefix`. Locks stay: they belong to running work. */
    flush(prefix: string): Promise<void>;
    /** Takes the lock `name` for `owner` for `ttl` milliseconds, unless another owner holds it. Whether `owner` holds it now. */
    acquireLock(name: string, owner: string, ttl: number): Promise<boolean>;
    /** Extends the lock to `ttl` milliseconds from now, if `owner` still holds it; whether it did. */
    refreshLock(name: string, owner: string, ttl: number): Promise<boolean>;
    /** Releases the lock if `owner` holds it, atomically; whether it did. */
    releaseLock(name: string, owner: string): Promise<boolean>;
    /** The owner of the lock, or null when it is free. */
    lockOwner(name: string): Promise<string | null>;
    /** Removes expired entries and locks, for stores that keep them until then; returns how many. */
    prune?(): Promise<number>;
    /** Closes what the store opened, when the application stops. */
    close?(): Promise<void>;
}
/** What a custom store's factory receives. */
export interface CacheStoreContext {
    readonly config: Frozen<CacheConfig>;
    readonly basePath: string;
    readonly clock: Clock;
}
export type CacheStoreFactory = (context: CacheStoreContext) => CacheStore;
/** The stored text of a whole number that `increment` can add to, else null. */
export declare function storedInteger(value: string): number | null;
/**
 * Entries in this process's memory, at most `limit` of them: past it, the least recently used goes. Not shared
 * between processes and lost on restart.
 */
export declare class MemoryCacheStore implements CacheStore {
    #private;
    constructor(clock: Clock, limit?: number);
    get(key: string): Promise<string | null>;
    many(keys: readonly string[]): Promise<(string | null)[]>;
    put(key: string, value: string, ttl: number | null): Promise<void>;
    add(key: string, value: string, ttl: number | null): Promise<boolean>;
    increment(key: string, by: number): Promise<number | null>;
    forget(key: string): Promise<boolean>;
    flush(prefix: string): Promise<void>;
    acquireLock(name: string, owner: string, ttl: number): Promise<boolean>;
    refreshLock(name: string, owner: string, ttl: number): Promise<boolean>;
    releaseLock(name: string, owner: string): Promise<boolean>;
    lockOwner(name: string): Promise<string | null>;
    prune(): Promise<number>;
}
/** Stores nothing: every read misses. Locks are always free, so work guarded by one always runs. */
export declare class NullCacheStore implements CacheStore {
    get(): Promise<string | null>;
    many(keys: readonly string[]): Promise<(string | null)[]>;
    put(): Promise<void>;
    add(): Promise<boolean>;
    increment(_key: string, by: number): Promise<number | null>;
    forget(): Promise<boolean>;
    flush(): Promise<void>;
    acquireLock(): Promise<boolean>;
    refreshLock(): Promise<boolean>;
    releaseLock(): Promise<boolean>;
    lockOwner(): Promise<string | null>;
}
