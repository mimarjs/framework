// The cache: values of plain data under string keys, in a store, with a time to live. One Cache per store; `cache`
// (in module.ts) is the default store of the current application.
import { randomBytes } from 'node:crypto'
import diagnostics from 'node:diagnostics_channel'
import { setTimeout as wait } from 'node:timers/promises'
import { MimarError } from '../errors/index.ts'
import { currentScope, defer, refuseOutsideStep } from '../scope/index.ts'
import { type Clock, type DurationInput, decodePlainData, encodePlainData, NotPlainDataError } from '../support/index.ts'
import { milliseconds } from '../time/index.ts'
import type { CacheStore } from './store.ts'

/** What `mimar:cache.operation` carries: one call on a store. */
export interface CacheOperationEvent {
    /** The store's name: `memory`, `redis`, … */
    readonly store: string
    readonly operation: string
    /** The key or lock name, without the prefix; null for an operation on the whole store. */
    readonly key: string | null
    /** For reads: whether the key held a value. */
    hit?: boolean
}

/** Traces every cache operation: subscribe with `diagnostics.tracingChannel('mimar:cache.operation')`. */
export const cacheOperationChannel = diagnostics.tracingChannel<CacheOperationEvent>('mimar:cache.operation')

/** A value that cannot be cached: not plain data. */
export class CacheValueError extends MimarError {
    constructor(key: string, problem: NotPlainDataError) {
        const where = problem.path === '' ? 'it' : `\`${problem.path}\``
        super(
            'E_CACHE_VALUE',
            problem.model === null
                ? `The value for the cache key "${key}" is not plain data: ${where} is ${problem.found}. Cache plain data: null, booleans, numbers, strings, arrays, plain objects and Temporal values.`
                : `The value for the cache key "${key}" is not plain data: ${where} is ${problem.found}. Cache its id, or the fields you need, and load the model when you read them back.`,
        )
    }
}

/** `increment()` on a key whose value is not a whole number. */
export class CacheIntegerError extends MimarError {
    constructor(message: string) {
        super('E_CACHE_NOT_INTEGER', message)
    }
}

/** A key or lock name that is not a non-empty string. */
export class CacheKeyError extends MimarError {
    constructor(what: string, value: unknown) {
        super('E_CACHE_KEY', `A cache ${what} is a non-empty string, not ${value === '' ? 'an empty string' : typeof value}.`)
    }
}

/** `lock.block()` waited as long as it was told to, and the lock stayed taken. */
export class LockTimeoutError extends MimarError {
    readonly lock: string

    constructor(name: string, waited: DurationInput) {
        super('E_LOCK_TIMEOUT', `The lock "${name}" was not free within ${typeof waited === 'string' ? waited : waited.toString()}.`)
        this.lock = name
    }
}

/** How long `remember` and `flexible` hold the lock that keeps other processes from computing the same value. */
const computeLock = 10_000
/** How often a process waiting for a lock (or for another process's computed value) looks again. */
const pollInterval = 50

function checkName(what: string, value: unknown): asserts value is string {
    if (typeof value !== 'string' || value === '') throw new CacheKeyError(what, value)
}

function ttlOf(ttl: DurationInput): number {
    return milliseconds(ttl)
}

/** The operations that only read; the others write, which a workflow's code outside a step may not do. */
const reads: readonly string[] = ['get', 'many']

/** Runs `work`, traced on `mimar:cache.operation` when something listens. */
function traced<T>(event: CacheOperationEvent, work: () => Promise<T>): Promise<T> {
    if (!reads.includes(event.operation)) refuseOutsideStep('wrote to the cache')
    return cacheOperationChannel.hasSubscribers ? cacheOperationChannel.tracePromise(work, event) : work()
}

