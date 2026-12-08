// The worker, on the database queue in an in-memory SQLite database: running jobs, retries and backoff (moving the
// clock), retryUntil, maxExceptions, the failed hook, unknown jobs, releasing, timeouts, stopping, restarting, pausing,
// unique jobs and the job middleware. Workers killed for real are tested in processes.test.ts.
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { describe, test } from 'node:test'
import { context, contextKey } from 'mimarjs'
import { db } from 'mimarjs/db'
import {
    type AnyJob,
    decodeEnvelope,
    defineJob,
    encodeEnvelope,
    QueueManager,
    queue,
    queueJobChannel,
    rateLimited,
    throttlesExceptions,
    type WorkerOptions,
    withoutOverlapping,
} from 'mimarjs/queue'
import { createTestApp, type TestApplication } from 'mimarjs/testing'
import { app as fixture } from '../fixtures/app/bootstrap.ts'

const sqlite = { LOG_CHANNEL: 'null', QUEUE_CONNECTION: 'database', DB_CONNECTION: 'sqlite', DB_DATABASE: ':memory:' }

async function queueApp(jobs: AnyJob[], env: Record<string, string> = {}): Promise<TestApplication> {
    const instance = await createTestApp(fixture, { env: { ...sqlite, ...env }, register: (app) => app.add(...jobs) })
    instance.clock.freeze()
    await instance.app.scope(() => queue.createTables())
    return instance
}

function work(instance: TestApplication, options: WorkerOptions = {}) {
    return instance.app.work({ stopWhenEmpty: true, watchdog: false, sleep: 5, ...options })
}

/** Runs `body` with the application, then closes it. */
async function withQueue(jobs: AnyJob[], body: (instance: TestApplication) => Promise<void>, env: Record<string, string> = {}) {
    const instance = await queueApp(jobs, env)
    try {
        await body(instance)
    } finally {
        await instance.app.close()
    }
}

const failedJobs = (instance: TestApplication) => instance.app.scope(() => queue.failed().all())
const size = (instance: TestApplication, name?: string) => instance.app.scope(() => queue.size(name))

