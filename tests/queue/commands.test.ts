// The queue commands, on the database queue in an in-memory SQLite database, and the queue's startup checks.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { StartupError } from 'mimar'
import { schema } from 'mimar/schema'
import { type AnyJob, defineJob, queue } from 'mimar/queue'
import { createTestApp, type TestApplication } from 'mimar/testing'
import { app as fixture } from '../fixtures/app/bootstrap.ts'

const sqlite = {
    LOG_CHANNEL: 'null',
    QUEUE_CONNECTION: 'database',
    DB_CONNECTION: 'sqlite',
    DB_DATABASE: ':memory:',
    CACHE_STORE: 'memory',
}

async function withQueue(jobs: AnyJob[], body: (instance: TestApplication) => Promise<void>) {
    const instance = await createTestApp(fixture, { env: sqlite, register: (app) => app.add(...jobs) })
    instance.clock.freeze()
    try {
        await instance.app.scope(() => queue.createTables())
        await body(instance)
    } finally {
        await instance.app.close()
    }
}

const Broken = defineJob({
    name: 'broken',
    handle(_payload: { n: number }) {
        throw new Error('it broke')
    },
})
const Fine = defineJob({ name: 'fine', handle(_payload: { n: number }) {} })

describe('queue commands', () => {
    test('queue:work works the queue and says why it stopped; on the sync connection it refuses', async () => {
        await withQueue([Fine], async (instance) => {
            await instance.app.scope(() => Fine.dispatch({ n: 1 }).onQueue('high'))
            const result = await instance.command('queue:work', ['--queue=high,default', '--stop-when-empty', '--sleep=0'])
            assert.equal(result.exitCode, 0, result.errorOutput)
            assert.match(result.output, /Working the queues "high", "default" on the database connection/)
            assert.match(result.output, /fine \S+ running \(attempt 1\)/)
            assert.match(result.output, /fine \S+ done in \d+ ms/)
            assert.match(result.output, /The worker stopped: the queues are empty\./)
            const sync = await instance.command('queue:work', ['sync'])
            assert.equal(sync.exitCode, 1)
            assert.match(sync.errorOutput, /The queue connection "sync" is sync: its jobs run when they are dispatched/)
        })
    })

    test('queue:failed lists failed jobs; queue:retry, queue:forget, queue:flush and queue:prune-failed manage them', async () => {
        await withQueue([Broken], async (instance) => {
            const ids = await instance.app.scope(async () => [
                await Broken.dispatch({ n: 1 }),
                await Broken.dispatch({ n: 2 }),
                await Broken.dispatch({ n: 3 }),
            ])
            await instance.app.work({ stopWhenEmpty: true, watchdog: false })
            const listed = await instance.command('queue:failed')
            assert.match(listed.output, /ID\s+Job\s+Connection\s+Queue\s+Failed at\s+Error/)
            for (const id of ids) assert.match(listed.output, new RegExp(`${id}\\s+broken\\s+database\\s+default`))
            assert.match(listed.output, /Error: it broke/)
            const json = JSON.parse((await instance.command('queue:failed', ['--json'])).output) as { id: string; name: string }[]
            assert.equal(json.length, 3)
            assert.equal(json[0]!.name, 'broken')

            const forgot = await instance.command('queue:forget', [ids[0]!])
            assert.match(forgot.output, new RegExp(`Forgot the failed job ${ids[0]}`))
            assert.equal((await instance.command('queue:forget', [ids[0]!])).exitCode, 1)

            const retried = await instance.command('queue:retry', [ids[1]!])
            assert.match(retried.output, new RegExp(`Queued the failed job ${ids[1]} again`))
            assert.equal(await instance.app.scope(() => queue.size()), 1)
            const missing = await instance.command('queue:retry', ['nope'])
            assert.equal(missing.exitCode, 1)
            assert.match(missing.errorOutput, /There is no failed job nope/)

            instance.travel('25 hours')
            await instance.app.work({ stopWhenEmpty: true, watchdog: false })
            const pruned = await instance.command('queue:prune-failed', ['--hours=24'])
            assert.match(pruned.output, /Deleted 1 failed job record older than 24 hours\./)
            const flushed = await instance.command('queue:flush')
            assert.match(flushed.output, /Deleted 1 failed job record\./)
            assert.match((await instance.command('queue:failed')).output, /No job has failed\./)
        })
    })

    test('queue:retry all queues every failed job again', async () => {
        await withQueue([Broken], async (instance) => {
            await instance.app.scope(async () => {
                await Broken.dispatch({ n: 1 })
                await Broken.dispatch({ n: 2 })
            })
            await instance.app.work({ stopWhenEmpty: true, watchdog: false })
            const result = await instance.command('queue:retry', ['all'])
            assert.equal(result.exitCode, 0)
            assert.equal(await instance.app.scope(() => queue.size()), 2)
            assert.equal((await instance.app.scope(() => queue.failed().all())).length, 0)
        })
    })

    test('queue:pause and queue:continue, queue:monitor, queue:clear and queue:restart', async () => {
        await withQueue([Fine], async (instance) => {
            await instance.app.scope(async () => {
                await Fine.dispatch({ n: 1 })
                await Fine.dispatch({ n: 2 }).onQueue('mail')
            })
            const paused = await instance.command('queue:pause', ['mail'])
            assert.match(paused.output, /Paused the queue "mail" on the database connection\./)
            assert.match(paused.errorOutput, /CACHE_STORE is "memory", which each process keeps to itself/)
            const monitor = JSON.parse((await instance.command('queue:monitor', ['default,mail,database:other', '--json'])).output)
            assert.deepEqual(monitor, [
                { connection: 'database', queue: 'default', size: 1, paused: false },
                { connection: 'database', queue: 'mail', size: 1, paused: true },
                { connection: 'database', queue: 'other', size: 0, paused: false },
            ])
            assert.match((await instance.command('queue:monitor', ['mail'])).output, /database\s+mail\s+1\s+paused/)
            assert.match((await instance.command('queue:continue', ['mail'])).output, /Workers take jobs from the queue "mail"/)
            assert.equal(await instance.app.scope(() => queue.isPaused('mail')), false)
            const cleared = await instance.command('queue:clear', ['mail'])
            assert.match(cleared.output, /Deleted 1 job from the queue "mail" on the database connection\./)
            assert.equal(await instance.app.scope(() => queue.size('mail')), 0)
            assert.equal(await instance.app.scope(() => queue.size()), 1)
            const restarted = await instance.command('queue:restart')
            assert.match(restarted.output, /Workers will stop after their current jobs\./)
        })
    })

    test('queue.createTables() makes the jobs, failed_jobs and job_batches tables', async () => {
        await withQueue([], async (instance) => {
            await instance.app.scope(async () => {
                const columns = async (table: string) => (await schema.columns(table)).map((column) => column.name).sort()
                assert.deepEqual(await columns('jobs'), ['attempts', 'available_at', 'created_at', 'id', 'payload', 'queue', 'reserved_at'])
                assert.deepEqual(await columns('failed_jobs'), ['connection', 'exception', 'failed_at', 'id', 'payload', 'queue', 'uuid'])
                assert.ok((await columns('job_batches')).includes('pending_jobs'))
            })
        })
    })
})