export interface CacheOptions {
    /** The store's name, for messages and traces. */
    readonly name: string
    readonly store: CacheStore
    /** Put before every key and lock name (CACHE_PREFIX). */
    readonly prefix: string
    readonly clock: Clock
    /**
     * Whether other processes see the store's locks (false for `memory` and `null`). `remember` and `flexible` only
     * take a lock against other processes when they do.
     */
    readonly shared?: boolean
    /** Records a failure of background work (a `flexible` refresh outside a unit of work). */
    readonly report?: (error: unknown) => void
}

export class Cache {
    /** The store's name: `memory`, `redis`, … */
    readonly name: string
    readonly #store: CacheStore
    readonly #prefix: string
    readonly #clock: Clock
    readonly #shared: boolean
    readonly #report: (error: unknown) => void
    /** Values being computed by `remember` and `flexible` in this process, by key: callers share one computation. */
    readonly #computing = new Map<string, Promise<unknown>>()

    constructor(options: CacheOptions) {
        this.name = options.name
        this.#store = options.store
        this.#prefix = options.prefix
        this.#clock = options.clock
        this.#shared = options.shared ?? true
        this.#report = options.report ?? (() => {})
    }

    #key(key: unknown): string {
        checkName('key', key)
        return this.#prefix + key
    }

    #encode(key: string, value: unknown): string {
        try {
            return encodePlainData(value)
        } catch (error) {
            if (error instanceof NotPlainDataError) throw new CacheValueError(key, error)
            throw error
        }
    }

    #decode<T>(text: string | null): T | null {
        if (text === null) return null
        try {
            return decodePlainData(text) as T
        } catch {
            return null
        }
    }

    #event(operation: string, key: string | null): CacheOperationEvent {
        return { store: this.name, operation, key }
    }

    /** The value of `key`, or null when there is none or it has expired. */
    async get<T = unknown>(key: string): Promise<T | null> {
        const stored = this.#key(key)
        const event = this.#event('get', key)
        return traced(event, async () => {
            const value = this.#decode<T>(await this.#store.get(stored))
            event.hit = value !== null
            return value
        })
    }

    /** The values of `keys`, each null when missing: `await cache.many(['a', 'b'])` → `{ a: 1, b: null }`. */
    async many<T = unknown>(keys: readonly string[]): Promise<Record<string, T | null>> {
        const stored = keys.map((key) => this.#key(key))
        return traced(this.#event('many', null), async () => {
            const values =
                this.#store.many === undefined
                    ? await Promise.all(stored.map((key) => this.#store.get(key)))
                    : await this.#store.many(stored)
            const result: Record<string, T | null> = {}
            keys.forEach((key, index) => {
                result[key] = this.#decode<T>(values[index] ?? null)
            })
            return result
        })
    }

    /** Whether `key` holds a value (null counts as none). */
    async has(key: string): Promise<boolean> {
        return (await this.get(key)) !== null
    }

    /** Stores `value` under `key` for `ttl`: `await cache.put('rates', rates, '10 minutes')`. A ttl of zero or less forgets the key. */
    async put(key: string, value: unknown, ttl: DurationInput): Promise<void> {
        const stored = this.#key(key)
        const lifetime = ttlOf(ttl)
        if (lifetime <= 0) {
            await this.forget(key)
            return
        }
        const text = this.#encode(key, value)
        return traced(this.#event('put', key), () => this.#store.put(stored, text, lifetime))
    }

    /** Stores `value` under `key` until it is forgotten or flushed. */
    async forever(key: string, value: unknown): Promise<void> {
        const stored = this.#key(key)
        const text = this.#encode(key, value)
        return traced(this.#event('put', key), () => this.#store.put(stored, text, null))
    }

    /** Stores several values for `ttl`: `await cache.putMany({ a: 1, b: 2 }, '1 hour')`. */
    async putMany(values: Readonly<Record<string, unknown>>, ttl: DurationInput): Promise<void> {
        const lifetime = ttlOf(ttl)
        const entries = Object.entries(values).map(
            ([key, value]) => [this.#key(key), lifetime > 0 ? this.#encode(key, value) : ''] as const,
        )
        await traced(this.#event('putMany', null), async () => {
            await Promise.all(
                entries.map(([stored, text]) => (lifetime > 0 ? this.#store.put(stored, text, lifetime) : this.#store.forget(stored))),
            )
        })
    }

    /** Stores `value` only if `key` holds none; whether it did. Of two callers racing on one key, one wins. */
    async add(key: string, value: unknown, ttl: DurationInput): Promise<boolean> {
        const stored = this.#key(key)
        const lifetime = ttlOf(ttl)
        if (lifetime <= 0) return false
        const text = this.#encode(key, value)
        return traced(this.#event('add', key), () => this.#store.add(stored, text, lifetime))
    }

    /** The value of `key`, which is then forgotten. */
    async pull<T = unknown>(key: string): Promise<T | null> {
        const value = await this.get<T>(key)
        await this.forget(key)
        return value
    }

    /** Removes `key`; whether it held a value. */
    async forget(key: string): Promise<boolean> {
        const stored = this.#key(key)
        return traced(this.#event('forget', key), () => this.#store.forget(stored))
    }

    /**
     * Adds `by` (1 by default) to the whole number under `key`, atomically, and returns the result. A missing key starts
     * from 0 and does not expire; an existing one keeps its expiry.
     */
    async increment(key: string, by = 1): Promise<number> {
        const stored = this.#key(key)
        if (!Number.isSafeInteger(by)) throw new CacheIntegerError(`increment() and decrement() take a whole number, not ${by}.`)
        return traced(this.#event('increment', key), async () => {
            const total = await this.#store.increment(stored, by)
            if (total === null) {
                throw new CacheIntegerError(
                    `The cache key "${key}" holds a value that is not a whole number, so it cannot be incremented or decremented.`,
                )
            }
            return total
        })
    }

    /** Subtracts `by` (1 by default) from the whole number under `key`; see `increment`. */
    async decrement(key: string, by = 1): Promise<number> {
        return this.increment(key, Number.isSafeInteger(by) ? -by : by)
    }

    /**
     * The value of `key`, or else the result of `compute`, stored for `ttl`. Callers that miss together share one call of
     * `compute`: in this process always, and across processes when the store's locks are shared.
     */
    async remember<T>(key: string, ttl: DurationInput, compute: () => T | Promise<T>): Promise<Awaited<T>> {
        const lifetime = ttlOf(ttl)
        const hit = await this.get<Awaited<T>>(key)
        if (hit !== null) return hit
        return this.#compute<Awaited<T>>(
            key,
            () => this.get<Awaited<T>>(key),
            compute,
            (value) => (lifetime > 0 ? this.put(key, value, ttl) : Promise.resolve()),
        )
    }

    /**
     * Stale while revalidate: the value is fresh for `fresh`, then served as it is while `compute` runs in the background,
     * after the response (or the command, or the job); after `stale` it is computed again before it is returned.
     */
    async flexible<T>(
        key: string,
        [fresh, stale]: readonly [DurationInput, DurationInput],
        compute: () => T | Promise<T>,
    ): Promise<Awaited<T>> {
        const freshFor = ttlOf(fresh)
        const staleFor = ttlOf(stale)
        const createdKey = `mimar:flexible:created:${key}`
        const stored = await this.many<unknown>([key, createdKey])
        const value = stored[key] as Awaited<T> | null
        const created = stored[createdKey]
        if (value !== null && typeof created === 'number') {
            if (this.#now() - created >= freshFor) this.#background(() => this.#refreshFlexible(key, created, staleFor, compute))
            return value
        }
        return this.#compute<Awaited<T>>(
            key,
            async (): Promise<Awaited<T> | null> => {
                const again = await this.many<unknown>([key, createdKey])
                return typeof again[createdKey] === 'number' ? (again[key] as Awaited<T> | null) : null
            },
            compute,
            (computed) => this.#putFlexible(key, computed, staleFor),
        )
    }

    /** Removes every entry of this cache: the keys with its prefix. Locks stay. */
    async flush(): Promise<void> {
        this.#computing.clear()
        return traced(this.#event('flush', null), () => this.#store.flush(this.#prefix))
    }

    /**
     * An atomic lock: `const lock = cache.lock('reports:monthly', '30s')`, then `if (await lock.acquire()) { … }`. Its
     * owner is a random token; only the owner can release it, and it frees itself after `ttl`.
     */
    lock(name: string, ttl: DurationInput): Lock {
        return new Lock({ cache: this.name, store: this.#store, name, stored: this.#lockName(name), owner: newOwner(), ttl: ttlOf(ttl) })
    }

    /** The lock `name` as held by `owner`, to release or refresh it from another process: `cache.restoreLock(name, owner).release()`. */
    restoreLock(name: string, owner: string): Lock {
        checkName('lock owner', owner)
        return new Lock({ cache: this.name, store: this.#store, name, stored: this.#lockName(name), owner, ttl: null })
    }

    #lockName(name: unknown): string {
        checkName('lock name', name)
        return this.#prefix + name
    }

    #now(): number {
        return this.#clock.now().epochMilliseconds
    }

    async #putFlexible(key: string, value: unknown, staleFor: number): Promise<void> {
        if (staleFor <= 0) return
        const text = this.#encode(key, value)
        await traced(this.#event('put', key), async () => {
            await this.#store.put(this.#key(key), text, staleFor)
            await this.#store.put(this.#key(`mimar:flexible:created:${key}`), String(this.#now()), staleFor)
        })
    }

    /** Replaces a stale value, unless another caller is replacing it or already has. */
    async #refreshFlexible<T>(key: string, created: number, staleFor: number, compute: () => T | Promise<T>): Promise<void> {
        const lock = this.lock(`mimar:flexible:${key}`, millisecondsDuration(Math.max(staleFor, 1_000)))
        if (!(await lock.acquire())) return
        try {
            if ((await this.get<number>(`mimar:flexible:created:${key}`)) !== created) return
            await this.#putFlexible(key, await compute(), staleFor)
        } finally {
            await lock.release()
        }
    }

    /** Runs `work` after the current unit of work, or now in the background outside one. */
    #background(work: () => Promise<void>): void {
        if (currentScope() !== undefined) defer(work)
        else work().catch((error: unknown) => this.#report(error))
    }

    /**
     * Computes the value of `key` once: callers in this process share one computation, and with a shared store other
     * processes wait for the one that holds the key's compute lock, then read what it stored.
     */
    #compute<T>(key: string, read: () => Promise<T | null>, compute: () => unknown, store: (value: T) => Promise<void>): Promise<T> {
        const running = this.#computing.get(key)
        if (running !== undefined) return running as Promise<T>
        const run = async (): Promise<T> => {
            const save = async () => {
                const value = (await compute()) as T
                await store(value)
                return value
            }
            if (!this.#shared) return save()
            const lock = this.lock(`mimar:compute:${key}`, millisecondsDuration(computeLock))
            const started = performance.now()
            for (;;) {
                if (await lock.acquire()) {
                    try {
                        const ready = await read()
                        return ready !== null ? ready : await save()
                    } finally {
                        await lock.release()
                    }
                }
                // Another process is computing it: wait for its value, or for its lock to free, but not for ever.
                if (performance.now() - started > computeLock) return save()
                await wait(pollInterval)
                const ready = await read()
                if (ready !== null) return ready
            }
        }
        const promise = run().finally(() => {
            if (this.#computing.get(key) === promise) this.#computing.delete(key)
        })
        this.#computing.set(key, promise)
        return promise
    }
}

/** A duration of `ms` milliseconds, as the cache's ttl arguments take. */
function millisecondsDuration(ms: number): DurationInput {
    return `${ms}ms`
}

function newOwner(): string {
    return randomBytes(16).toString('hex')
}

interface LockOptions {
    readonly cache: string
    readonly store: CacheStore
    readonly name: string
    readonly stored: string
    readonly owner: string
    /** Milliseconds; null for a restored lock, which takes a ttl when it is acquired or refreshed. */
    readonly ttl: number | null
}

/** An atomic lock in a cache store. Only its owner can release it, and it frees itself when its time runs out. */
export class Lock {
    readonly name: string
    /** The random token that identifies this holder: pass it to another process to release the lock there. */
    readonly owner: string
    readonly #cache: string
    readonly #store: CacheStore
    readonly #stored: string
    readonly #ttl: number | null

    constructor(options: LockOptions) {
        this.name = options.name
        this.owner = options.owner
        this.#cache = options.cache
        this.#store = options.store
        this.#stored = options.stored
        this.#ttl = options.ttl
    }

    #event(operation: string): CacheOperationEvent {
        return { store: this.#cache, operation: `lock.${operation}`, key: this.name }
    }

    #lifetime(ttl: DurationInput | undefined, method: string): number {
        const lifetime = ttl === undefined ? this.#ttl : ttlOf(ttl)
        if (lifetime === null) {
            throw new MimarError('E_LOCK_TTL', `lock.${method}() on a restored lock needs a duration: lock.${method}('30s').`)
        }
        if (lifetime <= 0)
            throw new MimarError('E_LOCK_TTL', `A lock's duration must be more than zero: "${this.name}" was given ${lifetime} ms.`)
        return lifetime
    }

    /** Takes the lock if it is free; whether this owner holds it now. Never waits. */
    async acquire(): Promise<boolean> {
        const lifetime = this.#lifetime(undefined, 'acquire')
        return traced(this.#event('acquire'), () => this.#store.acquireLock(this.#stored, this.owner, lifetime))
    }

    /** Releases the lock if this owner still holds it; whether it did. A lock that expired and was taken by another owner stays theirs. */
    async release(): Promise<boolean> {
        return traced(this.#event('release'), () => this.#store.releaseLock(this.#stored, this.owner))
    }

    /** Extends the lock to `ttl` (its own duration by default) from now, if this owner still holds it; whether it did. */
    async refresh(ttl?: DurationInput): Promise<boolean> {
        const lifetime = this.#lifetime(ttl, 'refresh')
        return traced(this.#event('refresh'), () => this.#store.refreshLock(this.#stored, this.owner, lifetime))
    }

    /** Waits up to `wait` for the lock, then resolves true; throws LockTimeoutError if it stays taken. */
    block(wait: DurationInput): Promise<true>
    /** Waits up to `wait` for the lock, runs `work`, releases the lock and returns what `work` returned. */
    block<R>(wait: DurationInput, work: () => R | Promise<R>): Promise<Awaited<R>>
    async block<R>(waitFor: DurationInput, work?: () => R | Promise<R>): Promise<Awaited<R> | true> {
        const limit = ttlOf(waitFor)
        const started = performance.now()
        // Short waits first, since most locks are held briefly, growing to the poll interval.
        let delay = 5
        while (!(await this.acquire())) {
            if (performance.now() - started >= limit) throw new LockTimeoutError(this.name, waitFor)
            await wait(Math.min(delay, Math.max(1, limit - (performance.now() - started))))
            delay = Math.min(delay * 2, pollInterval)
        }
        if (work === undefined) return true
        try {
            return await work()
        } finally {
            await this.release()
        }
    }

    /** Runs `work` if the lock is free, then releases it and returns what `work` returned; false when the lock was taken. */
    async get<R>(work: () => R | Promise<R>): Promise<Awaited<R> | false> {
        if (!(await this.acquire())) return false
        try {
            return await work()
        } finally {
            await this.release()
        }
    }
}
