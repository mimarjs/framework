// Events and listeners: the order listeners run in, what stops them, queued listeners, waiting for a transaction to
// commit, atDispatch, unregistered events and payload checks, model events, dispatchLater, the fake and the startup
// checks. The fixture application in tests/fixtures/events-app has an event and three listeners found by discovery.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { beforeEach, describe, test } from 'node:test'
import { Application, StartupError } from 'mimar'
import { db } from 'mimar/db'
import { defineEvent, events, listen } from 'mimar/events'
import { column, Model } from 'mimar/model'
import { QueueManager, queue } from 'mimar/queue'
import { schema } from 'mimar/schema'
import { createTestApp, type TestApplication } from 'mimar/testing'
import { CacheCleared, OrderPlaced } from '../fixtures/events-app/app/events/orders.ts'
import { seen } from '../fixtures/events-app/seen.ts'

const basePath = join(import.meta.dirname, '..', 'fixtures', 'events-app')
const sqlite = { LOG_CHANNEL: 'null', DB_CONNECTION: 'sqlite', DB_DATABASE: ':memory:', CACHE_STORE: 'memory' }

class Order extends Model('orders', { id: column.id(), total: column.integer() }) {}

async function make(env: Record<string, string> = {}, definitions: unknown[] = []): Promise<TestApplication> {
    return createTestApp(Application.configure({ basePath }).create(), {
        env: { ...sqlite, ...env },
        register: (app) => app.add(...definitions),
    })
}

async function within<T>(definitions: unknown[], body: (instance: TestApplication) => Promise<T>, env: Record<string, string> = {}) {
    const instance = await make(env, definitions)
    try {
        return await instance.app.scope(() => body(instance))
    } finally {
        await instance.app.close()
    }
}

beforeEach(() => {
    seen.length = 0
})

describe('listeners', () => {
    test('run in a fixed order: those added with app.add(), then by file path and export name; a queued one as a job', async () => {
        const first = listen(OrderPlaced, ({ orderId }) => void seen.push(`added:${orderId}`))
        await within([first], async () => {
            await OrderPlaced.dispatch({ orderId: 7, total: 30 })
        })
        assert.deepEqual(seen, ['added:7', 'notifyWarehouse:7', 'sendReceipt:7', 'updateStats:30'])
    })

    test('a queued listener waits on its queue for a worker, with its tries', async () => {
        const instance = await make({ QUEUE_CONNECTION: 'database' })
        try {
            await instance.app.scope(async () => {
                await queue.createTables()
                await OrderPlaced.dispatch({ orderId: 1, total: 99 })
                assert.equal(await queue.size('low'), 1)
            })
            assert.deepEqual(seen, ['notifyWarehouse:1', 'sendReceipt:1'], 'the inline listeners ran at dispatch')
            const job = instance
                .resolve(QueueManager)
                .jobs()
                .find((each) => each.name.startsWith('listener:'))!
            assert.equal(job.name, 'listener:orders.placed:app/listeners/stats.ts#updateStats')
            assert.equal(job.tries, 3)
            await instance.app.work({ stopWhenEmpty: true, watchdog: false, queues: ['low'] })
            assert.deepEqual(seen, ['notifyWarehouse:1', 'sendReceipt:1', 'updateStats:99'])
        } finally {
            await instance.app.close()
        }
    })

    test('the first to throw stops the rest, and its error reaches the dispatcher', async () => {
        const breaks = listen(OrderPlaced, () => {
            throw new Error('the warehouse is closed')
        })
        await within([breaks], async () => {
            await assert.rejects(OrderPlaced.dispatch({ orderId: 1, total: 1 }), /the warehouse is closed/)
        })
        assert.deepEqual(seen, [])
    })

    test('inside a transaction, wait for it to commit, and do not run if it rolls back; atDispatch runs at once', async () => {
        const now = listen(OrderPlaced, ({ orderId }) => void seen.push(`atDispatch:${orderId}`), { atDispatch: true })
        await within([now], async () => {
            await db.transaction(async () => {
                await OrderPlaced.dispatch({ orderId: 1, total: 5 })
                assert.deepEqual(seen, ['atDispatch:1'], 'only the atDispatch listener ran before the commit')
            })
            assert.deepEqual(seen, ['atDispatch:1', 'notifyWarehouse:1', 'sendReceipt:1', 'updateStats:5'])
            seen.length = 0
            await assert.rejects(
                db.transaction(async () => {
                    await OrderPlaced.dispatch({ orderId: 2, total: 5 })
                    throw new Error('undo')
                }),
                /undo/,
            )
            assert.deepEqual(seen, ['atDispatch:2'], 'the rolled-back dispatch ran only what ran at dispatch')
        })
    })

    test('an event the application has not registered is refused at dispatch; so is a payload that is not plain data', async () => {
        const stray = defineEvent<{ id: number }>('stray')
        await within([], async () => {
            await assert.rejects(stray.dispatch({ id: 1 }), {
                code: 'E_UNREGISTERED_EVENT',
                message:
                    /The event "stray" is not registered on this application, so stray\.dispatch\(\) cannot run its listeners\. Export it from a file of app\/events\//,
            })
            const order = Object.assign(Object.create(Order.prototype) as Order, { id: 3 })
            await assert.rejects(OrderPlaced.dispatch({ orderId: order as never, total: 1 }), {
                code: 'E_EVENT_PAYLOAD',
                message:
                    /`orderId` is a Order model\. Event payloads must be plain data, since a queued listener receives them on a worker\. Pass `orderId\.id` and load the model in the listener\./,
            })
        })
        assert.deepEqual(seen, [])
    })

    test('dispatchLater() runs them once the unit of work ends', async () => {
        await within([], async () => {
            OrderPlaced.dispatchLater({ orderId: 4, total: 2 })
            assert.deepEqual(seen, [])
        })
        assert.deepEqual(seen, ['notifyWarehouse:4', 'sendReceipt:4', 'updateStats:2'])
    })

    test('an event without a payload is dispatched with none', async () => {
        const cleared = listen(CacheCleared, (payload) => void seen.push(`cleared:${String(payload)}`))
        await within([cleared], async () => {
            await CacheCleared.dispatch()
        })
        assert.deepEqual(seen, ['cleared:null'])
    })
})

