import type { CacheConfig } from '../config/index.ts';
import type { DatabaseConnection } from '../db/index.ts';
import { MimarError } from '../errors/index.ts';
import type { RedisManager } from '../redis/index.ts';
import type { Clock, Frozen } from '../support/index.ts';
import { Cache } from './cache.ts';
import { type CacheStoreFactory } from './store.ts';
/** A store name that is neither built in nor registered. */
export declare class UnknownCacheStoreError extends MimarError {
    constructor(name: string, known: readonly string[]);
}
export interface CacheManagerOptions {
    readonly config: Frozen<CacheConfig>;
    readonly basePath: string;
    readonly clock: Clock;
    readonly drivers?: ReadonlyMap<string, CacheStoreFactory>;
    /** The `database` store's connection by name, or the default connection for null. */
    readonly database?: (name: string | null) => DatabaseConnection;
    /** The application's Redis connections, for the `redis` store. */
    readonly redis?: () => RedisManager;
    /** Records a failure of background work. */
    readonly report?: (error: unknown) => void;
}
export declare class CacheManager {
    #private;
    static readonly builtInStores: readonly string[];
    readonly config: Frozen<CacheConfig>;
    constructor(options: CacheManagerOptions);
    /** Whether `name` is a store this manager can build. */
    static knows(name: string, drivers: ReadonlyMap<string, unknown>): boolean;
    /** Every store name: the built-in ones and the registered ones. */
    names(): string[];
    /** The cache on the default store (CACHE_STORE). */
    default(): Cache;
    /** The cache on the store `name`: `cache.store('redis')`. */
    store(name: string): Cache;
    /** Removes the expired entries and locks of the store `name`; null when the store removes them itself. */
    prune(name: string): Promise<number | null>;
    /** Closes the stores that opened something. */
    close(): Promise<void>;
}
