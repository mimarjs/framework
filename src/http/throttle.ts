// Rate limiting over HTTP: the `throttle` middleware and the `rateLimit` helper, on the application's RateLimiter (a
// token bucket per key, kept in the default cache store: see cache/rate-limiter.ts).
import { isIP } from 'node:net'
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

/**
 * Whom a limit by address counts: an IPv4 address as it is (also written as IPv6, IPv4-mapped or NAT64), an IPv6 address by its
 * /64, the block one subscriber is given, so that sending from another of its 2^64 addresses is not a new bucket.
 */
function clientOf(ip: string): string {
    if (isIP(ip) !== 6) return ip
    let canonical: string
    try {
        // The URL parser writes an IPv6 address one way: lower case, no leading zeros, `::` for the longest zero run.
        canonical = new URL(`http://[${ip.split('%', 1)[0]}]`).hostname.slice(1, -1)
    } catch {
        return ip
    }
    const [head = '', tail] = canonical.split('::')
    const left = head === '' ? [] : head.split(':')
    const right = tail === undefined || tail === '' ? [] : tail.split(':')
    const zeros = Array<string>(8 - left.length - right.length).fill('0')
    const groups = [...left, ...zeros, ...right].map((group) => Number.parseInt(group, 16))
    // An IPv4 client written as IPv6: IPv4-mapped (::ffff:a.b.c.d), or through a NAT64 gateway (64:ff9b::a.b.c.d).
    const mapped = groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff
    const nat64 = groups[0] === 0x64 && groups[1] === 0xff9b && groups.slice(2, 6).every((group) => group === 0)
    if (mapped || nat64) {
        const [high = 0, low = 0] = groups.slice(6)
        return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`
    }
    const network = groups.slice(0, 4).map((group) => group.toString(16))
    return `${network.join(':')}::/64`
}

function keyOf(request: HttpRequest<unknown>, by: ThrottleOptions['by']): string {
    if (typeof by === 'function') return `key:${by(request) ?? clientOf(request.ip)}`
    const user = currentUser() as { id?: unknown } | null
    if (by !== 'ip' && user !== null && user.id !== undefined) return `user:${String(user.id)}`
    return `ip:${clientOf(request.ip)}`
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
