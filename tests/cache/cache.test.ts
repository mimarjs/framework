// The cache over its stores: remember and flexible, the messages of what it refuses, its trace events, the memory and
// null stores' own behaviour, and the cache inside an application: configuration, startup checks, custom stores and the
// cache commands. What every store must do is in the conformance suite.
import assert from 'node:assert/strict'
import diagnostics from 'node:diagnostics_channel'
import { setTimeout as wait } from 'node:timers/promises'
import { describe, test } from 'node:test'
import { defineProvider, StartupError } from 'mimarjs'
import {
    Cache,
    CacheIntegerError,
    CacheKeyError,
    type CacheOperationEvent,
    CacheValueError,
    cache,
    LockTimeoutError,
    MemoryCacheStore,
    NullCacheStore,
    UnknownCacheStoreError,
} from 'mimarjs/cache'
import { column, Model } from 'mimarjs/model'
import { createTestApp } from 'mimarjs/testing'
import { TestClock } from 'mimarjs/time'
import { setup } from '../fixtures/app/bootstrap.ts'

const env = { LOG_CHANNEL: 'null' }

function memory(options: { limit?: number; shared?: boolean } = {}) {
    const clock = new TestClock()
    clock.freeze()
    const store = new MemoryCacheStore(clock, options.limit)
    return { clock, store, cache: new Cache({ name: 'memory', store, prefix: 'test:', clock, shared: options.shared ?? false }) }
}

class Post extends Model('posts', { id: column.id(), title: column.string() }) {}

describe('remember()', () => {
    test('callers that miss together share one computation, then read the stored value', async () => {
        const { cache } = memory()
        let calls = 0
        const compute = async () => {
            calls++
            await wait(10)
            return { total: calls }
        }
        const values = await Promise.all(Array.from({ length: 5 }, () => cache.remember('report', '1 hour', compute)))
        assert.equal(calls, 1)
        for (const value of values) assert.deepEqual(value, { total: 1 })
        assert.deepEqual(await cache.remember('report', '1 hour', compute), { total: 1 })
        assert.equal(calls, 1)
    })

    test('computes again once the value has expired', async () => {
        const { cache, clock } = memory()
        let calls = 0
        assert.equal(await cache.remember('n', '1 minute', () => ++calls), 1)
        clock.travel('59s')
        assert.equal(await cache.remember('n', '1 minute', () => ++calls), 1)
        clock.travel('1s')
        assert.equal(await cache.remember('n', '1 minute', () => ++calls), 2)
    })

    test('a computation that throws stores nothing, and the next caller computes again', async () => {
        const { cache } = memory()
        await assert.rejects(
            Promise.all([
                cache.remember('x', '1 hour', () => Promise.reject(new Error('down'))),
                cache.remember('x', '1 hour', () => 'unused'),
            ]),
            /down/,
        )
        assert.equal(await cache.get('x'), null)
        assert.equal(await cache.remember('x', '1 hour', () => 'up'), 'up')
    })

    test('a shared store takes a lock while it computes, and releases it', async () => {
        const { cache, store } = memory({ shared: true })
        const value = await cache.remember('locked', '1 hour', async () => {
            assert.notEqual(await store.lockOwner('test:mimar:compute:locked'), null)
            return 'v'
        })
        assert.equal(value, 'v')
        assert.equal(await store.lockOwner('test:mimar:compute:locked'), null)
    })
})