describe('the worker', () => {
    test('runs a queued job once, in a job scope with its dispatcher context, then removes it', async () => {
        const team = contextKey<string>('worker-test.team')
        const runs: unknown[] = []
        const Ping = defineJob({
            name: 'ping',
            handle(payload: { n: number }, job) {
                runs.push({ payload, team: context.get(team), attempt: job.attempt, queue: job.queue, connection: job.connection })
            },
        })
        await withQueue([Ping], async (instance) => {
            const id = await instance.app.scope(async () => {
                context.set(team, 'blue')
                return Ping.dispatch({ n: 1 })
            })
            assert.equal(runs.length, 0, 'queued, not run')
            assert.equal(await size(instance), 1)
            const result = await work(instance)
            assert.deepEqual(result, { stop: 'empty', processed: 1 })
            assert.deepEqual(runs, [{ payload: { n: 1 }, team: 'blue', attempt: 1, queue: 'default', connection: 'database' }])
            assert.equal(await size(instance), 0)
            assert.match(id!, /^[0-9a-f-]{36}$/)
        })
    })

    test('retries a failing job with its backoff, then fails it for good: failed() once, recorded once', async () => {
        const attempts: number[] = []
        const hooks: string[] = []
        const Flaky = defineJob({
            name: 'flaky',
            tries: 3,
            backoff: ['10s', '1 minute'],
            handle(_payload: null, job) {
                attempts.push(job.attempt)
                throw new Error(`attempt ${job.attempt} failed`)
            },
            failed(_payload, error) {
                hooks.push((error as Error).message)
            },
        })
        await withQueue([Flaky], async (instance) => {
            const id = await instance.app.scope(() => Flaky.dispatch())
            await work(instance)
            assert.deepEqual(attempts, [1])
            instance.travel('9s')
            await work(instance)
            assert.deepEqual(attempts, [1], 'the first backoff is 10 seconds')
            instance.travel('1s')
            await work(instance)
            assert.deepEqual(attempts, [1, 2])
            instance.travel('59s')
            await work(instance)
            assert.deepEqual(attempts, [1, 2], 'the second backoff is a minute')
            instance.travel('1s')
            await work(instance)
            assert.deepEqual(attempts, [1, 2, 3])
            assert.deepEqual(hooks, ['attempt 3 failed'])
            const failed = await failedJobs(instance)
            assert.equal(failed.length, 1)
            assert.equal(failed[0]!.id, id)
            assert.equal(failed[0]!.name, 'flaky')
            assert.equal(failed[0]!.queue, 'default')
            assert.match(failed[0]!.exception, /Error: attempt 3 failed/)
            assert.equal(await size(instance), 0)
        })
    })

    test('maxExceptions fails a job after that many errors, though attempts are left', async () => {
        const attempts: number[] = []
        const Strict = defineJob({
            name: 'strict',
            tries: 10,
            maxExceptions: 2,
            handle(_payload: null, job) {
                attempts.push(job.attempt)
                if (job.attempt === 2) {
                    job.release()
                    return
                }
                throw new Error('no')
            },
        })
        await withQueue([Strict], async (instance) => {
            await instance.app.scope(() => Strict.dispatch())
            for (let round = 0; round < 5; round++) await work(instance)
            assert.deepEqual(attempts, [1, 2, 3], 'a release counts as an attempt, not as an error')
            assert.equal((await failedJobs(instance)).length, 1)
        })
    })

    test('retryUntil fails a job once its time since dispatch has passed', async () => {
        let runs = 0
        const Deadline = defineJob({
            name: 'deadline',
            tries: 100,
            backoff: '10 minutes',
            retryUntil: '30 minutes',
            handle() {
                runs++
                throw new Error('still down')
            },
        })
        await withQueue([Deadline], async (instance) => {
            await instance.app.scope(() => Deadline.dispatch())
            for (let round = 0; round < 6; round++) {
                await work(instance)
                instance.travel('10 minutes')
            }
            assert.equal(runs, 3, 'attempts at 0, 10 and 20 minutes; the one at 30 is too late')
            const [failed] = await failedJobs(instance)
            assert.match(failed!.exception, /still down|ran out of time/)
        })
    })

    test('job.fail() fails at once; job.release(delay) puts the job back for later', async () => {
        const seen: string[] = []
        const Picky = defineJob({
            name: 'picky',
            tries: 5,
            handle(payload: { mode: string }, job) {
                seen.push(`${payload.mode}:${job.attempt}`)
                if (payload.mode === 'fail') job.fail(new Error('not today'))
                else if (job.attempt === 1) job.release('5 minutes')
            },
            failed(payload) {
                seen.push(`failed:${payload.mode}`)
            },
        })
        await withQueue([Picky], async (instance) => {
            await instance.app.scope(async () => {
                await Picky.dispatch({ mode: 'fail' })
                await Picky.dispatch({ mode: 'release' })
            })
            await work(instance)
            instance.travel('5 minutes')
            await work(instance)
            assert.deepEqual(seen, ['fail:1', 'failed:fail', 'release:1', 'release:2'])
            const failed = await failedJobs(instance)
            assert.equal(failed.length, 1)
            assert.match(failed[0]!.exception, /not today/)
        })
    })

    test('a job this application does not know fails for good, naming the application version', async () => {
        const Gone = defineJob({ name: 'gone', handle() {} })
        await withQueue([], async (instance) => {
            await instance.app.scope(() =>
                db.table('jobs').insert({
                    queue: 'default',
                    payload: JSON.stringify({ id: 'x-1', name: Gone.name, payload: null }),
                    attempts: 0,
                    reserved_at: null,
                    available_at: 0,
                    created_at: 0,
                }),
            )
            await work(instance)
            const [failed] = await failedJobs(instance)
            assert.equal(failed!.id, 'x-1')
            assert.match(failed!.exception, /The job "gone" is not registered on the application running this worker \(version [^)]+\)/)
            assert.equal(await size(instance), 0)
        })
    })

    test('a job whose stored form cannot be read is recorded as failed, not dropped', async () => {
        await withQueue([], async (instance) => {
            await instance.app.scope(() =>
                db
                    .table('jobs')
                    .insert({ queue: 'default', payload: 'not json', attempts: 0, reserved_at: null, available_at: 0, created_at: 0 }),
            )
            await work(instance)
            const [failed] = await failedJobs(instance)
            assert.equal(failed!.envelope, 'not json')
            assert.match(failed!.exception, /A queued job could not be read/)
        })
    })

    test('a job back with no attempts left (its worker died) fails as attempted too many times', async () => {
        let runs = 0
        const Once = defineJob({
            name: 'once',
            handle() {
                runs++
            },
        })
        await withQueue([Once], async (instance) => {
            await instance.app.scope(async () => {
                await Once.dispatch()
                await db.table('jobs').all().update({ attempts: 1 })
            })
            await work(instance)
            assert.equal(runs, 0)
            const [failed] = await failedJobs(instance)
            assert.match(failed!.exception, /was reserved more than its one attempt allow/)
        })
    })

    test('queue:retry puts a failed job back, with its errors forgotten', async () => {
        let fixed = false
        const Fixable = defineJob({
            name: 'fixable',
            handle() {
                if (!fixed) throw new Error('broken')
            },
        })
        await withQueue([Fixable], async (instance) => {
            const id = await instance.app.scope(() => Fixable.dispatch())
            await work(instance)
            assert.equal((await failedJobs(instance)).length, 1)
            fixed = true
            const retried = await instance.command('queue:retry', [id!])
            assert.equal(retried.exitCode, 0, retried.output + retried.errorOutput)
            assert.equal((await failedJobs(instance)).length, 0)
            assert.equal(await size(instance), 1)
            await work(instance)
            assert.equal(await size(instance), 0)
            assert.equal((await failedJobs(instance)).length, 0)
        })
    })

    test('runs up to --concurrency jobs at once, and takes queues in the order given', async () => {
        const order: string[] = []
        let running = 0
        let most = 0
        const Slow = defineJob({
            name: 'slow',
            async handle(payload: { name: string }) {
                running++
                most = Math.max(most, running)
                order.push(payload.name)
                await wait(20)
                running--
            },
        })
        await withQueue([Slow], async (instance) => {
            await instance.app.scope(async () => {
                for (let index = 0; index < 4; index++) await Slow.dispatch({ name: `low-${index}` }).onQueue('low')
                for (let index = 0; index < 2; index++) await Slow.dispatch({ name: `high-${index}` }).onQueue('high')
            })
            const result = await work(instance, { queues: ['high', 'low'], concurrency: 3 })
            assert.equal(result.processed, 6)
            assert.equal(most, 3)
            assert.deepEqual(order.slice(0, 2), ['high-0', 'high-1'])
        })
    })

    test('--max-jobs stops after that many jobs; a paused queue is skipped until it continues', async () => {
        const ran: number[] = []
        const Count = defineJob({
            name: 'count',
            handle(payload: { n: number }) {
                ran.push(payload.n)
            },
        })
        await withQueue([Count], async (instance) => {
            await instance.app.scope(async () => {
                for (let n = 1; n <= 3; n++) await Count.dispatch({ n })
            })
            assert.deepEqual(await work(instance, { maxJobs: 2 }), { stop: 'max-jobs', processed: 2 })
            assert.deepEqual(ran, [1, 2])
            await instance.app.scope(() => queue.pause())
            assert.equal(await instance.app.scope(() => queue.isPaused()), true)
            assert.deepEqual(await work(instance), { stop: 'empty', processed: 0 })
            await instance.app.scope(() => queue.resume())
            await work(instance)
            assert.deepEqual(ran, [1, 2, 3])
        })
    })

    test('queue:restart stops a running worker after its current job', async () => {
        const ran: number[] = []
        const Step = defineJob({
            name: 'step',
            async handle(payload: { n: number }) {
                ran.push(payload.n)
                if (payload.n === 1) await queue.restart()
            },
        })
        await withQueue([Step], async (instance) => {
            await instance.app.scope(async () => {
                await Step.dispatch({ n: 1 })
                await Step.dispatch({ n: 2 })
            })
            const result = await work(instance, { stopWhenEmpty: false })
            assert.equal(result.stop, 'restart')
            assert.deepEqual(ran, [1])
            assert.equal(await size(instance), 1)
        })
    })

    test('a stop signal lets the job in flight finish, and takes no more', async () => {
        const stop = new AbortController()
        const ran: number[] = []
        const Long = defineJob({
            name: 'long',
            async handle(payload: { n: number }) {
                if (payload.n === 1) stop.abort()
                await wait(30)
                ran.push(payload.n)
            },
        })
        await withQueue([Long], async (instance) => {
            await instance.app.scope(async () => {
                await Long.dispatch({ n: 1 })
                await Long.dispatch({ n: 2 })
            })
            const result = await work(instance, { stopWhenEmpty: false, signal: stop.signal })
            assert.equal(result.stop, 'signal')
            assert.deepEqual(ran, [1])
            assert.equal(await size(instance), 1)
        })
    })

    test('past the shutdown timeout a job is interrupted through its signal and goes back without using an attempt', async () => {
        const stop = new AbortController()
        const seen: string[] = []
        const Stubborn = defineJob({
            name: 'stubborn',
            async handle(_payload: null, job) {
                seen.push(`attempt ${job.attempt}`)
                if (seen.length > 2) return
                stop.abort()
                await new Promise<void>((resolve) => job.signal.addEventListener('abort', () => resolve(), { once: true }))
                seen.push(`aborted: ${(job.signal.reason as Error).message}`)
                throw job.signal.reason
            },
        })
        await withQueue([Stubborn], async (instance) => {
            await instance.app.scope(() => Stubborn.dispatch())
            await work(instance, { stopWhenEmpty: false, signal: stop.signal, shutdownTimeout: 20 })
            assert.deepEqual(seen, ['attempt 1', 'aborted: The worker is stopping.'])
            assert.equal(await size(instance), 1, 'back on the queue')
            await work(instance)
            assert.deepEqual(seen.slice(2), ['attempt 1'], 'the interrupted attempt is not counted')
            assert.equal((await failedJobs(instance)).length, 0)
        })
    })

    test('at its timeout a job signal aborts, and the attempt is recorded as timed out', async () => {
        const Sleepy = defineJob({
            name: 'sleepy',
            timeout: '30ms',
            async handle(_payload: null, job) {
                await wait(5_000, undefined, { signal: job.signal })
            },
        })
        await withQueue([Sleepy], async (instance) => {
            await instance.app.scope(() => Sleepy.dispatch())
            await work(instance)
            const [failed] = await failedJobs(instance)
            assert.match(failed!.exception, /E_JOB_TIMEOUT|ran past its timeout of/)
        })
    })

    test('a job still running past its timeout and the grace is hung: the worker records it and exits with code 1', async () => {
        const exits: number[] = []
        let others = 0
        const Hang = defineJob({
            name: 'hang',
            timeout: '20ms',
            tries: 2,
            handle() {
                return new Promise<void>(() => {})
            },
        })
        const Quick = defineJob({
            name: 'quick',
            async handle() {
                await wait(5)
                others++
            },
        })
        await withQueue(
            [Hang, Quick],
            async (instance) => {
                await instance.app.scope(async () => {
                    await Hang.dispatch()
                    await Quick.dispatch()
                    await Quick.dispatch()
                })
                const result = await work(instance, { concurrency: 2, stopWhenEmpty: false, exit: (code) => exits.push(code) })
                assert.equal(result.stop, 'hung')
                assert.deepEqual(exits, [1])
                assert.ok(others >= 1, 'the other job in flight finished')
                const jobs = (await instance.app.scope(() => db.table('jobs').where('payload', 'like', '%"hang"%').get())) as {
                    reserved_at: unknown
                }[]
                assert.equal(jobs.length, 1, 'the hung job is back on the queue for its next attempt')
                assert.equal(jobs[0]!.reserved_at, null)
            },
            { QUEUE_TIMEOUT_GRACE: '30ms' },
        )
    })

    test('every attempt is traced on mimar:queue.job, with how it ended', async () => {
        const events: unknown[] = []
        const subscriber = {
            start() {},
            end() {},
            asyncStart() {},
            asyncEnd(event: { name: string; attempt: number; outcome?: string }) {
                events.push([event.name, event.attempt, event.outcome])
            },
            error() {},
        }
        const Traced = defineJob({
            name: 'traced',
            tries: 2,
            handle(_payload: null, job) {
                if (job.attempt === 1) throw new Error('first')
            },
        })
        queueJobChannel.subscribe(subscriber as never)
        try {
            await withQueue([Traced], async (instance) => {
                await instance.app.scope(() => Traced.dispatch())
                await work(instance)
                await work(instance)
            })
        } finally {
            queueJobChannel.unsubscribe(subscriber as never)
        }
        assert.deepEqual(events, [
            ['traced', 1, 'failed'],
            ['traced', 2, 'done'],
        ])
    })
})

