// The health route's checks: each built-in check passing and failing, checks of your own, timeouts, the second the
// result is reused for, and the log line each failure writes.
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { describe, test } from 'node:test'
import { db } from 'mimarjs/db'
import { check, type HealthCheck } from 'mimarjs/health'
import { log } from 'mimarjs/log'
import { defineJob, queue } from 'mimarjs/queue'
import { createTestApp, type TestApplication } from 'mimarjs/testing'
import { setup } from '../fixtures/app/bootstrap.ts'

const Ping = defineJob({ name: 'health.ping', handle() {} })

const databases = new Set((process.env.TEST_DATABASES ?? 'sqlite').split(',').map((name) => name.trim()))
const redisUrl = process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:56379'

/** An application whose health route runs `checks`, on an in-memory database unless `env` says otherwise. */
async function healthApp(checks: readonly HealthCheck[], env: Record<string, string> = {}): Promise<TestApplication> {
    const application = setup.withRouting((routing) => void routing.health('/up', checks)).create()
    return createTestApp(application, {
        env: { LOG_CHANNEL: 'null', DB_CONNECTION: 'sqlite', DB_DATABASE: ':memory:', ...env },
        register: (registrar) => registrar.add(Ping),
    })
}

/** The status and body of /up, with the log records its checks wrote. */
async function probe(app: TestApplication) {
    const logs = await app.app.scope(async () => log.fake())
    const response = await app.get('/up')
    return { status: response.status, body: response.json<{ status: string; failed?: string[] }>(), logs }
}

async function within(checks: readonly HealthCheck[], env: Record<string, string>, work: (app: TestApplication) => Promise<void>) {
    const app = await healthApp(checks, env)
    try {
        await work(app)
    } finally {
        await app.app.close()
    }
}

describe('the built-in checks', () => {
    test('check.database() runs a query on the default connection, or on the one named', async () => {
        await within([check.database(), check.database({ connection: 'default' })], {}, async (app) => {
            const { status, body } = await probe(app)
            assert.equal(status, 200)
            assert.deepEqual(body, { status: 'up' })
        })
        // A folder is no database file, on any platform (the driver makes missing folders, so a missing path would work).
        await within([check.database()], { DB_DATABASE: import.meta.dirname }, async (app) => {
            const { status, body, logs } = await probe(app)
            assert.equal(status, 503)
            assert.deepEqual(body, { status: 'down', failed: ['database'] })
            assert.equal(logs.records.find((record) => record.level === 'error')?.context.healthCheck, 'database')
        })
    })

    test('check.cache() stores a value, reads it back and forgets it', async () => {
        await within([check.cache(), check.cache({ store: 'file' })], { CACHE_STORE: 'memory' }, async (app) => {
            assert.deepEqual((await probe(app)).body, { status: 'up' })
        })
        await within([check.cache({ store: 'null' })], {}, async (app) => {
            const { body, logs } = await probe(app)
            assert.deepEqual(body, { status: 'down', failed: ['cache:null'] })
            logs.assertLogged('error', 'The cache store "null" did not give back the value it was given.')
        })
    })

    test('check.queue() reads the size of a queue, and fails past maxSize or when the queue cannot be read', async () => {
        const checks = [check.queue({ maxSize: 1 }), check.queue({ queue: 'emails' })]
        await within(checks, { QUEUE_CONNECTION: 'database' }, async (app) => {
            await app.app.scope(() => queue.createTables())
            assert.deepEqual((await probe(app)).body, { status: 'up' })
            await app.app.scope(async () => {
                await Ping.dispatch({})
                await Ping.dispatch({})
            })
            app.travel('1s')
            const { body, logs } = await probe(app)
            assert.deepEqual(body, { status: 'down', failed: ['queue'] })
            logs.assertLogged('error', 'The queue holds 2 jobs, more than 1.')
        })
        await within([check.queue()], { QUEUE_CONNECTION: 'database' }, async (app) => {
            assert.deepEqual((await probe(app)).body, { status: 'down', failed: ['queue'] }, 'no jobs table')
        })
    })

    test('check.redis() fails when Redis does not answer in time', async () => {
        await within([check.redis({ timeout: '200ms' })], { REDIS_URL: 'redis://127.0.0.1:1' }, async (app) => {
            const { body, logs } = await probe(app)
            assert.deepEqual(body, { status: 'down', failed: ['redis'] })
            assert.ok(logs.records.some((record) => record.context.healthCheck === 'redis'))
        })
    })

    test('check.redis() sends PING', { skip: !databases.has('redis') && 'TEST_DATABASES does not name redis' }, async () => {
        await within([check.redis(), check.redis({ connection: 'cache' })], { REDIS_URL: redisUrl }, async (app) => {
            assert.deepEqual((await probe(app)).body, { status: 'up' })
        })
    })

    test('each check is named for what it checks, unless given a name', () => {
        assert.deepEqual(
            [
                check.database(),
                check.database({ connection: 'analytics' }),
                check.cache({ store: 'redis' }),
                check.queue({ connection: 'redis', queue: 'emails' }),
                check.redis({ connection: 'cache' }),
                check.database({ name: 'primary' }),
            ].map((item) => item.name),
            ['database', 'database:analytics', 'cache:redis', 'queue:redis/emails', 'redis:cache', 'primary'],
        )
        assert.equal(check.database({ timeout: '5s' }).timeout, 5000)
        assert.equal(check.database().timeout, undefined)
    })
})

