// Chains, batches and bulk dispatch, on the database queue in an in-memory SQLite database and on the sync
// connection: the order chains run in, what stops them, batch counts and callbacks, cancelling, and the fake's checks.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { contextKey, context } from 'mimarjs'
import { type AnyJob, defineJob, queue } from 'mimarjs/queue'
import { createTestApp, type TestApplication } from 'mimarjs/testing'
import { app as fixture } from '../fixtures/app/bootstrap.ts'

const sqlite = {
    LOG_CHANNEL: 'null',
    QUEUE_CONNECTION: 'database',
    DB_CONNECTION: 'sqlite',
    DB_DATABASE: ':memory:',
    CACHE_STORE: 'memory',
}

const ran: string[] = []
const tenant = contextKey<string>('tenant')

const Step = defineJob({
    name: 'step',
    handle(payload: { name: string }) {
        ran.push(`${payload.name}${context.get(tenant) === undefined ? '' : `@${context.get(tenant)}`}`)
    },
})
const Breaks = defineJob({
    name: 'breaks',
    handle(payload: { name: string }) {
        ran.push(payload.name)
        throw new Error(`${payload.name} broke`)
    },
})
const Callback = defineJob({
    name: 'callback',
    handle(payload: { name: string }) {
        ran.push(`callback:${payload.name}`)
    },
})
let seenBatch: string | null = null
const Remembers = defineJob({
    name: 'remembers',
    handle(_payload: null, job) {
        seenBatch = job.batchId
    },
})
const Unregistered = defineJob({ name: 'unregistered', handle() {} })

const jobs: AnyJob[] = [Step, Breaks, Callback, Remembers]

async function withQueue(env: Record<string, string>, body: (instance: TestApplication) => Promise<void>) {
    ran.length = 0
    const instance = await createTestApp(fixture, { env: { ...sqlite, ...env }, register: (app) => app.add(...jobs) })
    instance.clock.freeze()
    try {
        await instance.app.scope(() => queue.createTables())
        await body(instance)
    } finally {
        await instance.app.close()
    }
}

const work = (instance: TestApplication) => instance.app.work({ stopWhenEmpty: true, watchdog: false, sleep: 0 })

describe('chains', () => {
    test('run one job after another, each queued when the one before is done, with its dispatcher’s context', async () => {
        await withQueue({}, async (instance) => {
            await instance.app.scope(async () => {
                context.set(tenant, 'acme')
                await queue.chain([Step.with({ name: 'one' }), Step.with({ name: 'two' }), Step.with({ name: 'three' })]).dispatch()
                assert.equal(await queue.size(), 1, 'only the first job is queued')
            })
            await work(instance)
            assert.deepEqual(ran, ['one@acme', 'two@acme', 'three@acme'])
            assert.equal(await instance.app.scope(() => queue.size()), 0)
        })
    })

    test('stop at a job that fails for good: its catch job is dispatched and the rest is dropped', async () => {
        await withQueue({}, async (instance) => {
            await instance.app.scope(() =>
                queue
                    .chain([Step.with({ name: 'one' }), Breaks.with({ name: 'two' }), Step.with({ name: 'three' })])
                    .catch(Callback.with({ name: 'cleanup' }))
                    .dispatch(),
            )
            await work(instance)
            assert.deepEqual(ran, ['one', 'two', 'callback:cleanup'])
            const failed = await instance.app.scope(() => queue.failed().all())
            assert.deepEqual(
                failed.map((job) => job.name),
                ['breaks'],
            )
        })
    })

    test('onQueue() and delay() apply to the chain: every job on the queue, the first one later', async () => {
        await withQueue({}, async (instance) => {
            await instance.app.scope(() =>
                queue
                    .chain([Step.with({ name: 'one' }), Step.with({ name: 'two' })])
                    .onQueue('media')
                    .delay('5 minutes')
                    .dispatch(),
            )
            assert.equal(await instance.app.scope(() => queue.size('media')), 1)
            await instance.app.work({ queues: ['media'], stopWhenEmpty: true, watchdog: false })
            assert.deepEqual(ran, [], 'not before its delay')
            instance.travel('5 minutes')
            await instance.app.work({ queues: ['media'], stopWhenEmpty: true, watchdog: false })
            assert.deepEqual(ran, ['one', 'two'])
        })
    })

    test('on the sync connection, run inline; a failure runs the catch job and is thrown to the dispatcher', async () => {
        await withQueue({ QUEUE_CONNECTION: 'sync' }, async (instance) => {
            await instance.app.scope(async () => {
                await queue.chain([Step.with({ name: 'one' }), Step.with({ name: 'two' })]).dispatch()
                assert.deepEqual(ran, ['one', 'two'])
                await assert.rejects(
                    queue
                        .chain([Breaks.with({ name: 'three' }), Step.with({ name: 'four' })])
                        .catch(Callback.with({ name: 'c' }))
                        .dispatch(),
                    /three broke/,
                )
                assert.deepEqual(ran, ['one', 'two', 'three', 'callback:c'])
            })
        })
    })

    test('refuse an empty list, a job that is not registered, and an entry without its payload', async () => {
        await withQueue({}, async (instance) => {
            await instance.app.scope(async () => {
                assert.throws(() => queue.chain([]), { code: 'E_EMPTY_CHAIN' })
                await assert.rejects(queue.chain([Step.with({ name: 'a' }), Unregistered.with()]).dispatch(), {
                    code: 'E_UNREGISTERED_JOB',
                })
                assert.throws(() => queue.chain([Step as never]), { code: 'E_INVALID_JOB_CALL', message: /Job\.with\(payload\)/ })
                assert.throws(() => Step.with({ name: (() => {}) as never }), { code: 'E_JOB_PAYLOAD' })
            })
        })
    })
})

