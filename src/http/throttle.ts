// Rate limiting over HTTP: the `throttle` middleware and the `rateLimit` helper, on the application's RateLimiter (a
// token bucket per key, kept in the default cache store: see cache/rate-limiter.ts).
import { type Attempt, type Limit, RateLimiter } from '../cache/index.ts'
import { HttpError } from '../errors/index.ts'
import { currentApplication, currentUser } from '../scope/index.ts'
import { defineMiddleware } from './middleware.ts'
import type { HttpRequest } from './request.ts'
import type { Middleware } from './types.ts'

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
    RateLimiter.check(options)
    return async (request, next) => {
        const name = options.name ?? `${request.route?.methods.join('|') ?? request.method} ${request.route?.path ?? request.path}`
        const attempt = await limiter('throttle()').hit(`throttle:${name}:${keyOf(request, options.by)}`, options)
        if (!attempt.allowed) throw new ThrottleError(attempt)
        const response = await next(request)
        return response.withHeaders({ 'x-ratelimit-limit': String(attempt.limit), 'x-ratelimit-remaining': String(attempt.remaining) })
    }
}, 'throttle')
