// The `database` cache store: entries in the `cache` table and locks in `cache_locks`, made by `cache.createTables()`
// in a migration and shared by every process that uses the database.
//
// Keys are kept as the hex of their UTF-8 bytes. MySQL compares text without regard to case, so `User` and `user`
// would otherwise be one row; hex has one spelling per key, sorts and matches prefixes the same on every database.
// Expiry times are epoch milliseconds read from the application's clock.
import { createHash } from 'node:crypto'
import { ConfigRepository } from '../config/index.ts'
import type { DatabaseConnection } from '../db/index.ts'
import type { Blueprint } from '../schema/index.ts'
import { currentApplication } from '../scope/index.ts'
import type { Clock } from '../support/index.ts'
import { type CacheStore, storedInteger } from './store.ts'

/** The expiry of an entry that does not expire: the end of year 9999. */
const forever = 253_402_300_799_999

/** Hex of at most this many bytes of a key; a longer key keeps them and adds a hash of the whole. */
const keptBytes = 160

/** The stored form of a key or lock name. The `-` never appears in hex, so a long key cannot equal a short one. */
export function rowKey(key: string): string {
    const bytes = Buffer.from(key, 'utf8')
    if (bytes.length <= 2 * keptBytes) return bytes.toString('hex')
    return `${bytes.subarray(0, keptBytes).toString('hex')}-${createHash('sha256').update(bytes).digest('hex')}`
}

export interface DatabaseCacheStoreOptions {
    /** The connection to use, looked up on every call. */
    readonly connection: () => DatabaseConnection
    readonly table: string
    readonly clock: Clock
}

interface CacheRow {
    key: string
    value: string
    expiration: number
}

interface LockRow {
    key: string
    owner: string
    expiration: number
}

export class DatabaseCacheStore implements CacheStore {
    readonly #connection: () => DatabaseConnection
    readonly #table: string
    readonly #lockTable: string
    readonly #clock: Clock

    constructor(options: DatabaseCacheStoreOptions) {
        this.#connection = options.connection
        this.#table = options.table
        this.#lockTable = `${options.table}_locks`
        this.#clock = options.clock
    }

