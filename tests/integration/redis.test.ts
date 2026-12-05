// Redis against a real server: the connections `redis.connection()` gives, and the `redis` cache store through the
// conformance suite. Runs when TEST_DATABASES names redis (`pnpm test:db`), against TEST_REDIS_URL (by default CI's
// Redis service).
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { after, before, describe, test } from 'node:test'
import { cache, RedisCacheStore } from 'mimar/cache'
import { RedisManager, redis, UnknownRedisConnectionError } from 'mimar/redis'
import { createTestApp, type TestApplication } from 'mimar/testing'
import { testCacheStore } from 'mimar/testing/conformance'
import { duration } from 'mimar/time'
import { app as fixture } from '../fixtures/app/bootstrap.ts'

const databases = new Set((process.env.TEST_DATABASES ?? 'sqlite').split(',').map((name) => name.trim()))
const url = process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:56379'

describe('redis', { skip: !databases.has('redis') && 'TEST_DATABASES does not name redis' }, () => {
    let instance: TestApplication
    const unit = <T>(work: () => Promise<T>) => instance.app.scope(work)

    before(async () => {
        instance = await createTestApp(fixture, {
            env: { LOG_CHANNEL: 'null', REDIS_URL: url, CACHE_STORE: 'redis', CACHE_PREFIX: 'mimar-test-cache:' },
        })
    })
    after(async () => {
        await unit(() => cache.flush())
        await instance.app.close()
    })

    testCacheStore('redis', () => new RedisCacheStore(() => instance.resolve(RedisManager).connection('cache')), { clock: 'server' })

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
