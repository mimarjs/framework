// Redis against a real server: the connections `redis.connection()` gives, the `redis` cache store and session driver
// through the conformance suites, and rate limits shared by two applications. Runs when TEST_DATABASES names redis
// (`pnpm test:db`), against TEST_REDIS_URL (by default CI's Redis service).
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { after, before, describe, test } from 'node:test'
import { Cache, type CacheOptions, cache, RedisCacheStore } from 'mimarjs/cache'
import { rateLimit } from 'mimarjs/http'
import { RedisManager, redis, UnknownRedisConnectionError } from 'mimarjs/redis'
import { CacheSessionStore, SessionManager } from 'mimarjs/session'
import { createTestApp, type TestApplication } from 'mimarjs/testing'
import { testCacheStore, testSessionDriver } from 'mimarjs/testing/conformance'
import { duration } from 'mimarjs/time'
import { app as fixture } from '../fixtures/app/bootstrap.ts'

const databases = new Set((process.env.TEST_DATABASES ?? 'sqlite').split(',').map((name) => name.trim()))
const url = process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:56379'

describe('redis', { skip: !databases.has('redis') && 'TEST_DATABASES does not name redis' }, () => {
    let instance: TestApplication
    const unit = <T>(work: () => Promise<T>) => instance.app.scope(work)
    const env = { LOG_CHANNEL: 'null', REDIS_URL: url, CACHE_STORE: 'redis', CACHE_PREFIX: 'mimar-test-cache:' }
    /** Sessions on the default connection, under a prefix of the tests' own. */
    const sessions = (clock: CacheOptions['clock']) =>
        new Cache({
            name: 'redis',
            store: new RedisCacheStore(() => instance.resolve(RedisManager).connection()),
            prefix: 'mimar-test-session:',
            clock,
        })

    before(async () => {
        instance = await createTestApp(fixture, { env })
    })
    after(async () => {
        await unit(async () => {
            await cache.flush()
            await sessions(instance.clock).flush()
        })
        await instance.app.close()
    })

    testCacheStore('redis', () => new RedisCacheStore(() => instance.resolve(RedisManager).connection('cache')), { clock: 'server' })

    testSessionDriver('redis', (context) => {
        const store = sessions(context.clock)
        return new CacheSessionStore({ cache: () => store, clock: context.clock })
    })

    test('SESSION_DRIVER=redis keeps each session on REDIS_DB under the cookie name, for its lifetime', async () => {
        const shop = await createTestApp(fixture, {
            env: { LOG_CHANNEL: 'null', REDIS_URL: url, SESSION_DRIVER: 'redis', APP_NAME: 'Redis Shop' },
        })
        try {
            await shop.app.scope(async () => {
                const manager = shop.resolve(SessionManager)
                const { value } = await manager.seed({ cart: [1, 2] })
                const opened = await manager.open(value)
                assert.deepEqual(opened.get('cart'), [1, 2])
                const key = `redis-shop-session:${opened.id()}`
                const client = redis.connection()
                const entry = JSON.parse((await client.get(key)) ?? 'null') as { expiresAt: number; data: { cart: number[] } }
                assert.deepEqual(entry.data.cart, [1, 2])
                const left = Number(await client.pTTL(key))
                assert.ok(left > 7_190_000 && left <= 7_200_000, `${left} ms left`)
                shop.travel('121 minutes')
                assert.equal((await manager.open(value)).has('cart'), false, "expired by the application's clock")
                await client.del(key)
            })
        } finally {
            await shop.app.close()
        }
    })

    test('two applications on one Redis share a rate limit', async () => {
        // Two applications, as two processes would be: each has its own Redis client and limiter.
        const other = await createTestApp(fixture, { env })
        try {
            const key = `shared-${randomUUID()}`
            const limit = { perMinute: 5 }
            const apps = [instance, other]
            const attempts = await Promise.all(
                Array.from({ length: 12 }, (_, index) => apps[index % 2]!.app.scope(() => rateLimit.hit(key, limit))),
            )
            assert.equal(attempts.filter((attempt) => attempt.allowed).length, 5)
            for (const app of apps) assert.equal(await app.app.scope(() => rateLimit.remaining(key, limit)), 0)
            await other.app.scope(() => rateLimit.clear(key))
            assert.equal(await unit(() => rateLimit.remaining(key, limit)), 5)
        } finally {
            await other.app.close()
        }
    })

    test('redis.connection() is a node-redis client on REDIS_DB; the cache has its own database', async () => {
        await unit(async () => {
            const client = redis.connection()
            await client.set('mimar-test:greeting', 'hello', { expiration: { type: 'EX', value: 60 } })
            assert.equal(await client.get('mimar-test:greeting'), 'hello')
            assert.match(String(await client.sendCommand(['CLIENT', 'INFO'])), /\bdb=0\b/)
            assert.match(String(await redis.connection('cache').sendCommand(['CLIENT', 'INFO'])), /\bdb=1\b/)
            assert.equal(redis.connection(), client, 'one client per connection')
            await client.del('mimar-test:greeting')
            assert.throws(
                () => redis.connection('sessions'),
                (error: unknown) => {
                    assert.ok(error instanceof UnknownRedisConnectionError)
                    assert.match(error.message, /no Redis connection named "sessions". The connections are: default, cache/)
                    return true
                },
            )
        })
    })

    test('the redis store keeps the prefixed key and the value as JSON, with its time to live', async () => {
        await unit(async () => {
            await cache.put('rates', { usd: 1 }, '10 minutes')
            const client = redis.connection('cache')
            assert.equal(await client.get('mimar-test-cache:rates'), '{"usd":1}')
            const left = Number(await client.pTTL('mimar-test-cache:rates'))
            assert.ok(left > 590_000 && left <= 600_000, `${left} ms left`)
            assert.equal(await cache.forget('rates'), true)
        })
    })

    test('cache:clear empties the store under the prefix; cache:prune leaves expiry to Redis', async () => {
        await unit(async () => {
            await cache.put('a', 1, '1 hour')
            await redis.connection('cache').set('elsewhere:a', '1')
        })
        ;(await instance.command('cache:clear')).assertSuccessful().assertOutputContains('The redis cache store is clear.')
        ;(await instance.command('cache:prune')).assertSuccessful().assertOutputContains('removes expired entries itself')
        await unit(async () => {
            assert.equal(await cache.get('a'), null)
            assert.equal(await redis.connection('cache').get('elsewhere:a'), '1')
            await redis.connection('cache').del('elsewhere:a')
        })
    })

    test('the clients close when the application closes', async () => {
        const other = await createTestApp(fixture, { env: { LOG_CHANNEL: 'null', REDIS_URL: url } })
        const client = await other.app.scope(async () => {
            const connection = redis.connection()
            await connection.ping()
            return connection
        })
        assert.equal(client.isOpen, true)
        await other.app.close()
        assert.equal(client.isOpen, false)
    })
})

describe('redis, unreachable', () => {
    test('a command fails after the timeout, and the failure is logged once', async () => {
        const lines: string[] = []
        const manager = new RedisManager({
            config: {
                connections: {
                    default: {
                        url: null,
                        host: '127.0.0.1',
                        port: 1,
                        username: null,
                        password: null,
                        database: 0,
                        timeout: duration('300ms'),
                    },
                },
            },
            basePath: process.cwd(),
            log: (message) => lines.push(message),
        })
        try {
            const started = performance.now()
            await assert.rejects(manager.connection().get('anything'), /timeout|timed out/i)
            assert.ok(performance.now() - started < 3_000)
            await assert.rejects(manager.connection().get('again'), /timeout|timed out/i)
            // The refusal can take longer than the timeout to arrive (Windows retries a refused connection).
            const deadline = performance.now() + 10_000
            while (lines.length === 0 && performance.now() < deadline) await wait(50)
            await wait(500)
            assert.equal(lines.length, 1)
            assert.match(lines[0]!, /^The Redis connection default \(127\.0\.0\.1:1\/0\) failed: .+\. It is retrying\.$/)
        } finally {
            await manager.close()
        }
    })
})
