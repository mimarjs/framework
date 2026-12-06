// Rate limits on the cache: limiters on one file store share their limits, including limiters in other processes. The
// database store is tested in tests/integration/database-cache.ts and the redis store in tests/integration/redis.test.ts.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Cache, cache, FileCacheStore, MemoryCacheStore } from 'mimarjs/cache'
import { CacheRateLimitStore, RateLimiter, rateLimit } from 'mimarjs/http'
import { createTestApp } from 'mimarjs/testing'
import { TestClock } from 'mimarjs/time'
import { app as fixture } from '../fixtures/app/bootstrap.ts'
import { assertSharedLimit } from './shared-limits.ts'

const run = promisify(execFile)
const processScript = fileURLToPath(new URL('../fixtures/processes/rate-limit.ts', import.meta.url))

describe('rate limits on the cache', () => {
    test('limiters on one file store share a limit', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'mimar-limits-'))
        try {
            const clock = new TestClock()
            clock.freeze()
            const open = () => new Cache({ name: 'file', store: new FileCacheStore(directory, clock), prefix: 'limits:', clock })
            await assertSharedLimit([open(), open(), open()], clock)
        } finally {
            await rm(directory, { recursive: true, force: true })
        }
    })

    test('two processes on one file store share a limit', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'mimar-limits-'))
        try {
            const start = String(Date.now() + 1_500)
            const key = `login-${randomUUID()}`
            const allowed = await Promise.all(
                [0, 1].map(async () => {
                    const { stdout } = await run(process.execPath, [
                        '--conditions=mimar-source',
                        processScript,
                        directory,
                        start,
                        key,
                        '15',
                        '10',
                    ])
                    return Number(stdout)
                }),
            )
            assert.equal(allowed[0]! + allowed[1]!, 10, `allowed: ${allowed.join(' and ')}`)
        } finally {
            await rm(directory, { recursive: true, force: true })
        }
    })

    test('a limiter on the memory store keeps its limits to itself', async () => {
        const clock = new TestClock()
        clock.freeze()
        const open = () => new Cache({ name: 'memory', store: new MemoryCacheStore(clock), prefix: '', clock, shared: false })
        const [first, second] = [open(), open()].map((cache) => new RateLimiter({ clock, store: new CacheRateLimitStore(() => cache) }))
        for (let attempt = 0; attempt < 3; attempt++) await first!.hit('login', { perDay: 3 })
        assert.equal(await first!.remaining('login', { perDay: 3 }), 0)
        assert.equal(await second!.remaining('login', { perDay: 3 }), 3)
    })

    test('CACHE_STORE=null turns caching off, not limits: they are then kept in memory', async () => {
        const instance = await createTestApp(fixture, { env: { LOG_CHANNEL: 'null', CACHE_STORE: 'null' } })
        try {
            await instance.app.scope(async () => {
                await cache.put('kept', 1, '1 hour')
                assert.equal(await cache.get('kept'), null)
                for (let attempt = 0; attempt < 2; attempt++) assert.equal((await rateLimit.hit('login', { perMinute: 2 })).allowed, true)
                assert.equal((await rateLimit.hit('login', { perMinute: 2 })).allowed, false)
            })
        } finally {
            await instance.app.close()
        }
    })

    test('time refills the bucket: an attempt comes back after window / limit', async () => {
        const clock = new TestClock()
        clock.freeze()
        const cache = new Cache({ name: 'memory', store: new MemoryCacheStore(clock), prefix: '', clock, shared: false })
        const limiter = new RateLimiter({ clock, store: new CacheRateLimitStore(() => cache) })
        for (let attempt = 0; attempt < 6; attempt++) assert.equal((await limiter.hit('api', { perMinute: 6 })).allowed, true)
        const refused = await limiter.hit('api', { perMinute: 6 })
        assert.deepEqual([refused.allowed, refused.retryAfter], [false, 10])
        clock.travel('10s')
        assert.equal((await limiter.hit('api', { perMinute: 6 })).allowed, true)
        assert.equal((await limiter.hit('api', { perMinute: 6 })).allowed, false)
    })
})
