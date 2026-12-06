// Redis without a server: the connections the REDIS_ variables make, the checks on them, and the messages. Commands
// against a server are in tests/integration/redis.test.ts.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { StartupError } from 'mimarjs'
import { MissingRedisPackageError, RedisManager, redis, UnknownRedisConnectionError } from 'mimarjs/redis'
import { createTestApp } from 'mimarjs/testing'
import { setup } from '../fixtures/app/bootstrap.ts'

const env = { LOG_CHANNEL: 'null' }

describe('redis configuration', () => {
    test('two connections: default on REDIS_DB and cache on REDIS_CACHE_DB, from one address', async () => {
        const instance = await createTestApp(setup.create(), { env })
        try {
            const { default: main, cache } = instance.config.redis.connections
            assert.deepEqual(
                { ...main, timeout: main!.timeout.toString() },
                {
                    url: null,
                    host: '127.0.0.1',
                    port: 6379,
                    username: null,
                    password: null,
                    database: 0,
                    timeout: 'PT5S',
                },
            )
            assert.equal(cache!.database, 1)
            assert.equal(instance.config.cache.redisConnection, 'cache')
        } finally {
            await instance.app.close()
        }
    })

    test('REDIS_URL gives the address; its path is the default database unless REDIS_DB is set', async () => {
        const instance = await createTestApp(setup.create(), {
            env: { ...env, REDIS_URL: 'rediss://user:secret@cache.internal:6380/3', REDIS_CACHE_DB: '4' },
        })
        try {
            const { default: main, cache } = instance.config.redis.connections
            assert.equal(main!.url, 'rediss://user:secret@cache.internal:6380/3')
            assert.equal(main!.database, 3)
            assert.equal(cache!.database, 4)
        } finally {
            await instance.app.close()
        }
        const explicit = await createTestApp(setup.create(), {
            env: { ...env, REDIS_URL: 'redis://localhost/3', REDIS_DB: '5', REDIS_TIMEOUT: '250ms' },
        })
        try {
            assert.equal(explicit.config.redis.connections.default!.database, 5)
            assert.equal(explicit.config.redis.connections.default!.timeout.total('millisecond'), 250)
        } finally {
            await explicit.app.close()
        }
    })

    test('a bad REDIS_ variable stops the application', async () => {
        await assert.rejects(createTestApp(setup.create(), { env: { ...env, REDIS_PORT: '70000' } }), (error: unknown) => {
            assert.ok(error instanceof StartupError)
            assert.match(error.message, /REDIS_PORT is 70000, which is not a port\. Use a whole number from 1 to 65535\./)
            return true
        })
        await assert.rejects(
            createTestApp(setup.create(), { env: { ...env, REDIS_CACHE_DB: '-1' } }),
            /REDIS_CACHE_DB is -1, which is not a Redis database\. Use a whole number from 0\./,
        )
    })
})

describe('redis connections', () => {
    test('an unknown connection names the configured ones, before anything connects', async () => {
        const instance = await createTestApp(setup.create(), { env })
        try {
            await instance.app.scope(async () => {
                assert.throws(
                    () => redis.connection('queue'),
                    (error: unknown) =>
                        error instanceof UnknownRedisConnectionError &&
                        error.code === 'E_UNKNOWN_REDIS_CONNECTION' &&
                        error.message ===
                            'There is no Redis connection named "queue". The connections are: default, cache. Add one in config/redis.ts.',
                )
            })
            assert.equal(instance.resolve(RedisManager).installed(), true)
        } finally {
            await instance.app.close()
        }
    })

    test('redis.connection() needs a unit of work', () => {
        assert.throws(() => redis.connection(), /redis\.connection\(\) was called outside an application scope/)
    })

    test('the message when the redis package is not installed says how to install it', () => {
        const error = new MissingRedisPackageError('The redis cache store')
        assert.equal(error.code, 'E_MISSING_DRIVER_PACKAGE')
        assert.equal(
            error.message,
            'The redis cache store needs the "redis" package, which is not installed. Install it: npm install redis',
        )
    })
})
