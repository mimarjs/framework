// The cache store contract, and the two stores that need nothing: `memory` and `null`.
//
// A store keeps text under keys, and locks under names, in two separate namespaces. Keys and names arrive with the
// cache's prefix already on them. Times to live are milliseconds; null means no expiry. An expired entry or lock
// counts as absent everywhere.
import type { CacheConfig } from '../config/index.ts'
import type { Clock, Frozen } from '../support/index.ts'

/** A place to keep cache entries and locks. Implement it to add a store: `app.cache().extend('name', (context) => new MyStore())`. */
export interface CacheStore {
    /** The value of `key`, or null when there is none or it has expired. */
    get(key: string): Promise<string | null>
    /** The values of `keys`, in their order. Optional: without it the cache reads one key at a time. */
    many?(keys: readonly string[]): Promise<(string | null)[]>
    /** Stores `value` under `key` for `ttl` milliseconds (null: until it is removed), replacing what was there. */
    put(key: string, value: string, ttl: number | null): Promise<void>
    /** Stores `value` only when `key` holds nothing (or an expired entry), atomically: of two callers, one wins. */
    add(key: string, value: string, ttl: number | null): Promise<boolean>
    /**
     * Adds `by` to the whole number stored under `key`, atomically, keeping its expiry; a missing key starts from 0 and
     * does not expire. Returns the new number, or null when the stored value is not a whole number.
     */
    increment(key: string, by: number): Promise<number | null>
    /** Removes `key`; whether it held a live entry. */
    forget(key: string): Promise<boolean>
    /** Removes every entry whose key starts with `prefix`. Locks stay: they belong to running work. */
    flush(prefix: string): Promise<void>
    /** Takes the lock `name` for `owner` for `ttl` milliseconds, unless another owner holds it. Whether `owner` holds it now. */
    acquireLock(name: string, owner: string, ttl: number): Promise<boolean>
    /** Extends the lock to `ttl` milliseconds from now, if `owner` still holds it; whether it did. */
    refreshLock(name: string, owner: string, ttl: number): Promise<boolean>
    /** Releases the lock if `owner` holds it, atomically; whether it did. */
    releaseLock(name: string, owner: string): Promise<boolean>
    /** The owner of the lock, or null when it is free. */
    lockOwner(name: string): Promise<string | null>
    /** Removes expired entries and locks, for stores that keep them until then; returns how many. */
    prune?(): Promise<number>
    /** Closes what the store opened, when the application stops. */
    close?(): Promise<void>
}

/** What a custom store's factory receives. */
export interface CacheStoreContext {
    readonly config: Frozen<CacheConfig>
    readonly basePath: string
    readonly clock: Clock
}

export type CacheStoreFactory = (context: CacheStoreContext) => CacheStore

/** The stored text of a whole number that `increment` can add to, else null. */
export function storedInteger(value: string): number | null {
    if (!/^-?\d{1,16}$/.test(value)) return null
    const number = Number(value)
    return Number.isSafeInteger(number) ? number : null
}

interface Entry {
    value: string
    /** Epoch milliseconds, or null for no expiry. */
    expires: number | null
}

interface HeldLock {
    owner: string
    expires: number
}

/**
 * Entries in this process's memory, at most `limit` of them: past it, the least recently used goes. Not shared
 * between processes and lost on restart.
 */
export class MemoryCacheStore implements CacheStore {
    readonly #entries = new Map<string, Entry>()
    readonly #locks = new Map<string, HeldLock>()
    readonly #clock: Clock
    readonly #limit: number

    constructor(clock: Clock, limit = 10_000) {
        this.#clock = clock
        this.#limit = limit
    }