describe('dispatching to the database queue', () => {
    const Queued = defineJob({ name: 'queued', handle(_payload: { n: number }) {} })

    test('inside a transaction the job is queued when it commits, and dropped when it rolls back', async () => {
        await withQueue([Queued], async (instance) => {
            await instance.app.scope(async () => {
                await db.transaction(async () => {
                    await Queued.dispatch({ n: 1 })
                    assert.equal(await db.table('jobs').count(), 0, 'held until the commit')
                })
                assert.equal(await db.table('jobs').count(), 1)
                await assert.rejects(
                    db.transaction(async () => {
                        await Queued.dispatch({ n: 2 })
                        throw new Error('roll back')
                    }),
                    /roll back/,
                )
                assert.equal(await db.table('jobs').count(), 1, 'dropped with the rollback')
            })
        })
    })

    test('.beforeCommit() queues at once, inside the transaction', async () => {
        await withQueue([Queued], async (instance) => {
            await instance.app.scope(async () => {
                await db.transaction(async () => {
                    await Queued.dispatch({ n: 1 }).beforeCommit()
                    assert.equal(await db.table('jobs').count(), 1)
                })
            })
        })
    })

    test('a unique job is skipped while one like it is queued, and can be queued again once it ran', async () => {
        const Sync = defineJob({
            name: 'sync-account',
            uniqueFor: '1 hour',
            uniqueBy: (payload) => payload.account,
            handle(_payload: { account: number }) {},
        })
        await withQueue([Sync], async (instance) => {
            await instance.app.scope(async () => {
                assert.notEqual(await Sync.dispatch({ account: 1 }), null)
                assert.equal(await Sync.dispatch({ account: 1 }), null)
                assert.notEqual(await Sync.dispatch({ account: 2 }), null)
            })
            assert.equal(await size(instance), 2)
            await work(instance)
            assert.notEqual(await instance.app.scope(() => Sync.dispatch({ account: 1 })), null)
        })
    })

    test('a job larger than 16 MB when stored is refused at its dispatch, naming it and its size, and nothing is queued', async () => {
        const runs: number[] = []
        const Export = defineJob({
            name: 'reports.export',
            handle(payload: { rows: string }) {
                runs.push(payload.rows.length)
            },
        })
        await withQueue([Export, Queued], async (instance) => {
            const rows = 'x'.repeat(16 * 1024 * 1024)
            await instance.app.scope(async () => {
                await assert.rejects(async () => await Export.dispatch({ rows }), {
                    code: 'E_JOB_TOO_LARGE',
                    message:
                        'The job "reports.export" would be stored as 16.1 MB, more than the 16 MB a queued job may take. Pass ids in its payload and load the records inside the job, rather than the records themselves.',
                })
                // Inside a transaction too: at the call, not when it commits.
                await db.transaction(async () => {
                    await assert.rejects(async () => await Export.dispatch({ rows }), { code: 'E_JOB_TOO_LARGE' })
                })
                await assert.rejects(async () => await queue.chain([Export.with({ rows }), Queued.with({ n: 1 })]).dispatch(), {
                    code: 'E_JOB_TOO_LARGE',
                })
                await assert.rejects(queue.bulk([Queued.with({ n: 1 }), Export.with({ rows })]), { code: 'E_JOB_TOO_LARGE' })
                await assert.rejects(async () => await queue.batch([Queued.with({ n: 2 }), Export.with({ rows })]).dispatch(), {
                    code: 'E_JOB_TOO_LARGE',
                })
                assert.equal(await db.table('job_batches').count(), 0, 'no batch is recorded')
                // Counted in UTF-8 bytes: 6 MB of characters, each three bytes, is 18 MB stored.
                await assert.rejects(async () => await Export.dispatch({ rows: '\u20ac'.repeat(6 * 1024 * 1024) }), {
                    code: 'E_JOB_TOO_LARGE',
                    message: /^The job "reports\.export" would be stored as 18\.1 MB,/,
                })
            })
            assert.equal(await size(instance), 0)
            await instance.app.scope(() => Export.dispatch({ rows: 'x'.repeat(15 * 1024 * 1024) }))
            assert.equal((await work(instance)).processed, 1)
            assert.deepEqual(runs, [15 * 1024 * 1024])
        })
    })

    test('a refused unique job leaves its lock free', async () => {
        const Sync = defineJob({
            name: 'sync-account',
            uniqueFor: '1 hour',
            uniqueBy: (payload) => payload.account,
            handle(_payload: { account: number; notes?: string }) {},
        })
        await withQueue([Sync], async (instance) => {
            await instance.app.scope(async () => {
                await assert.rejects(async () => await Sync.dispatch({ account: 1, notes: 'x'.repeat(16 * 1024 * 1024) }), {
                    code: 'E_JOB_TOO_LARGE',
                })
                assert.notEqual(await Sync.dispatch({ account: 1 }), null)
            })
        })
    })

    test("a worker frees only the lock its job's own payload takes, whatever the stored job names", async () => {
        const Sync = defineJob({
            name: 'sync-account',
            uniqueFor: '1 hour',
            uniqueBy: (payload) => payload.account,
            handle(_payload: { account: number }) {},
        })
        await withQueue([Sync], async (instance) => {
            const manager = instance.app.resolve(QueueManager)
            await instance.app.scope(() => Sync.dispatch({ account: 1 }).delay('1 hour'))
            const stored = decodeEnvelope(String((await instance.app.scope(() => db.table('jobs').first()))!.payload))
            assert.equal(stored.unique?.key, 'mimar:queue:unique:sync-account:1')
            // A job written to the store by hand, naming the first job's lock for another account.
            const forged = { ...stored, id: 'forged', payload: { account: 2 }, unique: stored.unique! }
            await instance.app.scope(() => manager.driver('database').push('default', encodeEnvelope(forged), 0))
            assert.equal((await work(instance)).processed, 1)
            assert.equal(await instance.app.scope(() => Sync.dispatch({ account: 1 })), null, 'the first lock is still held')
            instance.travel('1 hour')
            assert.equal((await work(instance)).processed, 1)
            assert.notEqual(await instance.app.scope(() => Sync.dispatch({ account: 1 })), null, 'freed when its own job ran')
        })
    })

    test('a delay holds the job until its time', async () => {
        await withQueue([Queued], async (instance) => {
            await instance.app.scope(() => Queued.dispatch({ n: 1 }).delay('10 minutes'))
            assert.equal((await work(instance)).processed, 0)
            instance.travel('10 minutes')
            assert.equal((await work(instance)).processed, 1)
        })
    })
})