    #now(): number {
        return this.#clock.now().epochMilliseconds
    }

    #expiration(ttl: number | null): number {
        return ttl === null ? forever : this.#now() + ttl
    }

    #entries() {
        return this.#connection().table<CacheRow>(this.#table)
    }

    /**
     * Runs lock queries where other processes see them at once: outside the transactions of this unit of work. SQLite
     * has one writer, which an open transaction holds, so there they run inside it.
     */
    /**
     * Runs a lock's statements outside any transaction. MySQL may pick one of several processes racing for a lock
     * as a deadlock victim; its statement was undone, so the work runs again (three times in all).
     */
    async #locks<T>(work: (connection: DatabaseConnection) => Promise<T>): Promise<T> {
        const connection = this.#connection()
        if (connection.driver.singleWriter) return work(connection)
        for (let attempt = 1; ; attempt++) {
            try {
                return await connection.outsideTransaction(() => work(connection))
            } catch (error) {
                // A QueryError, known by its kind: the cache is loaded without the database layer, so it does not import the class.
                const kind = (error as { kind?: unknown } | null)?.kind
                const retry = kind === 'deadlock' || kind === 'serialization'
                if (!retry || attempt >= 3) throw error
            }
        }
    }

    async get(key: string): Promise<string | null> {
        const row = await this.#entries().select('value').where('key', rowKey(key)).where('expiration', '>', this.#now()).first()
        return row === null || row === undefined ? null : String(row.value)
    }

    async many(keys: readonly string[]): Promise<(string | null)[]> {
        if (keys.length === 0) return []
        const stored = keys.map(rowKey)
        const rows = await this.#entries()
            .select('key', 'value')
            .whereIn('key', [...new Set(stored)])
            .where('expiration', '>', this.#now())
            .get()
        const values = new Map(rows.map((row) => [String(row.key), String(row.value)]))
        return stored.map((key) => values.get(key) ?? null)
    }

    async put(key: string, value: string, ttl: number | null): Promise<void> {
        await this.#entries().upsert({ key: rowKey(key), value, expiration: this.#expiration(ttl) }, 'key', ['value', 'expiration'])
    }

    async add(key: string, value: string, ttl: number | null): Promise<boolean> {
        const stored = rowKey(key)
        const expiration = this.#expiration(ttl)
        if ((await this.#entries().insertOrIgnore({ key: stored, value, expiration })) > 0) return true
        // The key has a row: take it over only if it has expired, in one statement, so of two callers one wins.
        const replaced = await this.#entries().where('key', stored).where('expiration', '<=', this.#now()).update({ value, expiration })
        return replaced > 0
    }

    async increment(key: string, by: number): Promise<number | null> {
        const stored = rowKey(key)
        for (;;) {
            const row = await this.#entries().select('value').where('key', stored).where('expiration', '>', this.#now()).first()
            if (row === null || row === undefined) {
                if (await this.add(key, String(by), null)) return by
                continue
            }
            const old = String(row.value)
            const current = storedInteger(old)
            if (current === null) return null
            if (by === 0) return current
            // Compare and swap: the update applies only if no one changed the value since it was read.
            const swapped = await this.#entries()
                .where('key', stored)
                .where('value', old)
                .where('expiration', '>', this.#now())
                .update({ value: String(current + by) })
            if (swapped > 0) return current + by
        }
    }

    async forget(key: string): Promise<boolean> {
        const stored = rowKey(key)
        const live = await this.#entries().where('key', stored).where('expiration', '>', this.#now()).delete()
        if (live === 0) await this.#entries().where('key', stored).delete()
        return live > 0
    }

    async flush(prefix: string): Promise<void> {
        const query = this.#entries()
        await (prefix === '' ? query : query.whereLike('key', `${rowKey(prefix)}%`, { caseSensitive: true })).delete()
    }

    acquireLock(name: string, owner: string, ttl: number): Promise<boolean> {
        return this.#locks(async (connection) => {
            const locks = () => connection.table<LockRow>(this.#lockTable)
            const key = rowKey(name)
            const expiration = this.#now() + ttl
            if ((await locks().insertOrIgnore({ key, owner, expiration })) > 0) return true
            const taken = await locks()
                .where('key', key)
                .where((query) => query.where('owner', owner).orWhere('expiration', '<=', this.#now()))
                .update({ owner, expiration })
            return taken > 0
        })
    }

    refreshLock(name: string, owner: string, ttl: number): Promise<boolean> {
        return this.#locks(async (connection) => {
            const refreshed = await connection
                .table<LockRow>(this.#lockTable)
                .where('key', rowKey(name))
                .where('owner', owner)
                .where('expiration', '>', this.#now())
                .update({ expiration: this.#now() + ttl })
            return refreshed > 0
        })
    }

    releaseLock(name: string, owner: string): Promise<boolean> {
        return this.#locks(async (connection) => {
            const released = await connection
                .table<LockRow>(this.#lockTable)
                .where('key', rowKey(name))
                .where('owner', owner)
                .where('expiration', '>', this.#now())
                .delete()
            return released > 0
        })
    }

    lockOwner(name: string): Promise<string | null> {
        return this.#locks(async (connection) => {
            const row = await connection
                .table<LockRow>(this.#lockTable)
                .select('owner')
                .where('key', rowKey(name))
                .where('expiration', '>', this.#now())
                .first()
            return row === null || row === undefined ? null : String(row.owner)
        })
    }

    async prune(): Promise<number> {
        const now = this.#now()
        const entries = await this.#entries().where('expiration', '<=', now).delete()
        const locks = await this.#locks((connection) => connection.table<LockRow>(this.#lockTable).where('expiration', '<=', now).delete())
        return entries + locks
    }
}

/** The columns of the cache table. */
export function cacheColumns(table: Blueprint): void {
    table.string('key', 512).primary()
    table.longText('value')
    table.bigInteger('expiration').index()
}

/** The columns of the cache's lock table. */
export function cacheLockColumns(table: Blueprint): void {
    table.string('key', 512).primary()
    table.string('owner')
    table.bigInteger('expiration').index()
}

/**
 * Makes the tables the `database` store uses (CACHE_TABLE, `cache` by default, and `<table>_locks`) on
 * CACHE_CONNECTION, or on the migration's connection when that is unset. Call it in a migration: `await cache.createTables()`.
 */
export async function createCacheTables(): Promise<void> {
    const { connection, table } = currentApplication('cache.createTables()').resolve(ConfigRepository).framework.cache
    // Loaded here, in a migration: the rest of the cache (and the HTTP layer's rate limits, which use it) loads nothing
    // of the database layer.
    const { schema } = await import('../schema/index.ts')
    const builder = connection === null ? schema : schema.connection(connection)
    await builder.create(table, cacheColumns)
    await builder.create(`${table}_locks`, cacheLockColumns)
}
