// Rate limiting: a token bucket per key. An application keeps its buckets in its default cache store, so limits hold
// across processes when that store is shared (`file`, `database`, `redis`); a RateLimiter made without a store keeps
// them in memory.
import type { Cache } from '../cache/index.ts'
import { MimarError, HttpError } from '../errors/index.ts'
import { currentApplication, currentUser } from '../scope/index.ts'
import type { Clock, DurationInput } from '../support/index.ts'
import { milliseconds } from '../time/index.ts'
import { defineMiddleware } from './middleware.ts'
import type { HttpRequest } from './request.ts'
import type { Middleware } from './types.ts'

/** How many attempts, over how long: `{ perMinute: 60 }`, `{ per: [100, '1 day'] }`. */
export type Limit = { perMinute: number } | { perHour: number } | { perDay: number } | { per: readonly [number | string, DurationInput] }

interface Bucket {
    /** Attempts allowed per window, and the bucket's size. */
    readonly capacity: number
    readonly window: number
}

function bucketOf(limit: Limit): Bucket {
    const [count, window] =
        'perMinute' in limit
            ? [limit.perMinute, 60_000]
            : 'perHour' in limit
              ? [limit.perHour, 3_600_000]
              : 'perDay' in limit
                ? [limit.perDay, 86_400_000]
                : [Number(limit.per[0]), milliseconds(limit.per[1])]
    if (!Number.isInteger(count) || count < 1 || !(window > 0)) {
        throw new MimarError(
            'E_INVALID_LIMIT',
            `A rate limit is a whole number of attempts (at least 1) over a duration, not ${JSON.stringify(limit)}.`,
        )
    }
    return { capacity: count, window }
}

/** The state of one bucket: tokens left, as of `at` (epoch milliseconds). */
export interface BucketState {
    readonly tokens: number
    readonly at: number
}

/**
 * Where buckets are kept. `update` must be atomic per key: it reads the state (null when there is none), applies
 * `change`, and stores the result for `ttl` milliseconds. The cache's stores implement it.
 */
export interface RateLimitStore {
    update<R>(key: string, change: (state: BucketState | null) => { state: BucketState; result: R }, ttl: number): Promise<R>
    forget(key: string): Promise<void>
}

/**
 * Buckets in a cache store. An update holds the bucket's cache lock while it reads and writes, so attempts from other
 * processes are counted one after the other; attempts from this process queue per bucket before they take the lock.
 */
export class CacheRateLimitStore implements RateLimitStore {
    readonly #cache: () => Cache
    readonly #queues = new Map<string, Promise<unknown>>()

    /** `cache` is called on each update, so the store is chosen on first use. */
    constructor(cache: () => Cache) {
        this.#cache = cache
    }

    update<R>(key: string, change: (state: BucketState | null) => { state: BucketState; result: R }, ttl: number): Promise<R> {
        const previous = this.#queues.get(key) ?? Promise.resolve()
        const run = previous.then(
            () => this.#locked(key, change, ttl),
            () => this.#locked(key, change, ttl),
        )
        this.#queues.set(key, run)
        void run.then(
            () => this.#release(key, run),
            () => this.#release(key, run),
        )
        return run
    }

    async forget(key: string): Promise<void> {
        await this.#cache().forget(key)
    }

    #release(key: string, run: Promise<unknown>): void {
        if (this.#queues.get(key) === run) this.#queues.delete(key)
    }

    #locked<R>(key: string, change: (state: BucketState | null) => { state: BucketState; result: R }, ttl: number): Promise<R> {
        const cache = this.#cache()
        return cache.lock(key, '5s').block('5s', async () => {
            const { state, result } = change(await cache.get<BucketState>(key))
            await cache.put(key, state, `${Math.max(1, Math.ceil(ttl))}ms`)
            return result
        })
    }
}

/** Buckets in this process's memory: limits are per process. */
export class MemoryRateLimitStore implements RateLimitStore {
    readonly #buckets = new Map<string, { state: BucketState; expires: number }>()
    readonly #clock: Clock

    constructor(clock: Clock) {
        this.#clock = clock
    }

    async update<R>(key: string, change: (state: BucketState | null) => { state: BucketState; result: R }, ttl: number): Promise<R> {
        const now = this.#clock.now().epochMilliseconds
        const current = this.#buckets.get(key)
        const { state, result } = change(current !== undefined && current.expires > now ? current.state : null)
        this.#buckets.set(key, { state, expires: now + ttl })
        if (this.#buckets.size > 10_000) {
            for (const [name, bucket] of this.#buckets) if (bucket.expires <= now) this.#buckets.delete(name)
        }
        return result
    }

    async forget(key: string): Promise<void> {
        this.#buckets.delete(key)
    }
}

/** The outcome of an attempt. */
export interface Attempt {
    readonly allowed: boolean
    readonly limit: number
    /** Attempts left now. */
    readonly remaining: number
    /** Seconds until the next attempt is allowed (0 when allowed). */
    readonly retryAfter: number
}

/** Too many attempts. 429, with Retry-After. */
export class ThrottleError extends HttpError {
    readonly retryAfter: number

