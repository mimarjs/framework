// A rate limit on a shared cache store: limiters that have nothing in common but the store's data, as the limiters of
// several processes do, count every attempt once between them.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { Cache } from 'mimarjs/cache'
import { CacheRateLimitStore, RateLimiter } from 'mimarjs/http'
import type { TestClock } from 'mimarjs/time'

/** Takes attempts on one key from a limiter on each of `caches` at once, and checks that they share its limit. */
export async function assertSharedLimit(caches: readonly Cache[], clock: TestClock): Promise<void> {
    const limiters = caches.map((cache) => new RateLimiter({ clock, store: new CacheRateLimitStore(() => cache) }))
    const key = `shared-${randomUUID()}`
    const limit = { perDay: 7 }
    const attempts = await Promise.all(Array.from({ length: 20 }, (_, index) => limiters[index % limiters.length]!.hit(key, limit)))
    assert.equal(attempts.filter((attempt) => attempt.allowed).length, 7)
    for (const limiter of limiters) assert.equal(await limiter.remaining(key, limit), 0)
    await limiters[0]!.clear(key)
    for (const limiter of limiters) assert.equal(await limiter.remaining(key, limit), 7, 'clear() frees the key everywhere')
}