    #now(): number {
        return this.#clock.now().epochMilliseconds
    }

    /** The live entry of `key`, moved to the most recently used end; an expired one is removed. */
    #live(key: string): Entry | null {
        const entry = this.#entries.get(key)
        if (entry === undefined) return null
        this.#entries.delete(key)
        if (entry.expires !== null && entry.expires <= this.#now()) return null
        this.#entries.set(key, entry)
        return entry
    }

    #set(key: string, value: string, ttl: number | null): void {
        this.#entries.delete(key)
        this.#entries.set(key, { value, expires: ttl === null ? null : this.#now() + ttl })
        while (this.#entries.size > this.#limit) this.#entries.delete(this.#entries.keys().next().value!)
    }

    #heldLock(name: string): HeldLock | null {
        const lock = this.#locks.get(name)
        if (lock === undefined) return null
        if (lock.expires <= this.#now()) {
            this.#locks.delete(name)
            return null
        }
        return lock
    }

    async get(key: string): Promise<string | null> {
        return this.#live(key)?.value ?? null
    }

    async many(keys: readonly string[]): Promise<(string | null)[]> {
        return keys.map((key) => this.#live(key)?.value ?? null)
    }

    async put(key: string, value: string, ttl: number | null): Promise<void> {
        this.#set(key, value, ttl)
    }

    async add(key: string, value: string, ttl: number | null): Promise<boolean> {
        if (this.#live(key) !== null) return false
        this.#set(key, value, ttl)
        return true
    }

    async increment(key: string, by: number): Promise<number | null> {
        const entry = this.#live(key)
        if (entry === null) {
            this.#set(key, String(by), null)
            return by
        }
        const current = storedInteger(entry.value)
        if (current === null) return null
        entry.value = String(current + by)
        return current + by
    }

    async forget(key: string): Promise<boolean> {
        const live = this.#live(key) !== null
        this.#entries.delete(key)
        return live
    }

    async flush(prefix: string): Promise<void> {
        for (const key of [...this.#entries.keys()]) if (key.startsWith(prefix)) this.#entries.delete(key)
    }

    async acquireLock(name: string, owner: string, ttl: number): Promise<boolean> {
        const held = this.#heldLock(name)
        if (held !== null && held.owner !== owner) return false
        this.#locks.set(name, { owner, expires: this.#now() + ttl })
        return true
    }

    async refreshLock(name: string, owner: string, ttl: number): Promise<boolean> {
        const held = this.#heldLock(name)
        if (held === null || held.owner !== owner) return false
        held.expires = this.#now() + ttl
        return true
    }

    async releaseLock(name: string, owner: string): Promise<boolean> {
        const held = this.#heldLock(name)
        if (held === null || held.owner !== owner) return false
        this.#locks.delete(name)
        return true
    }

    async lockOwner(name: string): Promise<string | null> {
        return this.#heldLock(name)?.owner ?? null
    }

    async prune(): Promise<number> {
        const now = this.#now()
        let removed = 0
        for (const [key, entry] of [...this.#entries]) {
            if (entry.expires !== null && entry.expires <= now) {
                this.#entries.delete(key)
                removed++
            }
        }
        for (const [name, lock] of [...this.#locks]) {
            if (lock.expires <= now) {
                this.#locks.delete(name)
                removed++
            }
        }
        return removed
    }
}

/** Stores nothing: every read misses. Locks are always free, so work guarded by one always runs. */
export class NullCacheStore implements CacheStore {
    async get(): Promise<string | null> {
        return null
    }

    async many(keys: readonly string[]): Promise<(string | null)[]> {
        return keys.map(() => null)
    }

    async put(): Promise<void> {}

    async add(): Promise<boolean> {
        return false
    }

    async increment(_key: string, by: number): Promise<number | null> {
        return by
    }

    async forget(): Promise<boolean> {
        return false
    }

    async flush(): Promise<void> {}

    async acquireLock(): Promise<boolean> {
        return true
    }

    async refreshLock(): Promise<boolean> {
        return true
    }

    async releaseLock(): Promise<boolean> {
        return true
    }

    async lockOwner(): Promise<string | null> {
        return null
    }
}
