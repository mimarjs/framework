// The `database` cache store on a real database: the cache conformance suite, the tables `cache.createTables()`
// makes, pruning, locks that other processes see while a transaction is open, and rate limits shared between
// processes. Run from database.test.ts, so it shares the test database with the other suites one after the other.
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { Cache, cache, DatabaseCacheStore } from 'mimarjs/cache'
import { DatabaseManager, db } from 'mimarjs/db'
import { schema } from 'mimarjs/schema'
import { createTestApp, type TestApplication } from 'mimarjs/testing'
import { testCacheStore } from 'mimarjs/testing/conformance'
import { app as fixture } from '../fixtures/app/bootstrap.ts'
import { assertSharedLimit } from '../http/shared-limits.ts'

/** The suite on the database `env` points at (DATABASE_URL, or the DB_ variables). */
export function testDatabaseCache(name: string, env: Record<string, string>): void {
    describe(`database cache: ${name}`, () => {
        let instance: TestApplication
        const connection = () => instance.resolve(DatabaseManager).connection()
        const unit = <T>(work: () => Promise<T>) => instance.app.scope(work)

        before(async () => {
            instance = await createTestApp(fixture, { env: { LOG_CHANNEL: 'null', CACHE_STORE: 'database', ...env } })
            await unit(async () => {
                await schema.dropIfExists('cache')
                await schema.dropIfExists('cache_locks')
                await cache.createTables()
            })
        })
        after(async () => {
            await unit(async () => {
                await schema.dropIfExists('cache')
                await schema.dropIfExists('cache_locks')
            })
            await instance.app.close()
        })

        testCacheStore(`database (${name})`, (context) => new DatabaseCacheStore({ connection, table: 'cache', clock: context.clock }), {
            scope: unit,
        })

        test('cache.createTables() makes the entry and lock tables with their keys and indexes', async () => {
            await unit(async () => {
                for (const table of ['cache', 'cache_locks']) {
                    assert.equal(await schema.hasIndex(table, ['key'], 'primary'), true)
                    assert.equal(await schema.hasIndex(table, ['expiration']), true)
                }
                assert.deepEqual((await schema.columns('cache')).map((column) => column.name).sort(), ['expiration', 'key', 'value'])
                assert.deepEqual((await schema.columns('cache_locks')).map((column) => column.name).sort(), ['expiration', 'key', 'owner'])
            })
        })

        test('the default store keeps entries as rows: the key in hex, the value as JSON', async () => {
            await unit(async () => {
                await db.table('cache').all().delete()
                await cache.put('User', { id: 1 }, '1 hour')
                await cache.put('user', { id: 2 }, '1 hour')
                assert.deepEqual(await cache.get('User'), { id: 1 })
                assert.deepEqual(await cache.get('user'), { id: 2 })
                const prefix = instance.config.cache.prefix
                const hex = Buffer.from(`${prefix}User`).toString('hex')
                const row = (await db.table('cache').where('key', hex).first()) as { value: string; expiration: unknown }
                assert.equal(row.value, '{"id":1}')
                assert.ok(Number(row.expiration) > instance.clock.now().epochMilliseconds)
                await cache.flush()
                assert.equal(await db.table('cache').count(), 0)
            })
        })

        test('prune() removes the expired entries and locks, and only those', async () => {
            const store = new DatabaseCacheStore({ connection, table: 'cache', clock: instance.clock })
            await unit(async () => {
                await db.table('cache').all().delete()
                await db.table('cache_locks').all().delete()
                await store.put('old', '1', 60_000)
                await store.put('kept', '2', null)
                await store.acquireLock('old-lock', 'owner', 60_000)
                instance.travel('2 minutes')
                await store.put('new', '3', 60_000)
                await store.acquireLock('new-lock', 'owner', 60_000)
                assert.equal(await store.prune(), 2)
                assert.equal(await store.get('old'), null)
                assert.equal(await store.get('kept'), '2')
                assert.equal(await store.get('new'), '3')
                assert.equal(await store.lockOwner('new-lock'), 'owner')
                assert.equal(await db.table('cache').count(), 2)
                assert.equal(await db.table('cache_locks').count(), 1)
            })
            instance.travelBack()
        })

        test('cache:prune removes the expired entries of the default store', async () => {
            await unit(async () => {
                await db.table('cache').all().delete()
                await cache.put('short', 1, '1 minute')
            })
            instance.travel('2 minutes')
            const result = (await instance.command('cache:prune')).assertSuccessful()
            assert.match(result.output, /Removed 1 expired entry from the database cache store/)
            instance.travelBack()
        })

        test('a lock taken inside a transaction is seen by other processes before it commits', {
            skip: name === 'sqlite' && 'SQLite has one writer',
        }, async () => {
            // Another process: its own connection to the same database, made from the same configuration.
            const other = new DatabaseManager({ config: instance.config.database, basePath: instance.app.basePath, debug: false })
            const elsewhere = new Cache({
                name: 'database',
                store: new DatabaseCacheStore({ connection: () => other.connection(), table: 'cache', clock: instance.clock }),
                prefix: 'tx:',
                clock: instance.clock,
            })
            try {
                await unit(async () => {
                    const here = new Cache({
                        name: 'database',
                        store: new DatabaseCacheStore({ connection, table: 'cache', clock: instance.clock }),
                        prefix: 'tx:',
                        clock: instance.clock,
                    })
                    const lock = here.lock('report', '1 minute')
                    await assert.rejects(
                        db.transaction(async () => {
                            assert.equal(await lock.acquire(), true)
                            assert.equal(await elsewhere.lock('report', '1 minute').acquire(), false)
                            throw new Error('roll back')
                        }),
                        /roll back/,
                    )
                    // The lock outlives the rolled back transaction: it was never part of it.
                    assert.equal(await elsewhere.lock('report', '1 minute').acquire(), false)
                    assert.equal(await lock.release(), true)
                })
            } finally {
                await other.close()
            }
        })

        test('limiters in several processes share a rate limit', async () => {
            // On PostgreSQL and MySQL the other processes have connections of their own; SQLite in memory has one.
            const others =
                name === 'sqlite'
                    ? []
                    : [0, 1].map(
                          () => new DatabaseManager({ config: instance.config.database, basePath: instance.app.basePath, debug: false }),
                      )
            const open = (manager?: DatabaseManager) =>
                new Cache({
                    name: 'database',
                    store: new DatabaseCacheStore({
                        connection: manager === undefined ? connection : () => manager.connection(),
                        table: 'cache',
                        clock: instance.clock,
                    }),
                    prefix: 'limits:',
                    clock: instance.clock,
                })
            try {
                instance.freezeTime()
                await unit(() => assertSharedLimit([open(), ...(others.length > 0 ? others.map(open) : [open()])], instance.clock))
            } finally {
                instance.travelBack()
                await Promise.all(others.map((manager) => manager.close()))
            }
        })
    })
}