describe('flexible()', () => {
    test('fresh, then served stale while it is computed again, then computed before it is returned', async () => {
        const { cache, clock } = memory()
        let calls = 0
        const compute = () => ++calls
        assert.equal(await cache.flexible('n', ['1 minute', '5 minutes'], compute), 1)
        clock.travel('59s')
        assert.equal(await cache.flexible('n', ['1 minute', '5 minutes'], compute), 1)
        assert.equal(calls, 1, 'fresh: not computed')
        clock.travel('2 minutes')
        assert.equal(await cache.flexible('n', ['1 minute', '5 minutes'], compute), 1, 'stale: the old value at once')
        await wait(10)
        assert.equal(calls, 2, 'computed again in the background')
        assert.equal(await cache.flexible('n', ['1 minute', '5 minutes'], compute), 2)
        clock.travel('6 minutes')
        assert.equal(await cache.flexible('n', ['1 minute', '5 minutes'], compute), 3, 'expired: computed before it is returned')
    })

    test('stale callers start one refresh between them', async () => {
        const { cache, clock } = memory({ shared: true })
        let calls = 0
        const compute = async () => {
            calls++
            await wait(20)
            return calls
        }
        await cache.flexible('n', ['1 minute', '1 hour'], compute)
        clock.travel('2 minutes')
        const values = await Promise.all(Array.from({ length: 5 }, () => cache.flexible('n', ['1 minute', '1 hour'], compute)))
        assert.deepEqual(values, [1, 1, 1, 1, 1])
        await wait(60)
        assert.equal(calls, 2)
    })

    test('inside a unit of work the refresh runs after it', async () => {
        const instance = await createTestApp(setup.create(), { env })
        try {
            let calls = 0
            const compute = () => ++calls
            await instance.app.scope(() => cache.flexible('n', ['1 minute', '1 hour'], compute))
            instance.travel('2 minutes')
            await instance.app.scope(async () => {
                assert.equal(await cache.flexible('n', ['1 minute', '1 hour'], compute), 1)
                await wait(10)
                assert.equal(calls, 1, 'not during the unit of work')
            })
            assert.equal(calls, 2, 'after it')
            assert.equal(await instance.app.scope(() => cache.get('n')), 2)
        } finally {
            await instance.app.close()
        }
    })

    test('a refresh that fails outside a unit of work is reported, and the stale value stays', async () => {
        const reported: unknown[] = []
        const clock = new TestClock()
        clock.freeze()
        const flexible = new Cache({
            name: 'memory',
            store: new MemoryCacheStore(clock),
            prefix: '',
            clock,
            report: (error) => reported.push(error),
        })
        await flexible.flexible('n', ['1 minute', '1 hour'], () => 'old')
        clock.travel('2 minutes')
        assert.equal(
            await flexible.flexible('n', ['1 minute', '1 hour'], () => {
                throw new Error('refresh failed')
            }),
            'old',
        )
        await wait(10)
        assert.match(String(reported[0]), /refresh failed/)
        assert.equal(await flexible.get('n'), 'old')
    })
})

describe('what the cache refuses', () => {
    test('a value that is not plain data, with where it is and what to do', async () => {
        const { cache } = memory()
        const post = Object.assign(Object.create(Post.prototype) as Post, { id: 1, title: 'Hello' })
        await assert.rejects(
            () => cache.put('feed', { posts: [post] }, '1 hour'),
            (error: unknown) => {
                assert.ok(error instanceof CacheValueError)
                assert.equal(error.code, 'E_CACHE_VALUE')
                assert.equal(
                    error.message,
                    'The value for the cache key "feed" is not plain data: `posts[0]` is a Post model. Cache its id, or the fields you need, and load the model when you read them back.',
                )
                return true
            },
        )
        await assert.rejects(
            () => cache.remember('when', '1 hour', () => new Date(0)),
            (error: unknown) => {
                assert.ok(error instanceof CacheValueError)
                assert.equal(
                    error.message,
                    'The value for the cache key "when" is not plain data: it is a Date. Cache plain data: null, booleans, numbers, strings, arrays, plain objects and Temporal values.',
                )
                return true
            },
        )
        assert.equal(await cache.get('when'), null)
    })

    test('a key or lock name that is not a non-empty string', async () => {
        const { cache } = memory()
        await assert.rejects(
            cache.get(''),
            (error: unknown) =>
                error instanceof CacheKeyError && error.message === 'A cache key is a non-empty string, not an empty string.',
        )
        await assert.rejects(cache.put(42 as unknown as string, 1, '1s'), /A cache key is a non-empty string, not number\./)
        assert.throws(() => cache.lock('', '1s'), /A cache lock name is a non-empty string/)
        assert.throws(() => cache.restoreLock('job', ''), /A cache lock owner is a non-empty string/)
    })

    test('increment() on a value that is not a whole number, or by one', async () => {
        const { cache } = memory()
        await cache.put('name', 'Ada', '1 hour')
        await assert.rejects(cache.increment('name'), {
            name: 'CacheIntegerError',
            message: 'The cache key "name" holds a value that is not a whole number, so it cannot be incremented or decremented.',
        })
        await assert.rejects(
            cache.decrement('count', 1.5),
            (error: unknown) => error instanceof CacheIntegerError && /not -1\.5|not 1\.5/.test(error.message),
        )
    })

    test('a lock that stays taken, and a lock without a duration', async () => {
        const { cache } = memory()
        assert.equal(await cache.lock('job', '1 hour').acquire(), true)
        await assert.rejects(cache.lock('job', '1 hour').block('60ms'), (error: unknown) => {
            assert.ok(error instanceof LockTimeoutError)
            assert.equal(error.message, 'The lock "job" was not free within 60ms.')
            return true
        })
        const restored = cache.restoreLock('job', 'owner')
        await assert.rejects(restored.acquire(), {
            code: 'E_LOCK_TTL',
            message: "lock.acquire() on a restored lock needs a duration: lock.acquire('30s').",
        })
        await assert.rejects(cache.lock('other', '0s').acquire(), {
            code: 'E_LOCK_TTL',
            message: 'A lock\'s duration must be more than zero: "other" was given 0 ms.',
        })
    })
})