describe('job middleware', () => {
    test('withoutOverlapping() runs one job per key at a time and releases the other', async () => {
        const log: string[] = []
        const Exclusive = defineJob({
            name: 'exclusive',
            tries: 3,
            middleware: [withoutOverlapping((payload: { user: number }) => payload.user, { releaseAfter: '1 minute' })],
            async handle(payload: { user: number; n: number }) {
                log.push(`start ${payload.user}:${payload.n}`)
                await wait(20)
                log.push(`end ${payload.user}:${payload.n}`)
            },
        })
        await withQueue([Exclusive], async (instance) => {
            await instance.app.scope(async () => {
                await Exclusive.dispatch({ user: 1, n: 1 })
                await Exclusive.dispatch({ user: 1, n: 2 })
                await Exclusive.dispatch({ user: 2, n: 3 })
            })
            await work(instance, { concurrency: 3 })
            assert.deepEqual(log.filter((line) => line.startsWith('start')).sort(), ['start 1:1', 'start 2:3'])
            instance.travel('1 minute')
            await work(instance)
            assert.ok(log.includes('end 1:2'))
        })
    })

    test('rateLimited() releases a job over the limit until an attempt is free', async () => {
        let calls = 0
        const Call = defineJob({
            name: 'call-api',
            tries: 5,
            middleware: [rateLimited('api', { perMinute: 2 })],
            handle() {
                calls++
            },
        })
        await withQueue([Call], async (instance) => {
            await instance.app.scope(async () => {
                for (let n = 0; n < 3; n++) await Call.dispatch()
            })
            await work(instance)
            assert.equal(calls, 2)
            assert.equal(await size(instance), 1)
            instance.travel('30s')
            await work(instance)
            assert.equal(calls, 3)
        })
    })

    test('throttlesExceptions() stops running a job for a while after repeated errors, and a success forgets them', async () => {
        let down = true
        const runs: number[] = []
        const Remote = defineJob({
            name: 'remote',
            tries: 20,
            middleware: [throttlesExceptions(2, '5 minutes')],
            handle(_payload: null, job) {
                runs.push(job.attempt)
                if (down) throw new Error('service down')
            },
        })
        await withQueue([Remote], async (instance) => {
            await instance.app.scope(() => Remote.dispatch())
            await work(instance)
            await work(instance)
            assert.deepEqual(runs, [1, 2])
            await work(instance)
            assert.deepEqual(runs, [1, 2], 'throttled: released without running')
            instance.travel('5 minutes')
            down = false
            await work(instance)
            assert.equal(runs.length, 3)
            assert.equal(await size(instance), 0)
        })
    })
})
