// The sqs driver against tests/fixtures/sqs.ts, a fake SQS on the test clock: the conformance suite, long polling,
// delays past SQS's 15 minutes, envelopes spilled into the cache, FIFO queues and SQS's errors. With TEST_SQS_URL (an
// SQS emulator, such as CI's ElasticMQ) the conformance suite also runs against it, in real time.
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { Cache, MemoryCacheStore } from '../../src/cache/index.ts'
import {
    type PopOptions,
    type QueueDriver,
    type QueueDriverContext,
    type ReservedJob,
    SqsError,
    SqsQueueDriver,
} from '../../src/queue/index.ts'
import type { Clock } from '../../src/support/index.ts'
import { testQueueDriver } from '../../src/testing/conformance/index.ts'
import { TestClock } from '../../src/time/index.ts'
import { FakeSqs, sqsCredentials, sqsRegion } from '../fixtures/sqs.ts'

let fake: FakeSqs
before(async () => {
    fake = await FakeSqs.start()
})
after(async () => {
    await fake.close()
})

function memoryCache(clock: Clock): Cache {
    return new Cache({ name: 'memory', store: new MemoryCacheStore(clock), prefix: 'test:', clock })
}

function driver(clock: Clock, options: { retryAfter?: number; wait?: number; cache?: Cache; prefix?: string } = {}) {
    const cache = options.cache ?? memoryCache(clock)
    return new SqsQueueDriver({
        prefix: options.prefix ?? fake.prefix,
        region: sqsRegion,
        credentials: sqsCredentials,
        clock,
        retryAfter: options.retryAfter ?? 90_000,
        wait: options.wait ?? 0,
        cache: () => cache,
    })
}

/** A driver that makes each queue the first time it is named, as the conformance suite's queue names are new. */
class Creating implements QueueDriver {
    readonly #inner: SqsQueueDriver
    readonly #create: (queue: string) => Promise<void>
    readonly #made = new Set<string>()

    constructor(inner: SqsQueueDriver, create: (queue: string) => Promise<void>) {
        this.#inner = inner
        this.#create = create
    }

    async #ensure(queues: readonly string[]) {
        for (const queue of queues) {
            if (this.#made.has(queue)) continue
            await this.#create(queue)
            this.#made.add(queue)
        }
    }

    async push(queue: string, envelope: string, delay: number) {
        await this.#ensure([queue])
        await this.#inner.push(queue, envelope, delay)
    }
    async pushMany(queue: string, envelopes: readonly string[]) {
        await this.#ensure([queue])
        await this.#inner.pushMany(queue, envelopes)
    }
    async pop(queues: readonly string[], count: number, options?: PopOptions) {
        await this.#ensure(queues)
        return this.#inner.pop(queues, count, options)
    }
    ack(job: ReservedJob) {
        return this.#inner.ack(job)
    }
    release(job: ReservedJob, delay: number, envelope: string) {
        return this.#inner.release(job, delay, envelope)
    }
    async size(queue: string) {
        await this.#ensure([queue])
        return this.#inner.size(queue)
    }
    async clear(queue: string) {
        await this.#ensure([queue])
        return this.#inner.clear(queue)
    }
}

testQueueDriver(
    'sqs (fake)',
    (context: QueueDriverContext) =>
        new Creating(driver(context.clock, { retryAfter: context.retryAfter }), async (queue) => {
            fake.createQueue(queue, () => context.clock.now().epochMilliseconds)
        }),
    { clearRemovesReserved: true },
)

const emulator = process.env.TEST_SQS_URL
if (emulator !== undefined) {
    testQueueDriver(
        'sqs (emulator)',
        (context: QueueDriverContext) => {
            const inner = new SqsQueueDriver({
                prefix: `${emulator.replace(/\/+$/, '')}/000000000000`,
                region: 'elasticmq',
                credentials: { accessKeyId: 'x', secretAccessKey: 'x' },
                clock: context.clock,
                retryAfter: context.retryAfter,
                wait: 0,
                cache: () => memoryCache(context.clock),
            })
            return new Creating(inner, (queue) => inner.createQueue(queue))
        },
        { realTime: true, unordered: true, clearRemovesReserved: true },
    )
}