    constructor(attempt: Pick<Attempt, 'limit' | 'retryAfter'>) {
        super(
            429,
            'Too Many Attempts.',
            { 'retry-after': String(attempt.retryAfter), 'x-ratelimit-limit': String(attempt.limit), 'x-ratelimit-remaining': '0' },
            'E_THROTTLED',
        )
        this.retryAfter = attempt.retryAfter
    }
}

export class RateLimiter {
    readonly #store: RateLimitStore
    readonly #clock: Clock

    constructor(options: { clock: Clock; store?: RateLimitStore }) {
        this.#clock = options.clock
        this.#store = options.store ?? new MemoryRateLimitStore(options.clock)
    }

    /** Takes one attempt from the key's bucket. */
    hit(key: string, limit: Limit): Promise<Attempt> {
        return this.#use(key, limit, 1)
    }

    /** The attempts left, without taking one. */
    async remaining(key: string, limit: Limit): Promise<number> {
        return (await this.#use(key, limit, 0)).remaining
    }

    clear(key: string): Promise<void> {
        return this.#store.forget(`ratelimit:${key}`)
    }

    #use(key: string, limit: Limit, cost: number): Promise<Attempt> {
        const { capacity, window } = bucketOf(limit)
        const rate = capacity / window
        return this.#store.update<Attempt>(
            `ratelimit:${key}`,
            (state) => {
                // Read once the bucket is this caller's: an update may wait for others first.
                const now = this.#clock.now().epochMilliseconds
                const tokens = state === null ? capacity : Math.min(capacity, state.tokens + Math.max(0, now - state.at) * rate)
                if (tokens >= cost) {
                    const left = tokens - cost
                    return {
                        state: { tokens: left, at: now },
                        result: { allowed: true, limit: capacity, remaining: Math.floor(left), retryAfter: 0 },
                    }
                }
                // In whole milliseconds first, so float error never adds a second.
                const wait = Math.round(((cost - tokens) * window) / capacity)
                const retryAfter = Math.max(1, Math.ceil(wait / 1000))
                return { state: { tokens, at: now }, result: { allowed: false, limit: capacity, remaining: 0, retryAfter } }
            },
            window,
        )
    }
}

function limiter(helper: string): RateLimiter {
    return currentApplication(helper).resolve(RateLimiter)
}

/** Rate limits by key, for limits that are not per route: `await rateLimit.attempt(`login:${email}`, { perMinute: 5 })`. */
export const rateLimit = Object.freeze({
    /** Takes an attempt; throws ThrottleError (429) when none is left. */
    async attempt(key: string, limit: Limit): Promise<Attempt> {
        const attempt = await limiter('rateLimit.attempt()').hit(key, limit)
        if (!attempt.allowed) throw new ThrottleError(attempt)
        return attempt
    },
    /** Takes an attempt and says whether it was allowed, without throwing. */
    hit: (key: string, limit: Limit): Promise<Attempt> => limiter('rateLimit.hit()').hit(key, limit),
    remaining: (key: string, limit: Limit): Promise<number> => limiter('rateLimit.remaining()').remaining(key, limit),
    clear: (key: string): Promise<void> => limiter('rateLimit.clear()').clear(key),
})

export type ThrottleOptions = Limit & {
    /** Whose attempts are counted: by IP, by signed-in user, or a key of your own. Default: the user when signed in, else the IP. */
    by?: 'ip' | 'user' | ((request: HttpRequest<unknown>) => string | null)
    /** Names the limit, so several routes can share it. Default: the route. */
    name?: string
}

function keyOf(request: HttpRequest<unknown>, by: ThrottleOptions['by']): string {
    if (typeof by === 'function') return `key:${by(request) ?? request.ip}`
    const user = currentUser() as { id?: unknown } | null
    if (by !== 'ip' && user !== null && user.id !== undefined) return `user:${String(user.id)}`
    return `ip:${request.ip}`
}

/** Limits how often a route is called. Responses carry X-RateLimit-Limit and X-RateLimit-Remaining; a 429 carries Retry-After. */
export const throttle = defineMiddleware((options: ThrottleOptions): Middleware => {
    bucketOf(options)
    return async (request, next) => {
        const name = options.name ?? `${request.route?.methods.join('|') ?? request.method} ${request.route?.path ?? request.path}`
        const attempt = await limiter('throttle()').hit(`throttle:${name}:${keyOf(request, options.by)}`, options)
        if (!attempt.allowed) throw new ThrottleError(attempt)
        const response = await next(request)
        return response.withHeaders({ 'x-ratelimit-limit': String(attempt.limit), 'x-ratelimit-remaining': String(attempt.remaining) })
    }
}, 'throttle')
