import type { DatabaseConnection } from '../db/index.ts';
import type { Blueprint } from '../schema/index.ts';
import type { Clock } from '../support/index.ts';
import { type CacheStore } from './store.ts';
/** The stored form of a key or lock name. The `-` never appears in hex, so a long key cannot equal a short one. */
export declare function rowKey(key: string): string;
export interface DatabaseCacheStoreOptions {
    /** The connection to use, looked up on every call. */
    readonly connection: () => DatabaseConnection;
    readonly table: string;
    readonly clock: Clock;
}
export declare class DatabaseCacheStore implements CacheStore {
    #private;
    constructor(options: DatabaseCacheStoreOptions);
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
/** The columns of the cache table. */
export declare function cacheColumns(table: Blueprint): void;
/** The columns of the cache's lock table. */
export declare function cacheLockColumns(table: Blueprint): void;
/**
 * Makes the tables the `database` store uses (CACHE_TABLE, `cache` by default, and `<table>_locks`) on
 * CACHE_CONNECTION, or on the migration's connection when that is unset. Call it in a migration: `await cache.createTables()`.
 */
export declare function createCacheTables(): Promise<void>;