describe('trace events', () => {
    test('every operation is traced on mimar:cache.operation, reads with whether they hit', async () => {
        const { cache } = memory()
        const events: CacheOperationEvent[] = []
        const channel = diagnostics.tracingChannel<CacheOperationEvent>('mimar:cache.operation')
        const handlers = { asyncEnd: (event: CacheOperationEvent) => void events.push({ ...event }) }
        channel.subscribe(handlers as never)
        try {
            await cache.get('a')
            await cache.put('a', 1, '1 hour')
            await cache.get('a')
            const lock = cache.lock('job', '1 minute')
            await lock.acquire()
            await lock.release()
            await cache.flush()
        } finally {
            channel.unsubscribe(handlers as never)
        }
        assert.deepEqual(
            events.map((event) => [event.store, event.operation, event.key, event.hit]),
            [
                ['memory', 'get', 'a', false],
                ['memory', 'put', 'a', undefined],
                ['memory', 'get', 'a', true],
                ['memory', 'lock.acquire', 'job', undefined],
                ['memory', 'lock.release', 'job', undefined],
                ['memory', 'flush', null, undefined],
            ],
        )
    })
})

describe('the memory and null stores', () => {
    test('the memory store keeps at most its limit of entries, dropping the least recently used', async () => {
        const { cache } = memory({ limit: 2 })
        await cache.put('a', 1, '1 hour')
        await cache.put('b', 2, '1 hour')
        await cache.get('a')
        await cache.put('c', 3, '1 hour')
        assert.deepEqual(await cache.many(['a', 'b', 'c']), { a: 1, b: null, c: 3 })
    })

    test('the memory store prunes expired entries and locks', async () => {
        const { cache, clock, store } = memory()
        await cache.put('short', 1, '1 minute')
        await cache.forever('long', 2)
        await cache.lock('job', '1 minute').acquire()
        clock.travel('2 minutes')
        assert.equal(await store.prune(), 2)
        assert.equal(await cache.get('long'), 2)
    })

    test('the null store keeps nothing and grants every lock', async () => {
        const clock = new TestClock()
        const none = new Cache({ name: 'null', store: new NullCacheStore(), prefix: '', clock, shared: false })
        await none.put('a', 1, '1 hour')
        assert.equal(await none.get('a'), null)
        assert.equal(await none.add('a', 1, '1 hour'), false)
        assert.equal(await none.increment('n', 5), 5)
        let calls = 0
        assert.equal(await none.remember('r', '1 hour', () => ++calls), 1)
        assert.equal(await none.remember('r', '1 hour', () => ++calls), 2)
        assert.equal(await none.lock('job', '1 minute').acquire(), true)
        assert.equal(await none.lock('job', '1 minute').acquire(), true)
    })
})