describe('batches', () => {
    test('count their jobs as they finish, then dispatch then() and finally(); job.batchId names the batch', async () => {
        await withQueue({}, async (instance) => {
            const batch = await instance.app.scope(() =>
                queue
                    .batch([Step.with({ name: 'a' }), Step.with({ name: 'b' }), Remembers.with()])
                    .name('import')
                    .then(Callback.with({ name: 'then' }))
                    .catch(Callback.with({ name: 'catch' }))
                    .finally(Callback.with({ name: 'finally' }))
                    .dispatch(),
            )
            assert.equal(batch.name, 'import')
            assert.equal(batch.total, 3)
            assert.equal(batch.pending, 3)
            assert.equal(batch.progress, 0)
            await work(instance)
            assert.deepEqual(ran, ['a', 'b', 'callback:then', 'callback:finally'])
            assert.equal(seenBatch, batch.id)
            const done = (await instance.app.scope(() => queue.findBatch(batch.id)))!
            assert.equal(done.pending, 0)
            assert.equal(done.progress, 100)
            assert.equal(done.finished, true)
            assert.equal(done.hasFailures, false)
        })
    })

    test('cancel at their first failure: catch() is dispatched, the jobs left are skipped, finally() still comes', async () => {
        await withQueue({}, async (instance) => {
            seenBatch = null
            const batch = await instance.app.scope(() =>
                queue
                    .batch([Breaks.with({ name: 'a' }), Step.with({ name: 'b' }), Step.with({ name: 'c' })])
                    .then(Callback.with({ name: 'then' }))
                    .catch(Callback.with({ name: 'catch' }))
                    .finally(Remembers.with())
                    .dispatch(),
            )
            await work(instance)
            assert.deepEqual(ran, ['a', 'callback:catch'])
            assert.equal(seenBatch, batch.id, 'a callback knows its batch, and runs though the batch was cancelled')
            const after = (await instance.app.scope(() => queue.findBatch(batch.id)))!
            assert.equal(after.cancelled, true)
            assert.equal(after.failed, 1)
            assert.equal(after.failedJobIds.length, 1)
            assert.equal(after.pending, 1, 'the failed job stays pending')
        })
    })

    test('with allowFailures() go on after a failure; then() waits for every job to be done', async () => {
        await withQueue({}, async (instance) => {
            const batch = await instance.app.scope(() =>
                queue
                    .batch([Breaks.with({ name: 'a' }), Step.with({ name: 'b' }), Breaks.with({ name: 'c' })])
                    .allowFailures()
                    .then(Callback.with({ name: 'then' }))
                    .catch(Callback.with({ name: 'catch' }))
                    .finally(Callback.with({ name: 'finally' }))
                    .dispatch(),
            )
            await work(instance)
            // The callbacks queue behind the batch's jobs; catch() once, at the first failure.
            assert.deepEqual(ran, ['a', 'b', 'c', 'callback:catch', 'callback:finally'])
            const after = (await instance.app.scope(() => queue.findBatch(batch.id)))!
            assert.equal(after.cancelled, false)
            assert.equal(after.failed, 2)
            assert.equal(after.pending, 2)
            assert.equal(after.progress, 33)
            assert.equal(after.finished, false)
        })
    })

    test('cancel(): the jobs that have not run are skipped', async () => {
        await withQueue({}, async (instance) => {
            await instance.app.scope(async () => {
                const batch = await queue
                    .batch([Step.with({ name: 'a' }), Step.with({ name: 'b' })])
                    .finally(Callback.with({ name: 'finally' }))
                    .dispatch()
                await batch.cancel()
            })
            const result = await instance.command('queue:work', ['--stop-when-empty', '--sleep=0'])
            assert.match(result.output, /step \S+ skipped: its batch was cancelled/)
            assert.deepEqual(ran, ['callback:finally'])
        })
    })

    test('an empty batch is finished at once; on the sync connection a batch runs inline', async () => {
        await withQueue({ QUEUE_CONNECTION: 'sync' }, async (instance) => {
            await instance.app.scope(async () => {
                const empty = await queue
                    .batch([])
                    .then(Callback.with({ name: 'then' }))
                    .finally(Callback.with({ name: 'finally' }))
                    .dispatch()
                assert.equal(empty.finished, true)
                assert.deepEqual(ran, ['callback:then', 'callback:finally'])
                ran.length = 0
                const batch = await queue
                    .batch([Step.with({ name: 'a' }), Breaks.with({ name: 'b' }), Step.with({ name: 'c' })])
                    .catch(Callback.with({ name: 'catch' }))
                    .dispatch()
                assert.deepEqual(ran, ['a', 'b', 'callback:catch'], 'the failure cancelled the batch: c was skipped')
                assert.equal((await queue.findBatch(batch.id))!.cancelled, true)
            })
        })
    })

    test('awaited before dispatch(), a batch says so', async () => {
        await withQueue({}, async (instance) => {
            await instance.app.scope(async () => {
                await assert.rejects(
                    (async () => {
                        // @ts-expect-error: a batch is not a promise; dispatch() is.
                        await queue.batch([Step.with({ name: 'a' })])
                    })(),
                    { code: 'E_BATCH_NOT_DISPATCHED', message: /End it with dispatch\(\)/ },
                )
            })
        })
    })

    test('queue:prune-batches deletes finished batches older than --hours, and old unfinished ones when asked', async () => {
        await withQueue({}, async (instance) => {
            await instance.app.scope(async () => {
                await queue.batch([]).dispatch()
                await queue.batch([Step.with({ name: 'waiting' })]).dispatch()
            })
            instance.travel('25 hours')
            assert.match((await instance.command('queue:prune-batches')).output, /Deleted 1 batch record\./)
            assert.match((await instance.command('queue:prune-batches', ['--unfinished=24'])).output, /Deleted 1 batch record\./)
        })
    })
})

