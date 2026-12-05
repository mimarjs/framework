// The queue driver conformance suite: every driver, built-in or custom, passes the same tests. Pausing is not the
// driver's: the queue manager keeps it in the cache, for every driver alike.
//
// A driver over a service that keeps its own time (SQS) runs with `realTime`: the suite waits instead of moving the
// test clock, with short delays, and skips the checks that need a clock it controls to the millisecond.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { describe, test as nodeTest } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Cache } from '../../cache/index.ts'
import type { QueueConnectionConfig } from '../../config/index.ts'
import type { DatabaseConnection } from '../../db/index.ts'
import type { QueueDriver, QueueDriverFactory, ReservedJob } from '../../queue/index.ts'
import type { RedisClient } from '../../redis/index.ts'
import { TestClock } from '../../time/index.ts'

export interface QueueConformanceOptions {
    /**
     * Runs each test inside a unit of work of an application, for a driver that needs one (the database driver:
     * `{ scope: (work) => app.scope(work) }`).
     */
    scope?: (work: () => Promise<void>) => Promise<void>
    /** The connection configuration the driver's context holds. */
    config?: Partial<QueueConnectionConfig>
    /** The database connections the driver's context gives, for a driver that keeps its jobs in a database. */
    database?: (name: string | null) => DatabaseConnection
    /** The Redis connections the driver's context gives, for a driver that keeps its jobs in Redis. */
    redis?: (name: string) => RedisClient
    /** The cache the driver's context gives. */
    cache?: () => Cache
    /** The driver's service keeps its own time: wait for delays instead of moving the clock. */
    realTime?: boolean
    /** Jobs of one queue may come out in any order. Earlier queues still go first. */
    unordered?: boolean
    /** clear() removes the reserved jobs too (SQS purges a whole queue). */
    clearRemovesReserved?: boolean
}

/** Delays the suite uses, in milliseconds: long under a test clock, short when the service keeps its own time. */
function timings(realTime: boolean) {
    return realTime ? { retryAfter: 2_000, delay: 2_000, settle: 1_500 } : { retryAfter: 90_000, delay: 60_000, settle: 0 }
}

function missing(what: string): never {
    throw new Error(`This conformance run gave no ${what}.`)
}