describe('queue startup checks', () => {
    async function problems(env: Record<string, string>, jobs: AnyJob[] = []): Promise<string> {
        try {
            const instance = await createTestApp(fixture, { env: { ...sqlite, ...env }, register: (app) => app.add(...jobs) })
            await instance.app.close()
            return ''
        } catch (error) {
            assert.ok(error instanceof StartupError, String(error))
            return error.message
        }
    }

    test('an unknown connection or driver stops the boot', async () => {
        assert.match(
            await problems({ QUEUE_CONNECTION: 'rabbit' }),
            /QUEUE_CONNECTION is "rabbit", which is not a queue connection\. Use one of: sync, database, redis, sqs, null\./,
        )
    })

    test('a redis or sqs connection in use must be configured; one nobody uses is not checked', async () => {
        assert.match(
            await problems({ QUEUE_CONNECTION: 'sqs' }),
            /The queue connection "sqs" uses SQS, but SQS_PREFIX is not set\. Set it to the URL of your account's queues/,
        )
        assert.match(
            await problems({ QUEUE_CONNECTION: 'sqs', SQS_PREFIX: 'https://sqs.eu-west-1.amazonaws.com/123456789012' }),
            /AWS_ACCESS_KEY_ID or AWS_SECRET_ACCESS_KEY is not set/,
        )
        assert.match(
            await problems({ QUEUE_CONNECTION: 'redis', REDIS_QUEUE_CONNECTION: 'jobs' }),
            /The queue connection "redis" uses the Redis connection "jobs" \(REDIS_QUEUE_CONNECTION\), which is not configured\. Use one of: default, cache\./,
        )
        const OnSqs = defineJob({ name: 'on-sqs', connection: 'sqs', handle() {} })
        assert.match(await problems({}, [OnSqs]), /SQS_PREFIX is not set/)
        assert.equal(await problems({}), '')
    })

    test('a job that may outlive QUEUE_RETRY_AFTER stops the boot, unless it runs on the sync connection', async () => {
        const Long = defineJob({ name: 'long', timeout: '2 minutes', handle() {} })
        assert.match(
            await problems({}, [Long]),
            /The job "long" may run for 2 minutes \(its timeout\) plus 10 seconds \(QUEUE_TIMEOUT_GRACE\), but QUEUE_RETRY_AFTER is 1 minute 30 seconds: a worker would take it for lost while it runs and start it again\. Set QUEUE_RETRY_AFTER above 2 minutes 10 seconds, or lower the job's timeout\./,
        )
        assert.equal(await problems({ QUEUE_RETRY_AFTER: '3 minutes' }, [Long]), '')
        assert.equal(await problems({ QUEUE_CONNECTION: 'sync' }, [Long]), '')
    })

    test('two jobs with one name stop the boot', async () => {
        const first = defineJob({ name: 'twin', handle() {} })
        const second = defineJob({ name: 'twin', handle() {} })
        assert.match(await problems({}, [first, second]), /Two jobs are named "twin":\n\s+app\.add\(\)\n\s+app\.add\(\)/)
    })
})