describe('checks of your own', () => {
    test('fail when they throw or return false, and pass otherwise', async () => {
        const checks = [
            check('billing', () => {
                throw new Error('the gateway is down')
            }),
            check('disk', async () => false),
            check('search', async () => true),
            check('mailer', () => undefined),
        ]
        await within(checks, {}, async (app) => {
            const { status, body, logs } = await probe(app)
            assert.equal(status, 503)
            assert.deepEqual(body, { status: 'down', failed: ['billing', 'disk'] })
            logs.assertLogged('error', 'the gateway is down')
            logs.assertLogged('error', 'The health check "disk" returned false.')
        })
    })

    test('need a name and a function', () => {
        assert.throws(() => check('', () => true), /check\(\) needs a name and a function/)
        assert.throws(() => check('billing', 'ping' as never), /check\(\) needs a name and a function/)
    })

    test('run in the application, so they can resolve its services and query its database', async () => {
        await within([check('tables', async () => (await db.table('sqlite_master').count()) >= 0)], {}, async (app) => {
            assert.deepEqual((await probe(app)).body, { status: 'up' })
        })
    })
})

describe('timeouts', () => {
    test('a check that does not finish within its timeout fails, and its signal is aborted', async () => {
        let aborted: AbortSignal | null = null
        const slow = check(
            'slow',
            (signal) =>
                new Promise((resolve) => {
                    aborted = signal
                    signal.addEventListener('abort', resolve)
                }),
            { timeout: '50ms' },
        )
        await within([slow, check('quick', () => true)], {}, async (app) => {
            const started = performance.now()
            const { body, logs } = await probe(app)
            assert.deepEqual(body, { status: 'down', failed: ['slow'] })
            assert.ok(performance.now() - started < 1000, 'the route answers at the timeout')
            assert.equal((aborted as AbortSignal | null)?.aborted, true)
            logs.assertLogged('error', 'The health check "slow" did not finish within 50 ms.')
        })
    })

    test('the checks run concurrently, each within its own timeout', async () => {
        const wait = (name: string) => check(name, () => delay(100), { timeout: '1s' })
        await within([wait('a'), wait('b'), wait('c')], {}, async (app) => {
            const started = performance.now()
            assert.deepEqual((await probe(app)).body, { status: 'up' })
            assert.ok(performance.now() - started < 290, 'three checks of 100 ms take about 100 ms')
        })
    })
})

describe('the result is reused for a second', () => {
    test('probes within a second of the last run, and those that arrive while it runs, share it', async () => {
        let runs = 0
        let healthy = true
        const counted = check('counted', async () => {
            runs++
            await delay(20)
            if (!healthy) throw new Error('unwell')
        })
        await within([counted], {}, async (app) => {
            const [first, second] = await Promise.all([app.get('/up'), app.get('/up')])
            assert.equal(first.status, 200)
            assert.equal(second.status, 200)
            assert.equal(runs, 1, 'concurrent probes share one run')
            healthy = false
            app.travel('900ms')
            assert.equal((await app.get('/up')).status, 200)
            assert.equal(runs, 1, 'a probe within a second reuses the result')
            app.travel('100ms')
            const { status, body } = await probe(app)
            assert.equal(status, 503)
            assert.deepEqual(body, { status: 'down', failed: ['counted'] })
            assert.equal(runs, 2, 'a second later, the checks run again')
        })
    })

    test('without checks, the route answers 200 at once', async () => {
        await within([], {}, async (app) => {
            const response = await app.get('/up')
            response.assertOk()
            assert.deepEqual(response.json(), { status: 'up' })
            assert.equal(response.headers.get('cache-control'), 'no-store')
        })
    })
})