describe('model events', () => {
    const table = () =>
        schema.create('orders', (table) => {
            table.id()
            table.integer('total')
        })

    test('created, updated and deleted follow the writes, after the transaction commits', async () => {
        const listeners = [
            listen(Order.created, ({ model }) => void seen.push(`created:${model.id}:${model.total}`)),
            listen(Order.updated, ({ model, changed }) => void seen.push(`updated:${model.id}:${changed.join(',')}`)),
            listen(Order.deleted, ({ model }) => void seen.push(`deleted:${model.id}`)),
        ]
        await within(listeners, async () => {
            await table()
            const order = await Order.create({ total: 10 })
            await order.update({ total: 12 })
            await order.update({})
            await db.transaction(async () => {
                await order.delete()
                assert.deepEqual(seen, ['created:1:10', 'updated:1:total'], 'deleted waits for the commit')
            })
        })
        assert.deepEqual(seen, ['created:1:10', 'updated:1:total', 'deleted:1'])
        assert.equal(Order.created, Order.created, 'the same event every time')
        assert.equal(Order.created.name, 'Order.created')
    })

    test('cannot have a queued listener, since their payload holds the model', () => {
        assert.throws(() => listen(Order.created, () => {}, { queue: true }), {
            code: 'E_INVALID_EVENT',
            message:
                /A listener of the model event "Order\.created" cannot be queued: its payload holds the model, which a worker cannot receive\./,
        })
    })
})

