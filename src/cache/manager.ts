// Builds the cache stores by name, once each: the five built in and those registered with `app.cache().extend()`.
import { join } from 'node:path'
import type { CacheConfig } from '../config/index.ts'
import type { DatabaseConnection } from '../db/index.ts'
import { MimarError } from '../errors/index.ts'
import type { RedisManager } from '../redis/index.ts'
import type { Clock, Frozen } from '../support/index.ts'
import { Cache } from './cache.ts'
import { DatabaseCacheStore } from './database.ts'
import { FileCacheStore } from './file.ts'
import { RedisCacheStore } from './redis.ts'
import { type CacheStore, type CacheStoreFactory, MemoryCacheStore, NullCacheStore } from './store.ts'

/** A store name that is neither built in nor registered. */
export class UnknownCacheStoreError extends MimarError {
    constructor(name: string, known: readonly string[]) {
        super(
            'E_UNKNOWN_DRIVER',
            `There is no cache store named "${name}". The stores are: ${known.join(', ')}. Register another with app.cache().extend().`,
        )
    }
}

export interface CacheManagerOptions {
    readonly config: Frozen<CacheConfig>
    readonly basePath: string
    readonly clock: Clock
    readonly drivers?: ReadonlyMap<string, CacheStoreFactory>
    /** The `database` store's connection by name, or the default connection for null. */
    readonly database?: (name: string | null) => DatabaseConnection
    /** The application's Redis connections, for the `redis` store. */
    readonly redis?: () => RedisManager
    /** Records a failure of background work. */
    readonly report?: (error: unknown) => void
}

export class CacheManager {
    static readonly builtInStores: readonly string[] = ['database', 'file', 'memory', 'null', 'redis']

    readonly config: Frozen<CacheConfig>
    readonly #options: CacheManagerOptions
    readonly #drivers: ReadonlyMap<string, CacheStoreFactory>
    readonly #caches = new Map<string, Cache>()
    readonly #stores = new Map<string, CacheStore>()

    constructor(options: CacheManagerOptions) {
        this.config = options.config
        this.#options = options
        this.#drivers = options.drivers ?? new Map()
    }

    /** Whether `name` is a store this manager can build. */
    static knows(name: string, drivers: ReadonlyMap<string, unknown>): boolean {
        return CacheManager.builtInStores.includes(name) || drivers.has(name)
    }

    /** Every store name: the built-in ones and the registered ones. */
    names(): string[] {
        return [...new Set([...CacheManager.builtInStores, ...this.#drivers.keys()])].sort()
    }

    /** The cache on the default store (CACHE_STORE). */
    default(): Cache {
        return this.store(this.config.store)
    }

    /** The cache on the store `name`: `cache.store('redis')`. */
    store(name: string): Cache {
        const existing = this.#caches.get(name)
        if (existing !== undefined) return existing
        const store = this.#store(name)
        const cache = new Cache({
            name,
            store,
            prefix: this.config.prefix,
            clock: this.#options.clock,
            shared: name !== 'memory' && name !== 'null',
            ...(this.#options.report === undefined ? {} : { report: this.#options.report }),
        })
        this.#caches.set(name, cache)
        return cache
    }

    /** Removes the expired entries and locks of the store `name`; null when the store removes them itself. */
    async prune(name: string): Promise<number | null> {
        const store = this.#store(name)
        return store.prune === undefined ? null : store.prune()
    }

    /** Closes the stores that opened something. */
    async close(): Promise<void> {
        const stores = [...this.#stores.values()]
        this.#stores.clear()
        this.#caches.clear()
        await Promise.all(stores.map((store) => store.close?.()))
    }

    #store(name: string): CacheStore {
        const existing = this.#stores.get(name)
        if (existing !== undefined) return existing
        const store = this.#build(name)
        this.#stores.set(name, store)
        return store
    }

    #build(name: string): CacheStore {
        const { config, basePath, clock } = this.#options
        const custom = this.#drivers.get(name)
        if (custom !== undefined) return custom({ config, basePath, clock })
        switch (name) {
            case 'memory':
                return new MemoryCacheStore(clock, config.memoryLimit)
            case 'null':
                return new NullCacheStore()
            case 'file':
                return new FileCacheStore(join(basePath, config.files), clock)
            case 'database': {
                const database = this.#options.database
                if (database === undefined) {
                    throw new MimarError(
                        'E_UNKNOWN_DRIVER',
                        'The database cache store needs the database: this cache manager was made without one.',
                    )
                }
                return new DatabaseCacheStore({ connection: () => database(config.connection), table: config.table, clock })
            }
            case 'redis': {
                const redis = this.#options.redis
                if (redis === undefined) {
                    throw new MimarError('E_UNKNOWN_DRIVER', 'The redis cache store needs Redis: this cache manager was made without it.')
                }
                return new RedisCacheStore(() => redis().connection(config.redisConnection, 'The redis cache store'))
            }
            default:
                throw new UnknownCacheStoreError(name, this.names())
        }
    }
}
