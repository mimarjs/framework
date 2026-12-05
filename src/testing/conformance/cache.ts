// The cache store conformance suite: every store, built-in or custom, passes the same tests.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { after, before, describe, test as nodeTest } from 'node:test'
import { Cache, CacheIntegerError, type CacheStore, type CacheStoreFactory, LockTimeoutError } from '../../cache/index.ts'
import type { CacheConfig } from '../../config/index.ts'
import { TestClock } from '../../time/index.ts'

export interface CacheConformanceOptions {
    /**
     * Whose clock decides when entries and locks expire. 'application' (the default): the clock in the store's context,
     * which the suite moves. 'server': the store's own, as Redis does; the suite then waits for real, with short durations.
     */
    clock?: 'application' | 'server'
    /**
     * Whether two stores the factory makes share their entries and locks, as the stores of two processes on one
     * database or Redis do. True by default; false for a store kept in memory.
     */
    shared?: boolean
    /**
     * Runs each test inside a unit of work of an application, for a store that needs one (the database store:
     * `{ scope: (work) => app.scope(work) }`).
     */
    scope?: (work: () => Promise<void>) => Promise<void>
    /** Changes the configuration the store's context holds: the table of the database store. */
    config?: Partial<CacheConfig>
}

/** Runs the cache store conformance suite: `testCacheStore('dynamo', (context) => new DynamoCacheStore(…))`. */
export function testCacheStore(name: string, factory: CacheStoreFactory, options: CacheConformanceOptions = {}): void {
    const server = options.clock === 'server'
    const shared = options.shared ?? true
    const around = options.scope ?? ((work: () => Promise<void>) => work())
    type Body = () => Promise<void>
    /** node:test's `test`, with each body run through `options.scope`. */
    const test = (title: string, ...args: [body: Body] | [settings: { skip: string | false }, body: Body]) => {
        const [settings, body] = args.length === 1 ? [{}, args[0]] : args
        return nodeTest(title, settings, () => around(body))
    }
    const unshared = shared ? false : 'the store is not shared between processes'

    describe(`cache store: ${name}`, () => {
        let basePath = ''
        before(async () => {
            basePath = await mkdtemp(join(tmpdir(), 'mimar-cache-'))
        })
        after(async () => {
            await rm(basePath, { recursive: true, force: true })
        })

        const config = (): CacheConfig => ({
            store: name,
            prefix: '',
            memoryLimit: 10_000,
            files: 'cache',
            connection: null,
            table: 'cache',
            redisConnection: 'cache',
            ...options.config,
        })

        /**
         * A cache on a new store, under a prefix of its own so tests on a shared store never see each other's keys. A
         * second call with the same `setup` stands for another process: a store of its own on the same data.
         */
        const build = () => {
            const clock = new TestClock()
            clock.freeze()
            const prefix = `conformance-${randomBytes(6).toString('hex')}:`
            const stores: CacheStore[] = []
            const open = (store: CacheStore = factory({ config: config(), basePath, clock })) => {
                stores.push(store)
                return new Cache({ name, store, prefix, clock, shared })
            }
            /** Lets `ms` milliseconds pass: on the test clock, or for real when the store keeps its own time. */
            const elapse = async (ms: number) => {
                if (server) await wait(ms)
                else clock.travel(`${ms}ms`)
            }
            /** Closes the stores opened so far; `open()` makes new ones on the same data. */
            const close = async () => {
                await Promise.all(stores.splice(0).map((store) => store.close?.()))
            }
            return { clock, prefix, open, elapse, close }
        }
        /** A lifetime long enough to outlast a test step, short enough to wait out when the server keeps the time. */
        const ttl = server ? 400 : 60_000

        test('put() and get() round-trip plain data; a missing key is null', async () => {
            const { open, close } = build()
            const cache = open()
            const value = {
                text: 'héllo 👋',
                number: 1.5,
                flag: true,
                none: null,
                list: [1, 'two', [3]],
                at: Temporal.Instant.from('2026-01-02T03:04:05Z'),
                day: Temporal.PlainDate.from('2026-12-06'),
            }
            await cache.put('value', value, '1 hour')
            assert.deepEqual(await cache.get('value'), value)
            await cache.put('zero', 0, '1 hour')
            assert.equal(await cache.get('zero'), 0)
            await cache.put('empty', '', '1 hour')
            assert.equal(await cache.get('empty'), '')
            assert.equal(await cache.get('missing'), null)
            assert.equal(await cache.has('value'), true)
            assert.equal(await cache.has('missing'), false)
            await cache.put('value', 'replaced', '1 hour')
            assert.equal(await cache.get('value'), 'replaced')
            await close()
        })

        test('keys are exact: case, spaces, colons, emoji and long keys are kept apart', async () => {
            const { open, close } = build()
            const cache = open()
            const long = 'k'.repeat(400)
            const keys = ['User', 'user', 'USER', 'a b', 'a:b', 'a%b', 'a_b', 'ключ', '🔑', long, `${long}x`]
            for (const [index, key] of keys.entries()) await cache.put(key, index, '1 hour')
            for (const [index, key] of keys.entries()) assert.equal(await cache.get(key), index, key)
            await close()
        })

        test('an entry expires after its time to live', async () => {
            const { open, elapse, close } = build()
            const cache = open()
            await cache.put('short', 'value', `${ttl}ms`)
            if (!server) {
                await elapse(ttl - 1)
                assert.equal(await cache.get('short'), 'value')
                await elapse(1)
            } else {
                assert.equal(await cache.get('short'), 'value')
                await elapse(ttl + 200)
            }
            assert.equal(await cache.get('short'), null)
            assert.equal(await cache.has('short'), false)
            await close()
        })

        test('forever() keeps an entry until it is forgotten; a time to live of zero or less forgets the key', async () => {
            const { open, elapse, close } = build()
            const cache = open()
            await cache.forever('kept', 'value')
            await elapse(server ? ttl + 200 : 400 * 86_400_000)
            assert.equal(await cache.get('kept'), 'value')
            await cache.put('kept', 'other', '0s')
            assert.equal(await cache.get('kept'), null)
            await cache.put('negative', 'value', '1 hour')
            await cache.put('negative', 'value', Temporal.Duration.from({ seconds: -1 }))
            assert.equal(await cache.get('negative'), null)
            await close()
        })

        test('many() reads several keys at once, null for each miss', async () => {
            const { open, close } = build()
            const cache = open()
            await cache.putMany({ a: 1, b: { two: 2 } }, '1 hour')
            assert.deepEqual(await cache.many(['a', 'b', 'c', 'a']), { a: 1, b: { two: 2 }, c: null })
            assert.deepEqual(await cache.many([]), {})
            await close()
        })

        test('forget() and pull() remove a key and say whether it held a value', async () => {
            const { open, elapse, close } = build()
            const cache = open()
            await cache.put('a', 1, '1 hour')
            assert.equal(await cache.forget('a'), true)
            assert.equal(await cache.forget('a'), false)
            assert.equal(await cache.get('a'), null)
            await cache.put('b', 'once', '1 hour')
            assert.equal(await cache.pull('b'), 'once')
            assert.equal(await cache.pull('b'), null)
            await cache.put('expired', 1, `${ttl}ms`)
            await elapse(server ? ttl + 200 : ttl)
            assert.equal(await cache.forget('expired'), false)
            await close()
        })

        test('add() stores only when the key holds nothing, and again once it has expired', async () => {
            const { open, elapse, close } = build()
            const cache = open()
            assert.equal(await cache.add('a', 'first', `${ttl}ms`), true)
            assert.equal(await cache.add('a', 'second', `${ttl}ms`), false)
            assert.equal(await cache.get('a'), 'first')
            await elapse(server ? ttl + 200 : ttl)
            assert.equal(await cache.add('a', 'third', '1 hour'), true)
            assert.equal(await cache.get('a'), 'third')
            assert.equal(await cache.add('b', 'never', '0s'), false)
            assert.equal(await cache.get('b'), null)
            await close()
        })

        test('add() lets one of many concurrent callers win', async () => {
            const { open, close } = build()
            const caches = shared ? [open(), open(), open()] : [open()]
            const results = await Promise.all(
                Array.from({ length: 12 }, (_, index) => caches[index % caches.length]!.add('race', index, '1 hour')),
            )
            assert.equal(results.filter(Boolean).length, 1)
            assert.equal(await caches[0]!.get('race'), results.indexOf(true))
            await close()
        })

        test('increment() and decrement() count from zero, keep the expiry and refuse a value that is not a whole number', async () => {
            const { open, elapse, close } = build()
            const cache = open()
            assert.equal(await cache.increment('hits'), 1)
            assert.equal(await cache.increment('hits', 5), 6)
            assert.equal(await cache.decrement('hits', 2), 4)
            assert.equal(await cache.decrement('below'), -1)
            assert.equal(await cache.increment('hits', 0), 4)
            assert.equal(await cache.get('hits'), 4)
            await cache.put('counted', 10, `${ttl}ms`)
            assert.equal(await cache.increment('counted'), 11)
            await elapse(server ? ttl + 200 : ttl)
            assert.equal(await cache.get('counted'), null)
            assert.equal(await cache.increment('counted'), 1)
            await cache.put('text', 'ten', '1 hour')
            await assert.rejects(cache.increment('text'), CacheIntegerError)
            await cache.put('fraction', 1.5, '1 hour')
            await assert.rejects(cache.increment('fraction'), CacheIntegerError)
            await assert.rejects(cache.increment('hits', 0.5), CacheIntegerError)
            assert.equal(await cache.get('text'), 'ten')
            await close()
        })

        test('concurrent increments are all counted', async () => {
            const { open, close } = build()
            const caches = shared ? [open(), open()] : [open()]
            await Promise.all(Array.from({ length: 40 }, (_, index) => caches[index % caches.length]!.increment('count')))
            assert.equal(await caches[0]!.get('count'), 40)
            await close()
        })

        test("flush() removes this prefix's entries and leaves other prefixes and the locks", async () => {
            const { clock, open, close } = build()
            const store = factory({ config: config(), basePath, clock })
            const cache = open(store)
            const other = new Cache({ name, store, prefix: `other-${randomBytes(6).toString('hex')}:`, clock, shared })
            await cache.put('a', 1, '1 hour')
            await cache.forever('b', 2)
            await other.put('a', 'other', '1 hour')
            const lock = cache.lock('job', `${ttl}ms`)
            assert.equal(await lock.acquire(), true)
            await cache.flush()
            assert.deepEqual(await cache.many(['a', 'b']), { a: null, b: null })
            assert.equal(await other.get('a'), 'other')
            assert.equal(await cache.lock('job', `${ttl}ms`).acquire(), false)
            assert.equal(await lock.release(), true)
            await other.flush()
            await close()
        })

        test('a lock has one owner at a time; only the owner releases it', async () => {
            const { open, close } = build()
            const cache = open()
            const first = cache.lock('reports', '1 hour')
            const second = cache.lock('reports', '1 hour')
            assert.notEqual(first.owner, second.owner)
            assert.equal(await first.acquire(), true)
            assert.equal(await first.acquire(), true, 'the owner may take it again')
            assert.equal(await second.acquire(), false)
            assert.equal(await second.release(), false)
            assert.equal(await second.acquire(), false)
            assert.equal(await first.release(), true)
            assert.equal(await first.release(), false)
            assert.equal(await second.acquire(), true)
            assert.equal(await cache.lock('other', '1 hour').acquire(), true, 'locks with other names are free')
            await second.release()
            await close()
        })

        test('a lock frees itself after its time; the old owner can then neither release nor refresh it', async () => {
            const { open, elapse, close } = build()
            const cache = open()
            const first = cache.lock('job', `${ttl}ms`)
            const second = cache.lock('job', `${ttl}ms`)
            assert.equal(await first.acquire(), true)
            if (!server) {
                await elapse(ttl - 1)
                assert.equal(await second.acquire(), false)
                await elapse(1)
            } else await elapse(ttl + 200)
            assert.equal(await second.acquire(), true)
            assert.equal(await first.release(), false)
            assert.equal(await first.refresh(), false)
            assert.equal(await first.acquire(), false)
            assert.equal(await second.release(), true)
            await close()
        })

        test('refresh() extends the lock from now', async () => {
            const { open, elapse, close } = build()
            const cache = open()
            const lock = cache.lock('job', `${ttl}ms`)
            const other = cache.lock('job', `${ttl}ms`)
            assert.equal(await lock.acquire(), true)
            await elapse(ttl / 2)
            assert.equal(await lock.refresh(), true)
            await elapse(ttl / 2 + (server ? 50 : 1))
            assert.equal(await other.acquire(), false, 'the refreshed lock is still held')
            assert.equal(await lock.refresh(`${ttl * 4}ms`), true)
            await elapse(ttl + (server ? 100 : 1))
            assert.equal(await other.acquire(), false)
            assert.equal(await lock.release(), true)
            await close()
        })

        test('restoreLock() acts for the owner from elsewhere', async () => {
            const { open, close } = build()
            const cache = open()
            const lock = cache.lock('import', '1 hour')
            assert.equal(await lock.acquire(), true)
            const elsewhere = shared ? open() : cache
            assert.equal(await elsewhere.restoreLock('import', 'someone-else').release(), false)
            const restored = elsewhere.restoreLock('import', lock.owner)
            assert.equal(restored.owner, lock.owner)
            assert.equal(await restored.refresh('1 hour'), true)
            await assert.rejects(restored.refresh(), /restored lock needs a duration/)
            assert.equal(await restored.release(), true)
            assert.equal(await cache.lock('import', '1 hour').acquire(), true)
            await close()
        })

        test('block() waits for the lock, and gives up with LockTimeoutError', async () => {
            const { open, close } = build()
            const cache = open()
            const holder = cache.lock('slot', '1 hour')
            const waiter = cache.lock('slot', '1 hour')
            assert.equal(await holder.acquire(), true)
            await assert.rejects(waiter.block('120ms'), (error: unknown) => {
                assert.ok(error instanceof LockTimeoutError)
                assert.equal(error.code, 'E_LOCK_TIMEOUT')
                assert.equal(error.lock, 'slot')
                return true
            })
            setTimeout(() => void holder.release(), 80)
            assert.equal(await waiter.block('5s'), true)
            assert.equal(await holder.acquire(), false)
            const result = await holder.block('100ms', async () => 'never').catch(() => 'timed out')
            assert.equal(result, 'timed out')
            await waiter.release()
            assert.equal(await holder.block('1s', () => 'ran'), 'ran')
            assert.equal(await waiter.acquire(), true, 'block(wait, work) released it')
            await waiter.release()
            await close()
        })

        test('get() runs the work only when the lock is free, and releases it', async () => {
            const { open, close } = build()
            const cache = open()
            const lock = cache.lock('once', '1 hour')
            assert.equal(await lock.get(() => 'done'), 'done')
            assert.equal(await lock.acquire(), true)
            let ran = false
            assert.equal(
                await cache.lock('once', '1 hour').get(() => {
                    ran = true
                }),
                false,
            )
            assert.equal(ran, false)
            await lock.release()
            await assert.rejects(
                cache.lock('once', '1 hour').get(() => Promise.reject(new Error('boom'))),
                /boom/,
            )
            assert.equal(await cache.lock('once', '1 hour').acquire(), true, 'released after the work threw')
            await close()
        })

        test('only one of several processes holds a lock at a time', { skip: unshared }, async () => {
            const { open, close } = build()
            const caches = [open(), open(), open()]
            let inside = 0
            let most = 0
            await Promise.all(
                caches.flatMap((cache) =>
                    Array.from({ length: 3 }, () =>
                        cache.lock('critical', '1 hour').block('10s', async () => {
                            inside++
                            most = Math.max(most, inside)
                            await wait(5)
                            inside--
                        }),
                    ),
                ),
            )
            assert.equal(most, 1)
            await close()
        })

        test('a new store on the same data sees the entries and the locks', { skip: unshared }, async () => {
            const { open, close } = build()
            const before = open()
            await before.put('kept', { n: 1 }, '1 hour')
            const lock = before.lock('held', '1 hour')
            assert.equal(await lock.acquire(), true)
            await close()
            const after = open()
            assert.deepEqual(await after.get('kept'), { n: 1 })
            assert.equal(await after.lock('held', '1 hour').acquire(), false)
            assert.equal(await after.restoreLock('held', lock.owner).release(), true)
            await close()
        })

        test('after a restart and a move of the clock, a lock still has one owner', { skip: unshared }, async () => {
            const { open, elapse, close } = build()
            const first = open().lock('migrate', `${ttl}ms`)
            assert.equal(await first.acquire(), true)
            await close()
            const restarted = open()
            if (!server) {
                await elapse(ttl - 1)
                assert.equal(await restarted.lock('migrate', `${ttl}ms`).acquire(), false, 'held until its time is up')
                await elapse(1)
            } else await elapse(ttl + 200)
            const second = restarted.lock('migrate', `${ttl}ms`)
            assert.equal(await second.acquire(), true, 'free once its time is up')
            assert.equal(await restarted.restoreLock('migrate', first.owner).release(), false, 'the old owner cannot release it')
            assert.equal(await restarted.restoreLock('migrate', first.owner).refresh(`${ttl}ms`), false)
            assert.equal(await restarted.lock('migrate', `${ttl}ms`).acquire(), false)
            assert.equal(await second.release(), true)
            await close()
        })

        test('remember() computes a missing value once across processes', { skip: unshared }, async () => {
            const { open, close } = build()
            const caches = [open(), open(), open()]
            let calls = 0
            const values = await Promise.all(
                caches.flatMap((cache) =>
                    Array.from({ length: 3 }, () =>
                        cache.remember('report', '1 hour', async () => {
                            calls++
                            await wait(30)
                            return { total: 42 }
                        }),
                    ),
                ),
            )
            assert.equal(calls, 1)
            for (const value of values) assert.deepEqual(value, { total: 42 })
            await close()
        })
    })
}
