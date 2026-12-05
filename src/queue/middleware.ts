// Job middleware that ships with the framework. Each one keeps its state in the queue's cache (the default cache
// store), so it holds across workers when that store is shared. A middleware that skips an attempt releases the job,
// which counts as an attempt: give such jobs enough `tries`, or a `retryUntil`.
import { type Limit, RateLimiter } from '../cache/index.ts'
import { currentApplication } from '../scope/index.ts'
import type { DurationInput } from '../support/index.ts'
import { milliseconds } from '../time/index.ts'
import type { JobMiddleware } from './job.ts'
import { QueueManager } from './manager.ts'

function manager(helper: string): QueueManager {
    return currentApplication(helper).resolve(QueueManager)
}

type KeyOf<P> = string | ((payload: P) => string | number)

function keyFor<P>(key: KeyOf<P> | undefined, payload: P): string {
    if (key === undefined) return ''
    return typeof key === 'function' ? String(key(payload)) : key
}

export interface WithoutOverlappingOptions {
    /** When the job is already running elsewhere, run this one again after this long. Default `0s`. */
    readonly releaseAfter?: DurationInput
    /** How long the lock lasts if its worker dies without freeing it. Default `1 hour`. */
    readonly expireAfter?: DurationInput
}

/**
 * Runs one job of a kind at a time (per key, when given): `middleware: [withoutOverlapping((p) => p.userId)]`. A job
 * that finds another running is released, to try again after `releaseAfter`.
 */
// biome-ignore lint/suspicious/noExplicitAny: middleware usually ignores the payload.
export function withoutOverlapping<P = any>(key?: KeyOf<P>, options: WithoutOverlappingOptions = {}): JobMiddleware<P> {
    const releaseAfter = milliseconds(options.releaseAfter ?? '0s')
    const expireAfter = milliseconds(options.expireAfter ?? '1 hour')
    return async (job, next, payload) => {
        const lock = manager('withoutOverlapping()').cache.lock(
            `mimar:queue:overlap:${job.name}:${keyFor(key, payload)}`,
            `${expireAfter}ms`,
        )
        if (!(await lock.acquire())) {
            job.release(`${releaseAfter}ms`)
            return
        }
        try {
            await next()
        } finally {
            await lock.release()
        }
    }
}

/**
 * Limits how often jobs run, on a key they share: `middleware: [rateLimited('mailchimp', { perMinute: 10 })]`. A job
 * over the limit is released until an attempt is free.
 */
// biome-ignore lint/suspicious/noExplicitAny: middleware usually ignores the payload.
export function rateLimited<P = any>(key: KeyOf<P>, limit: Limit): JobMiddleware<P> {
    RateLimiter.check(limit)
    return async (job, next, payload) => {
        const attempt = await currentApplication('rateLimited()')
            .resolve(RateLimiter)
            .hit(`job:${keyFor(key, payload)}`, limit)
        if (!attempt.allowed) {
            job.release(`${attempt.retryAfter}s`)
            return
        }
        await next()
    }
}

export interface ThrottlesExceptionsOptions<P> {
    /** Counts errors per key instead of per job. */
    readonly key?: KeyOf<P>
}

/**
 * Stops running a job for a while after it throws `maxExceptions` times within `period`, as when the service it calls
 * is down: `middleware: [throttlesExceptions(5, '10 minutes')]`, usually with `retryUntil`. Each error still counts as
 * an attempt and is retried with the job's backoff; while throttled, the job is released until the period ends. A
 * success forgets the errors.
 */
// biome-ignore lint/suspicious/noExplicitAny: middleware usually ignores the payload.
export function throttlesExceptions<P = any>(
    maxExceptions: number,
    period: DurationInput,
    options: ThrottlesExceptionsOptions<P> = {},
): JobMiddleware<P> {
    const window = milliseconds(period)
    return async (job, next, payload) => {
        const queue = manager('throttlesExceptions()')
        const cache = queue.cache
        const key = `mimar:queue:exceptions:${job.name}:${keyFor(options.key, payload)}`
        const now = queue.clock.now().epochMilliseconds
        const state = await cache.get<{ count: number; until: number }>(key)
        const current = state !== null && state.until > now ? state : null
        if (current !== null && current.count >= maxExceptions) {
            job.release(`${current.until - now}ms`)
            return
        }
        try {
            await next()
        } catch (error) {
            const until = current?.until ?? now + window
            await cache.put(key, { count: (current?.count ?? 0) + 1, until }, `${Math.max(1, until - now)}ms`)
            throw error
        }
        if (current !== null) await cache.forget(key)
    }
}
