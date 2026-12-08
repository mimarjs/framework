// Jobs: defining them, dispatching them on the `sync` connection (the test default), what a job's scope holds, payload
// checks, the chained dispatch options and queue.fake(). The worker is tested in worker.test.ts.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { column, Model } from 'mimarjs/model'
import { type AnyJob, defineJob, queue } from 'mimarjs/queue'
import { context, contextKey } from 'mimarjs'
import { currentScope, currentUser } from '../../src/scope/index.ts'
import { createTestApp, type TestApplication } from 'mimarjs/testing'
import { app as fixture } from '../fixtures/app/bootstrap.ts'

class Podcast extends Model('podcasts', { id: column.id() }) {}
const podcast = Object.assign(Object.create(Podcast.prototype) as Podcast, { id: 1 })

async function appWith(jobs: AnyJob[], env: Record<string, string> = {}): Promise<TestApplication> {
    return createTestApp(fixture, { env: { LOG_CHANNEL: 'null', ...env }, register: (app) => app.add(...jobs) })
}

describe('defineJob', () => {
    test('fills in the defaults and turns durations into milliseconds', () => {
        const job = defineJob({ name: 'podcasts.process', handle() {} })
        assert.equal(job.tries, 1)
        assert.deepEqual(job.backoff, [0])
        assert.equal(job.timeout, 60_000)
        assert.equal(job.maxExceptions, 1)
        assert.equal(job.retryUntil, null)
        assert.equal(job.uniqueFor, null)
        assert.equal(job.queue, null)
        const tuned = defineJob({
            name: 'tuned',
            tries: 5,
            backoff: ['10s', '1 minute'],
            timeout: '2 minutes',
            retryUntil: '1 hour',
            uniqueFor: '10m',
            queue: 'media',
            handle() {},
        })
        assert.deepEqual(tuned.backoff, [10_000, 60_000])
        assert.equal(tuned.timeout, 120_000)
        assert.equal(tuned.retryUntil, 3_600_000)
        assert.equal(tuned.maxExceptions, 5, 'maxExceptions follows tries')
        assert.equal(tuned.uniqueFor, 600_000)
        assert.equal(tuned.queue, 'media')
    })

    test('refuses options that cannot work, naming the job', () => {
        assert.throws(() => defineJob({ name: '', handle() {} }), { code: 'E_INVALID_JOB', message: /needs a name/ })
        assert.throws(() => defineJob({ name: 'a' } as never), { code: 'E_INVALID_JOB', message: /"a" has no handle/ })
        assert.throws(() => defineJob({ name: 'a', tries: 0, handle() {} }), { message: /"a" has tries: 0\. Use a whole number/ })
        assert.throws(() => defineJob({ name: 'a', tries: 1.5, handle() {} }), { message: /tries: 1\.5/ })
        assert.throws(() => defineJob({ name: 'a', timeout: '0s', handle() {} }), { message: /timeout of zero/ })
        assert.throws(() => defineJob({ name: 'a', backoff: [], handle() {} }), { message: /empty backoff list/ })
        assert.throws(() => defineJob({ name: 'a', backoff: 'soon' as never, handle() {} }), {
            message: /backoff "soon", which is not a duration/,
        })
    })
})

