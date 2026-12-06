// The redis queue driver against a real server: the conformance suite, the blocking pop, and an application whose
// QUEUE_CONNECTION is redis dispatching jobs that a worker runs. Runs when TEST_DATABASES names redis (`pnpm test:db`),
// against TEST_REDIS_URL (by default CI's Redis service).
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, describe, test } from 'node:test'
import { defineJob, queue, RedisQueueDriver } from 'mimarjs/queue'
import { RedisManager, redis } from 'mimarjs/redis'
import { createTestApp, type TestApplication } from 'mimarjs/testing'
import { testQueueDriver } from 'mimarjs/testing/conformance'
import { TestClock } from 'mimarjs/time'
import { app as fixture } from '../fixtures/app/bootstrap.ts'

const databases = new Set((process.env.TEST_DATABASES ?? 'sqlite').split(',').map((name) => name.trim()))
const url = process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:56379'
const prefix = `mimar-test-queues-${randomUUID().slice(0, 8)}:`

describe('the redis queue driver', { skip: !databases.has('redis') && 'TEST_DATABASES does not name redis' }, () => {
    let instance: TestApplication
    const client = () => instance.resolve(RedisManager).connection()

    before(async () => {
        instance = await createTestApp(fixture, { env: { LOG_CHANNEL: 'null', REDIS_URL: url } })
    })
    after(async () => {
        await instance.app.scope(async () => {
            const keys = await redis.connection().keys(`${prefix}*`)
            if (keys.length > 0) await redis.connection().del(keys)
        })
        await instance.app.close()
    })

    testQueueDriver(
        'redis',
        (context) =>
            new RedisQueueDriver({ client: () => context.redis('default'), prefix, clock: context.clock, retryAfter: context.retryAfter }),
        { redis: () => client() },
    )

    test('a worker with nothing to run waits on Redis until a job is pushed, and stops waiting when it stops', async () => {
        const clock = new TestClock()
        const name = `blocking-${randomUUID()}`
        const make = () => new RedisQueueDriver({ client, prefix, clock, retryAfter: 90_000, blockFor: 5_000 })
        const [waiting, pusher] = [make(), make()]
        try {
            assert.deepEqual(await waiting.pop([name], 1), [], 'without wait, it returns at once')
            const started = performance.now()
            setTimeout(() => void pusher.push(name, 'arrived', 0), 200)
            const [job] = await waiting.pop([name], 1, { wait: true })
            assert.equal(job!.envelope, 'arrived')
            assert.ok(performance.now() - started < 3_000)
            await waiting.ack(job!)

            const stop = new AbortController()
            setTimeout(() => stop.abort(), 100)
            const before = performance.now()
            assert.deepEqual(await waiting.pop([name], 1, { wait: true, signal: stop.signal }), [])
            assert.ok(performance.now() - before < 2_000, 'stopped waiting when the signal aborted')
            await pusher.push(name, 'after', 0)
            assert.equal((await waiting.pop([name], 1, { wait: true }))[0]!.envelope, 'after', 'a new connection blocks next time')
        } finally {
            await waiting.close()
            await pusher.close()
        }
    })

    test('QUEUE_CONNECTION=redis: dispatched jobs wait in Redis under the application prefix until a worker runs them', async () => {
        const ran: number[] = []
        const Count = defineJob({
            name: 'count',
            handle(payload: { n: number }) {
                ran.push(payload.n)
            },
        })
        const shop = await createTestApp(fixture, {
            env: { LOG_CHANNEL: 'null', REDIS_URL: url, QUEUE_CONNECTION: 'redis', CACHE_STORE: 'memory', APP_NAME: 'Redis Queue Shop' },
            register: (app) => app.add(Count),
        })
        try {
            await shop.app.scope(async () => {
                await queue.clear()
                await Count.dispatch({ n: 1 })
                await Count.dispatch({ n: 2 }).delay('10 minutes')
                assert.equal(await queue.size(), 2)
                assert.equal(await redis.connection().lLen('redis-queue-shop-queues:default'), 1)
            })
            const result = await shop.app.work({ stopWhenEmpty: true, watchdog: false })
            assert.equal(result.processed, 1)
            assert.deepEqual(ran, [1])
            shop.travel('10 minutes')
            await shop.app.work({ stopWhenEmpty: true, watchdog: false })
            assert.deepEqual(ran, [1, 2])
            assert.equal(await shop.app.scope(() => queue.size()), 0)
        } finally {
            await shop.app.close()
        }
    })
})