describe('the cache in an application', () => {
    test('cache uses the default store, memory unless CACHE_STORE says otherwise, under CACHE_PREFIX', async () => {
        const instance = await createTestApp(setup.create(), { env: { ...env, APP_NAME: 'Acme Shop' } })
        try {
            assert.equal(instance.config.cache.store, 'memory')
            assert.equal(instance.config.cache.prefix, 'acme-shop-cache-')
            await instance.app.scope(async () => {
                await cache.put('a', { n: 1 }, '1 hour')
                assert.deepEqual(await cache.get('a'), { n: 1 })
                assert.equal(cache.store('memory'), cache.store('memory'))
                assert.equal(await cache.store('null').get('a'), null)
                assert.throws(
                    () => cache.store('nope'),
                    (error: unknown) => {
                        assert.ok(error instanceof UnknownCacheStoreError)
                        assert.equal(
                            error.message,
                            'There is no cache store named "nope". The stores are: database, file, memory, null, redis. Register another with app.cache().extend().',
                        )
                        return true
                    },
                )
            })
            instance.travel('2 hours')
            assert.equal(await instance.app.scope(() => cache.get('a')), null, 'the memory store reads the application clock')
        } finally {
            await instance.app.close()
        }
    })

    test('cache needs a unit of work', async () => {
        await assert.rejects(cache.get('a'), /cache\.get\(\) was called outside an application scope/)
    })

    test('a store registered with app.cache().extend() can be the default', async () => {
        const made: string[] = []
        const application = setup
            .withProviders([
                defineProvider({
                    name: 'custom-cache',
                    register(app) {
                        app.cache().extend('custom', (context) => {
                            made.push(context.config.store)
                            return new MemoryCacheStore(context.clock)
                        })
                    },
                }),
            ])
            .create()
        const instance = await createTestApp(application, { env: { ...env, CACHE_STORE: 'custom' } })
        try {
            await instance.app.scope(async () => {
                await cache.put('a', 1, '1 hour')
                assert.equal(await cache.store('custom').get('a'), 1)
                assert.equal(cache.store('custom').name, 'custom')
            })
            assert.deepEqual(made, ['custom'])
        } finally {
            await instance.app.close()
        }
    })

    test('a cache setting that cannot work stops the application with the fix', async () => {
        await assert.rejects(createTestApp(setup.create(), { env: { ...env, CACHE_STORE: 'memcached' } }), (error: unknown) => {
            assert.ok(error instanceof StartupError)
            assert.deepEqual(
                error.problems.map((problem) => problem.code),
                ['E_UNKNOWN_DRIVER'],
            )
            assert.match(
                error.message,
                /CACHE_STORE is "memcached", which is not a cache store\. Use database, file, memory, null, redis, or register one with app\.cache\(\)\.extend\(\)\./,
            )
            return true
        })
        await assert.rejects(
            createTestApp(setup.create(), { env: { ...env, CACHE_STORE: 'database', CACHE_CONNECTION: 'reporting' } }),
            /CACHE_CONNECTION is "reporting", which is not a database connection\. Use one of: default\./,
        )
        await assert.rejects(createTestApp(setup.create(), { env: { ...env, CACHE_MEMORY_LIMIT: 'lots' } }), /CACHE_MEMORY_LIMIT/)
    })

    test('cache:clear, cache:forget and cache:prune act on the default store or a named one', async () => {
        const instance = await createTestApp(setup.create(), { env })
        try {
            await instance.app.scope(async () => {
                await cache.put('a', 1, '1 hour')
                await cache.put('b', 2, '1 minute')
            })
            ;(await instance.command('cache:forget', ['a']))
                .assertSuccessful()
                .assertOutputContains('Removed "a" from the memory cache store.')
            ;(await instance.command('cache:forget', ['a'])).assertSuccessful().assertOutputContains('The memory cache store holds no "a".')
            instance.travel('2 minutes')
            ;(await instance.command('cache:prune'))
                .assertSuccessful()
                .assertOutputContains('Removed 1 expired entry from the memory cache store.')
            ;(await instance.command('cache:prune', ['null']))
                .assertSuccessful()
                .assertOutputContains('The null cache store removes expired entries itself.')
            await instance.app.scope(() => cache.put('c', 3, '1 hour'))
            ;(await instance.command('cache:clear')).assertSuccessful().assertOutputContains('The memory cache store is clear.')
            assert.equal(await instance.app.scope(() => cache.get('c')), null)
            ;(await instance.command('cache:clear', ['nope']))
                .assertFailed()
                .assertErrorOutputContains('There is no cache store named "nope"')
        } finally {
            await instance.app.close()
        }
    })
})