describe('dispatching on the sync connection', () => {
    test('runs the job at once, in a job scope with the dispatcher context and no user, and gives its id', async () => {
        const team = contextKey<string>('jobs-test.team')
        const secret = contextKey<string>('jobs-test.secret')
        const seen: unknown[] = []
        const Greet = defineJob({
            name: 'greet',
            handle(payload: { name: string }, job) {
                seen.push({
                    payload,
                    kind: currentScope()?.kind,
                    team: context.get(team),
                    secret: context.get(secret),
                    user: currentUser(),
                    attempt: job.attempt,
                    connection: job.connection,
                    queue: job.queue,
                })
            },
        })
        const instance = await appWith([Greet])
        try {
            await instance.app.scope(async () => {
                context.set(team, 'blue')
                context.setHidden(secret, 's3cret')
                const id = await Greet.dispatch({ name: 'Ada' })
                assert.match(id!, /^[0-9a-f-]{36}$/)
            })
            assert.deepEqual(seen, [
                {
                    payload: { name: 'Ada' },
                    kind: 'job',
                    team: 'blue',
                    secret: 's3cret',
                    user: null,
                    attempt: 1,
                    connection: 'sync',
                    queue: 'default',
                },
            ])
        } finally {
            await instance.app.close()
        }
    })

    test('an error reaches the dispatcher after the failed() hook ran once', async () => {
        const hooked: unknown[] = []
        const Boom = defineJob({
            name: 'boom',
            tries: 3,
            handle() {
                throw new Error('kaboom')
            },
            failed(payload: { n: number }, error) {
                hooked.push([payload, (error as Error).message])
            },
        })
        const instance = await appWith([Boom])
        try {
            await instance.app.scope(async () => {
                await assert.rejects(async () => Boom.dispatch({ n: 1 }), /kaboom/)
                await assert.rejects(Boom.dispatchSync({ n: 2 }), /kaboom/)
            })
            assert.deepEqual(hooked, [
                [{ n: 1 }, 'kaboom'],
                [{ n: 2 }, 'kaboom'],
            ])
        } finally {
            await instance.app.close()
        }
    })

    test('the chained options apply before it is sent, and not after', async () => {
        const where: unknown[] = []
        const Note = defineJob({
            name: 'note',
            handle(_payload: null, job) {
                where.push([job.connection, job.queue])
            },
        })
        const instance = await appWith([Note])
        try {
            await instance.app.scope(async () => {
                await Note.dispatch().onQueue('low').delay('1 minute')
                const pending = Note.dispatch()
                await pending
                assert.throws(() => pending.onQueue('late'), {
                    code: 'E_DISPATCH_SENT',
                    message: /onQueue\(\) came after note\.dispatch\(\) was sent\. Chain it to the dispatch/,
                })
            })
            assert.deepEqual(where, [
                ['sync', 'low'],
                ['sync', 'default'],
            ])
        } finally {
            await instance.app.close()
        }
    })

    test('a job the application does not know is refused at dispatch', async () => {
        const Stray = defineJob({ name: 'stray', handle() {} })
        const instance = await appWith([])
        try {
            await instance.app.scope(async () => {
                assert.throws(() => Stray.dispatch(), {
                    code: 'E_UNREGISTERED_JOB',
                    message:
                        /The job "stray" is not registered on this application, so no worker could run it\. Put its file in app\/jobs\//,
                })
            })
        } finally {
            await instance.app.close()
        }
    })
})

