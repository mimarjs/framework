import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { PoolTimeoutError } from '../../src/db/errors.ts'
import { GenericPool, PoolClosedError } from '../../src/db/pool.ts'

function pool(max = 2, timeoutMs = 1000) {
    let created = 0
    const destroyed: number[] = []
    const instance = new GenericPool<number>({
        name: 'test',
        max,
        timeoutMs,
        create: async () => ++created,
        destroy: (connection) => void destroyed.push(connection),
    })
    return { instance, destroyed, created: () => created }
}

describe('the connection pool', () => {
    test('creates connections on demand, up to the maximum, and reuses them', async () => {
        const { instance, created } = pool()
        const first = await instance.acquire()
        const second = await instance.acquire()
        assert.deepEqual([first, second], [1, 2])
        instance.release(first)
        assert.equal(await instance.acquire(), 1)
        assert.equal(created(), 2)
        assert.deepEqual(instance.stats(), { open: 2, idle: 0, waiting: 0 })
    })

    test('hands a released connection to the first waiter', async () => {
        const { instance } = pool(1)
        const held = await instance.acquire()
        const order: string[] = []
        const first = instance.acquire().then((connection) => order.push(`first ${connection}`))
        const second = instance.acquire().then((connection) => order.push(`second ${connection}`))
        assert.equal(instance.stats().waiting, 2)
        instance.release(held)
        await first
        instance.release(1)
        await second
        assert.deepEqual(order, ['first 1', 'second 1'])
    })

    test('times out a waiter with a message that names the cause', async () => {
        const { instance } = pool(1, 20)
        await instance.acquire()
        await assert.rejects(instance.acquire(), (error: unknown) => {
            assert.ok(error instanceof PoolTimeoutError)
            assert.match(error.message, /No connection of "test" became free within 20 ms \(the pool holds 1\)/)
            return true
        })
        assert.equal(instance.stats().waiting, 0)
    })

    test('stops waiting when the signal aborts', async () => {
        const { instance } = pool(1)
        await instance.acquire()
        const controller = new AbortController()
        const waiting = instance.acquire(controller.signal)
        controller.abort(new Error('gone'))
        await assert.rejects(waiting, /gone/)
        assert.equal(instance.stats().waiting, 0)
        await assert.rejects(instance.acquire(controller.signal), /gone/)
    })

    test('replaces a broken connection', async () => {
        const { instance, destroyed } = pool(1)
        const broken = await instance.acquire()
        const waiting = instance.acquire()
        instance.release(broken, true)
        assert.equal(await waiting, 2)
        assert.deepEqual(destroyed, [1])
    })

    test('closes idle connections and refuses new callers', async () => {
        const { instance, destroyed } = pool(2)
        const first = await instance.acquire()
        const second = await instance.acquire()
        const waiting = instance.acquire()
        instance.release(first)
        await waiting
        instance.release(first)
        await instance.close()
        assert.deepEqual(destroyed, [1])
        instance.release(second)
        assert.deepEqual(destroyed, [1, 2], 'a connection returned after closing is destroyed')
        await assert.rejects(instance.acquire(), PoolClosedError)
    })
})
