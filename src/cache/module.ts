// `cache`: the default store of the current application (CACHE_STORE), and the other stores by name.
import { currentApplication } from '../scope/index.ts'
import type { DurationInput } from '../support/index.ts'
import type { Cache, Lock } from './cache.ts'
import { createCacheTables } from './database.ts'
import { CacheManager } from './manager.ts'

function manager(helper: string): CacheManager {
    return currentApplication(helper).resolve(CacheManager)
}

function current(helper: string): Cache {
    return manager(helper).default()
}

export const cache = Object.freeze({
    /** The value of `key`, or null when there is none or it has expired: `await cache.get<Rates>('rates')`. */
    get: async <T = unknown>(key: string): Promise<T | null> => current('cache.get()').get<T>(key),
    /** The values of `keys`, each null when missing. */
    many: async <T = unknown>(keys: readonly string[]): Promise<Record<string, T | null>> => current('cache.many()').many<T>(keys),
    /** Whether `key` holds a value. */
    has: async (key: string): Promise<boolean> => current('cache.has()').has(key),
    /** Stores `value` under `key` for `ttl`: `await cache.put('rates', rates, '10 minutes')`. */
    put: async (key: string, value: unknown, ttl: DurationInput): Promise<void> => current('cache.put()').put(key, value, ttl),
    /** Stores `value` under `key` until it is forgotten. */
    forever: async (key: string, value: unknown): Promise<void> => current('cache.forever()').forever(key, value),
    /** Stores several values for `ttl`. */
    putMany: async (values: Readonly<Record<string, unknown>>, ttl: DurationInput): Promise<void> =>
        current('cache.putMany()').putMany(values, ttl),
    /** Stores `value` only if `key` holds none; whether it did. */
    add: async (key: string, value: unknown, ttl: DurationInput): Promise<boolean> => current('cache.add()').add(key, value, ttl),
    /** The value of `key`, which is then forgotten. */
    pull: async <T = unknown>(key: string): Promise<T | null> => current('cache.pull()').pull<T>(key),
    /** Removes `key`; whether it held a value. */
    forget: async (key: string): Promise<boolean> => current('cache.forget()').forget(key),
    /** Adds `by` (1 by default) to the whole number under `key`, atomically; returns the result. */
    increment: async (key: string, by?: number): Promise<number> => current('cache.increment()').increment(key, by),
    /** Subtracts `by` (1 by default) from the whole number under `key`, atomically; returns the result. */
    decrement: async (key: string, by?: number): Promise<number> => current('cache.decrement()').decrement(key, by),
    /** The value of `key`, or else the result of `compute`, stored for `ttl`; concurrent misses share one computation. */
    remember: async <T>(key: string, ttl: DurationInput, compute: () => T | Promise<T>): Promise<Awaited<T>> =>
        current('cache.remember()').remember(key, ttl, compute),
    /** Fresh for the first duration, then served stale up to the second while it is computed again in the background. */
    flexible: async <T>(
        key: string,
        durations: readonly [fresh: DurationInput, stale: DurationInput],
        compute: () => T | Promise<T>,
    ): Promise<Awaited<T>> => current('cache.flexible()').flexible(key, durations, compute),
    /** Removes every entry of the default store under this application's prefix. Locks stay. */
    flush: async (): Promise<void> => current('cache.flush()').flush(),
    /** An atomic lock: `const lock = cache.lock('reports:monthly', '30s')`. */
    lock: (name: string, ttl: DurationInput): Lock => current('cache.lock()').lock(name, ttl),
    /** The lock `name` as held by `owner`, to release it from another process. */
    restoreLock: (name: string, owner: string): Lock => current('cache.restoreLock()').restoreLock(name, owner),
    /** The cache on another store: `cache.store('redis')`. */
    store: (name: string): Cache => manager('cache.store()').store(name),
    /** Makes the tables of the `database` store, in a migration: `await cache.createTables()`. */
    createTables: async (): Promise<void> => createCacheTables(),
})