describe('payloads', () => {
    const Take = defineJob({ name: 'take', handle(_payload: unknown) {} })

    test('a model instance is refused with the documented message', async () => {
        const instance = await appWith([Take])
        try {
            await instance.app.scope(async () => {
                assert.throws(() => Take.dispatch(podcast), {
                    code: 'E_JOB_PAYLOAD',
                    message:
                        /The payload of the job "take" is not plain data: The payload is a Podcast model\. Job payloads must be plain data\. Pass `podcast\.id` and load the model inside the job\./,
                })
                assert.throws(() => Take.dispatch({ podcast }), {
                    message:
                        /`podcast` is a Podcast model\. Job payloads must be plain data\. Pass `podcast\.id` and load the model inside the job\./,
                })
            })
        } finally {
            await instance.app.close()
        }
    })

    test('a function or a class instance is refused, naming where it is', async () => {
        class Money {
            readonly cents: number
            constructor(cents: number) {
                this.cents = cents
            }
        }
        const instance = await appWith([Take])
        try {
            await instance.app.scope(async () => {
                assert.throws(() => Take.dispatch({ steps: [{ run: () => 1 }] }), {
                    code: 'E_JOB_PAYLOAD',
                    message: /`steps\[0\]\.run` is a function\. Job payloads must be plain data, which a worker can rebuild/,
                })
                assert.throws(() => Take.dispatch({ total: new Money(5) }), {
                    message:
                        /`total` is a Money\. Job payloads must be plain data: JSON values and Temporal values\. Pass what the job needs to build the Money inside the job\./,
                })
            })
        } finally {
            await instance.app.close()
        }
    })

    test('the sync and null connections and the fake take a job of any size, as they store nothing', async () => {
        const sizes: number[] = []
        const Big = defineJob({
            name: 'big',
            handle(payload: { rows: string }) {
                sizes.push(payload.rows.length)
            },
        })
        const rows = 'x'.repeat(16 * 1024 * 1024)
        const instance = await appWith([Big])
        try {
            await instance.app.scope(async () => {
                await Big.dispatch({ rows })
                assert.deepEqual(sizes, [rows.length])
                assert.notEqual(await Big.dispatch({ rows }).onConnection('null'), null)
                const queued = queue.fake()
                await Big.dispatch({ rows }).onConnection('database')
                queued.assertDispatched(Big)
            })
        } finally {
            await instance.app.close()
        }
    })

    test('Temporal values travel and come back as Temporal values', async () => {
        const seen: unknown[] = []
        const Remind = defineJob({
            name: 'remind',
            handle(payload: { at: Temporal.Instant; day: Temporal.PlainDate }) {
                seen.push(payload.at instanceof Temporal.Instant, payload.day.toString())
            },
        })
        const instance = await appWith([Remind])
        try {
            await instance.app.scope(() =>
                Remind.dispatch({ at: Temporal.Instant.from('2026-12-06T10:00:00Z'), day: Temporal.PlainDate.from('2026-12-25') }),
            )
            assert.deepEqual(seen, [true, '2026-12-25'])
        } finally {
            await instance.app.close()
        }
    })
})

describe('queue.fake()', () => {
    const Publish = defineJob({ name: 'publish', handle(_payload: { id: number }) {} })
    const Archive = defineJob({
        name: 'archive',
        handle() {
            throw new Error('archive ran')
        },
    })

    test('catches dispatches for assertions, and runs nothing', async () => {
        const instance = await appWith([Publish, Archive])
        try {
            await instance.app.scope(async () => {
                const queued = queue.fake()
                queued.assertNothingDispatched()
                await Publish.dispatch({ id: 1 }).onQueue('high').delay('5s')
                await Publish.dispatch({ id: 2 })
                await Archive.dispatch()
                queued.assertDispatched(Publish)
                queued.assertDispatched(Publish, (payload) => payload.id === 2)
                queued.assertDispatched(Publish, (_payload, dispatch) => dispatch.queue === 'high' && dispatch.delay === 5000)
                queued.assertDispatchedTimes(Publish, 2)
                queued.assertNotDispatched(Publish, (payload) => payload.id === 3)
                assert.throws(() => queued.assertDispatched(Publish, (payload) => payload.id === 9), {
                    message:
                        /The job "publish" was dispatched 2 times, but no payload matched the check\. Dispatched: publish on sync\/high; publish on sync\/default; archive on sync\/default\./,
                })
                assert.throws(() => queued.assertDispatchedTimes(Archive, 2), {
                    message: /Expected the job "archive" to be dispatched 2 times, but it was dispatched once\./,
                })
                assert.throws(() => queued.assertNothingDispatched(), /Expected no job to be dispatched/)
            })
        } finally {
            await instance.app.close()
        }
    })

    test('fakes only the jobs it is given; the others run', async () => {
        const instance = await appWith([Publish, Archive])
        try {
            await instance.app.scope(async () => {
                const queued = queue.fake([Publish])
                await Publish.dispatch({ id: 1 })
                await assert.rejects(async () => Archive.dispatch(), /archive ran/)
                queued.assertDispatched(Publish)
                queued.assertNotDispatched(Archive)
            })
        } finally {
            await instance.app.close()
        }
    })

    test('a fake belongs to its application', async () => {
        const first = await appWith([Publish])
        const second = await appWith([Publish])
        try {
            const queued = await first.app.scope(async () => queue.fake())
            await second.app.scope(() => Publish.dispatch({ id: 1 }))
            queued.assertNothingDispatched()
        } finally {
            await first.app.close()
            await second.app.close()
        }
    })
})
