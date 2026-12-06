// The `database` queue driver on a real database: the queue driver conformance suite (reserving once under eight
// concurrent workers among it), the tables `queue.createTables()` makes, and dispatches held until a transaction
// commits. Run from database.test.ts, so it shares the test database with the other suites one after the other.
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { DatabaseManager, db } from 'mimarjs/db'
import { type BatchUpdate, DatabaseQueueDriver, defineJob, QueueManager, queue } from 'mimarjs/queue'
import { schema } from 'mimarjs/schema'
import { createTestApp, type TestApplication } from 'mimarjs/testing'
import { testQueueDriver } from 'mimarjs/testing/conformance'
import { app as fixture } from '../fixtures/app/bootstrap.ts'

const Queued = defineJob({ name: 'integration.queued', handle(_payload: { n: number }) {} })

/** The suite on the database `env` points at (DATABASE_URL, or the DB_ variables). */
export function testDatabaseQueue(name: string, env: Record<string, string>): void {
    describe(`database queue: ${name}`, () => {
        let instance: TestApplication
        const connection = () => instance.resolve(DatabaseManager).connection()
        const unit = <T>(work: () => Promise<T>) => instance.app.scope(work)
        const drop = async () => {
            for (const table of ['jobs', 'failed_jobs', 'job_batches']) await schema.dropIfExists(table)
        }

        before(async () => {
            instance = await createTestApp(fixture, {
                env: { LOG_CHANNEL: 'null', QUEUE_CONNECTION: 'database', ...env },
                register: (app) => app.add(Queued),
            })
            await unit(async () => {
                await drop()
                await queue.createTables()
            })
        })
        after(async () => {
            await unit(drop)
            await instance.app.close()
        })

        testQueueDriver(
            `database (${name})`,
            (context) => new DatabaseQueueDriver({ connection, table: 'jobs', clock: context.clock, retryAfter: context.retryAfter }),
            { scope: unit },
        )

        test('queue.createTables() makes the jobs table with its queue index, and failed_jobs with a unique id', async () => {
            await unit(async () => {
                assert.equal(await schema.hasIndex('jobs', ['queue']), true)
                assert.equal(await schema.hasIndex('failed_jobs', ['uuid'], 'unique'), true)
                assert.equal(await schema.hasIndex('failed_jobs', ['failed_at']), true)
                assert.equal(await schema.hasIndex('job_batches', ['id'], 'primary'), true)
            })
        })

        test('a dispatch in a transaction is queued at commit and dropped at rollback', async () => {
            await unit(async () => {
                await db.table('jobs').all().delete()
                await db.transaction(async () => {
                    await Queued.dispatch({ n: 1 })
                    assert.equal(await db.table('jobs').count(), 0)
                })
                assert.equal(await db.table('jobs').count(), 1)
                await assert.rejects(
                    db.transaction(async () => {
                        await Queued.dispatch({ n: 2 })
                        throw new Error('roll back')
                    }),
                )
                assert.equal(await db.table('jobs').count(), 1)
                await db.table('jobs').all().delete()
            })
        })

        test("a batch's counters stay right when its jobs end at once, and each callback is due once", async () => {
            const store = instance.resolve(QueueManager).batches()
            const options = { thenJob: null, catchJob: null, finallyJob: null, allowFailures: true }
            const total = 24
            await unit(async () => {
                await store.create('all-done', 'all done', total, options)
                await store.create('some-failed', 'some failed', total, options)
            })
            // Each job ends in its own unit of work, as on separate workers: separate connections, at the same time.
            const ends = (id: string, fails: (index: number) => boolean) =>
                Promise.all(
                    Array.from({ length: total }, (_, index) =>
                        unit(() => (fails(index) ? store.recordFailure(id, `job-${index}`) : store.recordSuccess(id, `job-${index}`))),
                    ),
                )
            const due = (updates: (BatchUpdate | null)[], kind: 'runThen' | 'runCatch' | 'runFinally') =>
                updates.filter((update) => update?.[kind]).length
            const allDone = await ends('all-done', () => false)
            const someFailed = await ends('some-failed', (index) => index % 6 === 0)
            await unit(async () => {
                const done = (await store.find('all-done'))!
                assert.equal(done.pending, 0)
                assert.equal(done.finished, true)
                assert.deepEqual([due(allDone, 'runThen'), due(allDone, 'runCatch'), due(allDone, 'runFinally')], [1, 0, 1])
                const failed = (await store.find('some-failed'))!
                assert.equal(failed.pending, 4, 'the failed jobs stay pending')
                assert.equal(failed.failed, 4)
                assert.deepEqual([...failed.failedJobIds].sort(), ['job-0', 'job-12', 'job-18', 'job-6'])
                assert.deepEqual([due(someFailed, 'runThen'), due(someFailed, 'runCatch'), due(someFailed, 'runFinally')], [0, 1, 1])
            })
        })

        const oneWriter = name === 'sqlite' ? 'SQLite has one writer connection, which the open transaction holds' : false
        test('a failed job is recorded outside the transaction that was open when it failed', { skip: oneWriter }, async () => {
            await unit(async () => {
                await db.table('failed_jobs').all().delete()
                const store = queue.failed()
                await assert.rejects(
                    db.transaction(async () => {
                        await store.record(
                            { id: 'kept-1', connection: 'database', queue: 'default', envelope: '{"name":"x"}' },
                            new Error('boom'),
                        )
                        throw new Error('roll back')
                    }),
                )
                const record = await store.find('kept-1')
                assert.equal(record?.name, 'x')
                await store.flush()
            })
        })
    })
}