describe('bulk dispatch and the fake', () => {
    test('queue.bulk() queues several jobs at once and gives their ids', async () => {
        await withQueue({}, async (instance) => {
            const ids = await instance.app.scope(() =>
                queue.bulk([Step.with({ name: 'a' }), Step.with({ name: 'b' }), Callback.with({ name: 'c' })]),
            )
            assert.equal(ids.length, 3)
            assert.equal(new Set(ids).size, 3)
            await work(instance)
            assert.deepEqual(ran, ['a', 'b', 'callback:c'])
        })
    })

    test('the fake catches chains and batches, and checks them', async () => {
        await withQueue({}, async (instance) => {
            await instance.app.scope(async () => {
                const queued = queue.fake()
                queued.assertNothingDispatched()
                await queue.chain([Step.with({ name: 'a' }), Callback.with({ name: 'b' })]).dispatch()
                const batch = await queue
                    .batch([Step.with({ name: 'x' }), Step.with({ name: 'y' })])
                    .name('import')
                    .dispatch()
                assert.equal(batch.total, 2)
                queued.assertChained([Step, Callback])
                queued.assertChained([Step.with({ name: 'a' }), Callback.with({ name: 'b' })])
                assert.throws(() => queued.assertChained([Callback, Step]), /Expected the chain callback → step to be dispatched/)
                queued.assertBatched((pending) => pending.jobs.length === 2 && pending.name === 'import')
                assert.throws(
                    () => queued.assertBatched((pending) => pending.jobs.length === 3),
                    /A batch was dispatched, but none matched/,
                )
                assert.throws(() => queued.assertNothingDispatched(), /the chain step → callback; a batch "import" of 2 jobs/)
                assert.deepEqual(ran, [])
            })
        })
    })
})