describe('events.fake()', () => {
    test('records events instead of running their listeners, and checks them', async () => {
        await within([], async () => {
            await schema.create('orders', (table) => {
                table.id()
                table.integer('total')
            })
            const fired = events.fake()
            fired.assertNothingDispatched()
            await OrderPlaced.dispatch({ orderId: 1, total: 20 })
            await OrderPlaced.dispatch({ orderId: 2, total: 30 })
            await Order.create({ total: 1 })
            fired.assertDispatched(OrderPlaced, (payload) => payload.total === 30)
            fired.assertDispatchedTimes(OrderPlaced, 2)
            fired.assertDispatched(Order.created)
            fired.assertNotDispatched(CacheCleared)
            fired.assertNotDispatched(OrderPlaced, (payload) => payload.total > 100)
            assert.deepEqual(
                fired.dispatched(OrderPlaced).map((payload) => payload.orderId),
                [1, 2],
            )
            assert.throws(() => fired.assertDispatched(CacheCleared), {
                message:
                    /Expected the event "cache\.cleared" to be dispatched, but it was not\. Dispatched: "orders\.placed" ×2, "Order\.created"\./,
            })
            assert.throws(() => fired.assertDispatched(OrderPlaced, (payload) => payload.total === 5), {
                message: /The event "orders\.placed" was dispatched 2 times, but no payload passed the check\./,
            })
            assert.throws(() => fired.assertDispatchedTimes(OrderPlaced, 1), /dispatched 1 time\(s\), but it was dispatched 2/)
        })
        assert.deepEqual(seen, [], 'no listener ran')
    })

    test('with a list, catches only those events', async () => {
        await within([], async () => {
            const fired = events.fake([CacheCleared])
            await CacheCleared.dispatch()
            await OrderPlaced.dispatch({ orderId: 3, total: 1 })
            fired.assertDispatched(CacheCleared)
            fired.assertNotDispatched(OrderPlaced)
        })
        assert.deepEqual(seen, ['notifyWarehouse:3', 'sendReceipt:3', 'updateStats:1'])
    })

    test('inside a transaction, records an event once it commits', async () => {
        await within([], async () => {
            const fired = events.fake()
            await db
                .transaction(async () => {
                    await OrderPlaced.dispatch({ orderId: 1, total: 1 })
                    throw new Error('undo')
                })
                .catch(() => {})
            fired.assertNothingDispatched()
        })
    })
})

describe('startup', () => {
    async function problems(definitions: unknown[]): Promise<string> {
        try {
            const instance = await make({}, definitions)
            await instance.app.close()
            return ''
        } catch (error) {
            assert.ok(error instanceof StartupError, String(error))
            return error.message
        }
    }

    test('refuses a listener of an event it has not registered, two events of one name, and an unnamed queued listener added with app.add()', async () => {
        const elsewhere = defineEvent('elsewhere')
        const message = await problems([listen(elsewhere, () => {}), defineEvent('orders.placed')])
        assert.match(
            message,
            /app\.add\(\) listens to the event "elsewhere", which is not registered\. Export the event from a file of app\/events\//,
        )
        assert.match(message, /Two events are named "orders\.placed":\n\s+app\.add\(\)\n\s+app\/events\/orders\.ts OrderPlaced/)
        assert.match(message, /2 problems/, 'the listeners of the duplicated event are not reported again')
        assert.match(
            await problems([listen(OrderPlaced, () => {}, { queue: true })]),
            /A queued listener of "orders\.placed" was added with app\.add\(\) without a name\. Give it one, which names its job/,
        )
    })

    test('a named queued listener added with app.add() runs as listener:<event>:<name>', async () => {
        const named = listen(OrderPlaced, () => {}, { queue: true, name: 'audit' })
        await within([named], async (instance) => {
            assert.ok(
                instance
                    .resolve(QueueManager)
                    .jobs()
                    .some((job) => job.name === 'listener:orders.placed:audit'),
            )
        })
    })
})

describe('listen()', () => {
    test('refuses what is not an event, and options only a queued listener uses', () => {
        assert.throws(() => listen({} as never, () => {}), { code: 'E_INVALID_EVENT', message: /listen\(\) takes an event first/ })
        assert.throws(() => listen(OrderPlaced, () => {}, { tries: 3 }), {
            message:
                /A listener of "orders\.placed" sets tries, which only a queued listener uses\. Add queue: true to run it on a worker, or remove it\./,
        })
        assert.throws(() => defineEvent('has space'), { code: 'E_INVALID_EVENT' })
    })
})