describe('the sqs driver', () => {
    const fresh = (name: string) => {
        const clock = new TestClock()
        clock.freeze()
        const queue = `${name}-${crypto.randomUUID().slice(0, 8)}`
        fake.createQueue(queue, () => clock.now().epochMilliseconds)
        return { clock, queue }
    }

    test('signs every request, and waits on one queue for a job (long polling) until the worker stops', async () => {
        const { clock, queue } = fresh('polling')
        const sqs = driver(clock, { wait: 5_000 })
        const started = performance.now()
        setTimeout(() => void sqs.push(queue, 'arrived', 0), 200)
        const [job] = await sqs.pop([queue], 1, { wait: true })
        assert.equal(job!.envelope, 'arrived')
        assert.ok(performance.now() - started < 3_000, 'returned when the job arrived')
        const receive = fake.requests.filter((request) => request.action === 'ReceiveMessage').at(-1)!
        assert.equal(receive.body.WaitTimeSeconds, 5)
        assert.equal(receive.body.VisibilityTimeout, 90)

        const stop = new AbortController()
        setTimeout(() => stop.abort(), 100)
        const before = performance.now()
        assert.deepEqual(await sqs.pop([queue], 1, { wait: true, signal: stop.signal }), [])
        assert.ok(performance.now() - before < 2_000, 'stopped waiting when the signal aborted')

        await sqs.push(queue, 'other', 0)
        assert.equal((await sqs.pop([queue, 'unused'], 1, { wait: true }))[0]!.envelope, 'other')
        const several = fake.requests.filter((request) => request.action === 'ReceiveMessage').at(-1)!
        assert.equal(several.body.WaitTimeSeconds, 0, 'several queues are polled, not waited on')
    })

    test('a delay past 15 minutes is spent in hops, without counting an attempt', async () => {
        const { clock, queue } = fresh('hops')
        const sqs = driver(clock)
        await sqs.push(queue, 'in an hour', 3_600_000)
        const sent = fake.requests.filter((request) => request.action === 'SendMessage').at(-1)!
        assert.equal(sent.body.DelaySeconds, 900)
        for (let minutes = 15; minutes < 60; minutes += 15) {
            clock.travel('15 minutes')
            assert.deepEqual(await sqs.pop([queue], 1), [], `not due after ${minutes} minutes`)
            assert.equal(fake.messages(queue).length, 1, 'sent on, once')
        }
        clock.travel('15 minutes')
        const [job] = await sqs.pop([queue], 1)
        assert.equal(job!.envelope, 'in an hour')
        assert.equal(job!.attempts, 1)
    })

    test('an envelope over 256 KB spills into the cache until its job is done', async () => {
        const { clock, queue } = fresh('large')
        const cache = memoryCache(clock)
        const sqs = driver(clock, { cache })
        const envelope = JSON.stringify({ text: 'x'.repeat(300 * 1024) })
        await sqs.push(queue, envelope, 0)
        const message = fake.messages(queue)[0]!
        assert.ok(message.body.length < 1000, 'the message carries the key, not the envelope')
        const key = message.attributes.mimar_spilled!.StringValue
        assert.equal(await cache.get(key), envelope)
        const [job] = await sqs.pop([queue], 1)
        assert.equal(job!.envelope, envelope)
        await sqs.release(job!, 0, envelope)
        const [again] = await sqs.pop([queue], 1)
        assert.equal(again!.envelope, envelope)
        assert.equal(again!.attempts, 2)
        assert.equal(await cache.get(key), null, 'the released job spilled anew, and the old key went')
        await sqs.ack(again!)
        assert.equal(fake.messages(queue).length, 0)
    })

    test('a spilled envelope is read only from a key the driver writes; any other key is neither read nor forgotten', async () => {
        const { clock, queue } = fresh('forged')
        const cache = memoryCache(clock)
        const keys = ['session:abc', 'mimar:queue:sqs:session', `mimar:queue:sqs:${crypto.randomUUID()}:x`]
        for (const key of keys) await cache.forever(key, `kept ${key}`)
        const sqs = driver(clock, { cache })
        for (const key of keys) {
            await sqs.push(queue, '{}', 0)
            fake.messages(queue).at(-1)!.attributes.mimar_spilled = { DataType: 'String', StringValue: key }
        }
        const jobs = await sqs.pop([queue], 10)
        assert.deepEqual(
            jobs.map((job) => job.envelope),
            ['', '', ''],
            'each job is unreadable, as when its key is gone',
        )
        for (const job of jobs) await sqs.ack(job)
        for (const key of keys) assert.equal(await cache.get(key), `kept ${key}`)
        assert.equal(fake.messages(queue).length, 0)
    })

    test('a FIFO queue keeps one message group, refuses a delay, and retries without one', async () => {
        const { clock, queue } = fresh('orders')
        const fifo = `${queue}.fifo`
        fake.createQueue(fifo, () => clock.now().epochMilliseconds)
        const sqs = driver(clock)
        await sqs.pushMany(fifo, ['one', 'two'])
        await assert.rejects(sqs.push(fifo, 'late', 1000), { code: 'E_SQS_FIFO_DELAY' })
        assert.deepEqual(
            fake.messages(fifo).map((message) => message.groupId),
            [fifo, fifo],
        )
        const [first] = await sqs.pop([fifo], 1)
        assert.equal(first!.envelope, 'one')
        assert.deepEqual(await sqs.pop([fifo], 1), [], 'the group waits for its first message')
        await sqs.release(first!, 30_000, 'one again')
        const [next] = await sqs.pop([fifo], 1)
        assert.equal(next!.envelope, 'two', 'the retry went behind the queue, without waiting')
    })

    test("SQS's errors say what to check", async () => {
        const clock = new TestClock()
        const wrong = new SqsQueueDriver({
            prefix: fake.prefix,
            region: sqsRegion,
            credentials: { accessKeyId: sqsCredentials.accessKeyId, secretAccessKey: 'wrong' },
            clock,
            retryAfter: 90_000,
            cache: () => memoryCache(clock),
        })
        await assert.rejects(wrong.size('any'), (error: unknown) => {
            assert.ok(error instanceof SqsError)
            assert.equal(error.awsCode, 'SignatureDoesNotMatch')
            assert.match(error.message, /Check AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY and AWS_DEFAULT_REGION\./)
            return true
        })
        await assert.rejects(driver(clock).push('missing', 'x', 0), (error: unknown) => {
            assert.ok(error instanceof SqsError)
            assert.match(error.message, /SQS refused SendMessage on http:\/\/127\.0\.0\.1:\d+\/000000000000\/missing: QueueDoesNotExist/)
            assert.match(error.message, /Create the queue, or check SQS_PREFIX, SQS_QUEUE and SQS_SUFFIX\./)
            return true
        })
    })

    test('queue URLs put the suffix before .fifo; a name that is a URL is used as it is', () => {
        const clock = new TestClock()
        const sqs = new SqsQueueDriver({
            prefix: 'https://sqs.eu-west-1.amazonaws.com/123456789012/',
            suffix: '-production',
            region: 'eu-west-1',
            credentials: sqsCredentials,
            clock,
            retryAfter: 90_000,
            cache: () => memoryCache(clock),
        })
        assert.equal(sqs.url('emails'), 'https://sqs.eu-west-1.amazonaws.com/123456789012/emails-production')
        assert.equal(sqs.url('orders.fifo'), 'https://sqs.eu-west-1.amazonaws.com/123456789012/orders-production.fifo')
        assert.equal(sqs.url('https://example.com/q'), 'https://example.com/q')
        assert.match(SqsQueueDriver.problem('sqs', { driver: 'sqs', queue: 'default', prefix: '' })!, /SQS_PREFIX is not set/)
        assert.match(
            SqsQueueDriver.problem('sqs', { driver: 'sqs', queue: 'default', prefix: 'https://x', key: null, secret: null })!,
            /AWS_ACCESS_KEY_ID or AWS_SECRET_ACCESS_KEY is not set/,
        )
    })
})