/** Runs the queue driver conformance suite: `testQueueDriver('rabbitmq', (context) => new RabbitQueueDriver(…))`. */
export function testQueueDriver(name: string, factory: QueueDriverFactory, options: QueueConformanceOptions = {}): void {
    const around = options.scope ?? ((work: () => Promise<void>) => work())
    const test = (title: string, body: () => Promise<void>) => nodeTest(title, () => around(body))

    const realTime = options.realTime === true
    const { retryAfter, delay, settle } = timings(realTime)

    describe(`queue driver: ${name}`, () => {
        /**
         * Drivers on a new clock, with queue names of their own so tests on shared storage never see each other's jobs.
         * Each `open()` stands for another worker process on the same storage. `pass(ms)` lets time pass: it moves the
         * test clock, or waits when the service keeps its own time.
         */
        const build = () => {
            const clock = new TestClock()
            if (!realTime) clock.freeze()
            const suffix = randomBytes(6).toString('hex')
            const queue = (base = 'default') => `${base}-${suffix}`
            const drivers: QueueDriver[] = []
            const open = () => {
                const driver = factory({
                    name,
                    config: { driver: name, queue: 'default', ...options.config },
                    clock,
                    retryAfter,
                    database: options.database ?? (() => missing('database')),
                    redis: options.redis ?? (() => missing('Redis connection')),
                    cache: options.cache ?? (() => missing('cache')),
                })
                drivers.push(driver)
                return driver
            }
            const close = async () => {
                await Promise.all(drivers.splice(0).map((driver) => driver.close?.()))
            }
            const pass = async (ms: number) => {
                if (realTime) await sleep(ms)
                else clock.travel(`${ms}ms`)
            }
            return { clock, queue, open, close, pass }
        }
        const envelopes = (jobs: readonly ReservedJob[]) => jobs.map((job) => job.envelope)

        test('a pushed job is reserved once, with its envelope and attempt 1, then acknowledged away', async () => {
            const { queue, open, close } = build()
            const driver = open()
            await driver.push(queue(), '{"id":"a","text":"héllo 👋"}', 0)
            assert.equal(await driver.size(queue()), 1)
            const [job, ...rest] = await driver.pop([queue()], 5)
            assert.equal(rest.length, 0)
            assert.equal(job!.envelope, '{"id":"a","text":"héllo 👋"}')
            assert.equal(job!.queue, queue())
            assert.equal(job!.attempts, 1)
            assert.deepEqual(await driver.pop([queue()], 5), [], 'a reserved job is not reserved again')
            assert.equal(await driver.size(queue()), 1, 'a reserved job still counts')
            await driver.ack(job!)
            assert.equal(await driver.size(queue()), 0)
            await close()
        })

        test('jobs come out in the order they went in, earlier queues first', async () => {
            const { queue, open, close } = build()
            const driver = open()
            await driver.push(queue('low'), 'low-1', 0)
            await driver.pushMany(queue('high'), ['high-1', 'high-2'])
            await driver.push(queue('low'), 'low-2', 0)
            const first = envelopes(await driver.pop([queue('high'), queue('low')], 3))
            const second = envelopes(await driver.pop([queue('high'), queue('low')], 3))
            if (options.unordered) {
                assert.deepEqual(first.slice(0, 2).sort(), ['high-1', 'high-2'])
                assert.deepEqual([first[2], ...second].sort(), ['low-1', 'low-2'])
            } else {
                assert.deepEqual(first, ['high-1', 'high-2', 'low-1'])
                assert.deepEqual(second, ['low-2'])
            }
            assert.deepEqual(await driver.pop([queue('other')], 3), [], 'another queue holds nothing')
            await close()
        })

        test('a delayed job waits for its time', async () => {
            const { queue, open, close, pass } = build()
            const driver = open()
            await driver.push(queue(), 'later', delay)
            assert.deepEqual(await driver.pop([queue()], 1), [])
            assert.equal(await driver.size(queue()), 1, 'a delayed job counts')
            if (!realTime) {
                await pass(delay - 1)
                assert.deepEqual(await driver.pop([queue()], 1), [])
                await pass(1)
            } else await pass(delay + settle)
            assert.deepEqual(envelopes(await driver.pop([queue()], 1)), ['later'])
            await close()
        })

        test('a released job comes back after its delay, with its new envelope and the next attempt', async () => {
            const { queue, open, close, pass } = build()
            const driver = open()
            await driver.push(queue(), 'first', 0)
            const [job] = await driver.pop([queue()], 1)
            await driver.release(job!, delay, 'second')
            assert.deepEqual(await driver.pop([queue()], 1), [])
            await pass(delay + settle)
            const [again] = await driver.pop([queue()], 1)
            assert.equal(again!.envelope, 'second')
            assert.equal(again!.attempts, 2)
            await driver.ack(again!)
            assert.equal(await driver.size(queue()), 0)
            await close()
        })

        test('a job its worker lost is reserved again after the retry-after time, and the lost reservation cannot touch it', async () => {
            const { queue, open, close, pass } = build()
            const [first, second] = [open(), open()]
            await first.push(queue(), 'lost', 0)
            const [lost] = await first.pop([queue()], 1)
            if (!realTime) {
                await pass(retryAfter - 1)
                assert.deepEqual(await second.pop([queue()], 1), [])
                await pass(1)
            } else {
                assert.deepEqual(await second.pop([queue()], 1), [])
                await pass(retryAfter + settle)
            }
            const [found] = await second.pop([queue()], 1)
            assert.equal(found!.envelope, 'lost')
            assert.equal(found!.attempts, 2)
            await first.ack(lost!)
            await first.release(lost!, 0, 'from the lost worker')
            assert.equal(await second.size(queue()), 1, 'the lost reservation neither removed nor released the job')
            assert.deepEqual(await second.pop([queue()], 1), [], 'the job is still reserved by the second worker')
            await second.ack(found!)
            assert.equal(await second.size(queue()), 0)
            await close()
        })

        test('eight workers reserving at once never take one job twice', async () => {
            const { queue, open, close } = build()
            const pusher = open()
            const total = 40
            await pusher.pushMany(
                queue(),
                Array.from({ length: total }, (_, index) => `job-${index}`),
            )
            const workers = Array.from({ length: 8 }, () => open())
            const taken: string[] = []
            await Promise.all(
                workers.map(async (worker) => {
                    for (;;) {
                        const jobs = await worker.pop([queue()], 3)
                        if (jobs.length === 0) return
                        for (const job of jobs) {
                            taken.push(job.envelope)
                            await worker.ack(job)
                        }
                    }
                }),
            )
            assert.equal(taken.length, total, 'every job was taken')
            assert.equal(new Set(taken).size, total, 'no job was taken twice')
            assert.equal(await pusher.size(queue()), 0)
            await close()
        })

        test('clear() removes the waiting jobs of one queue and leaves other queues', async () => {
            const { queue, open, close } = build()
            const driver = open()
            await driver.push(queue(), 'running', 0)
            const [running] = await driver.pop([queue()], 1)
            await driver.pushMany(queue(), ['a', 'b'])
            await driver.push(queue(), 'later', delay)
            await driver.push(queue('other'), 'kept', 0)
            assert.equal(await driver.clear(queue()), 3)
            assert.equal(await driver.size(queue()), options.clearRemovesReserved ? 0 : 1)
            assert.equal(await driver.size(queue('other')), 1)
            await driver.ack(running!)
            assert.equal(await driver.clear(queue()), 0)
            await close()
        })

        test('pop() with nothing to take, no queues or a count of zero reserves nothing', async () => {
            const { queue, open, close } = build()
            const driver = open()
            assert.deepEqual(await driver.pop([queue()], 1), [])
            await driver.push(queue(), 'job', 0)
            assert.deepEqual(await driver.pop([], 1), [])
            assert.deepEqual(await driver.pop([queue()], 0), [])
            assert.equal((await driver.pop([queue()], 1)).length, 1)
            await close()
        })
    })
}
