// The broadcast driver conformance suite: a driver, built in or from a package, delivers every broadcast to its service
// as it was dispatched (each channel once, in order, with the socket to leave out), and when it signs subscriptions to
// private and presence channels, signs them so that its service accepts them, for that socket and channel only.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { BroadcastDriver, BroadcastMessage, ChannelAuth } from '../../broadcast/index.ts'

/** One broadcast as the service received it, on one channel. */
export interface ReceivedBroadcast {
    readonly channel: string
    readonly event: string
    /** The data, as subscribers receive it (parsed when the service carries it as JSON text). */
    readonly data: unknown
    /** The socket left out, or null. */
    readonly socket: string | null
}

export interface BroadcastDriverHarness {
    readonly driver: BroadcastDriver
    /** What the service received since the harness was made, oldest first, one entry per channel. */
    received(): Promise<readonly ReceivedBroadcast[]>
    /** Whether the service accepts `auth` for a subscription by `socketId` to `channel`. Needed when the driver signs subscriptions. */
    accepts?(auth: ChannelAuth, socketId: string, channel: string): boolean
    /** Runs a publish where the driver works, such as inside an application's scope for one that uses the HTTP client. */
    run?<T>(work: () => Promise<T>): Promise<T>
    /** Releases what the harness holds, after each test. */
    close?(): Promise<void>
}

function message(overrides: Partial<BroadcastMessage> = {}): BroadcastMessage {
    return Object.freeze({ channels: ['orders.1'], event: 'OrderShipped', data: { orderId: 1 }, socket: null, ...overrides })
}

/** Runs the broadcast driver conformance suite: `testBroadcastDriver('ably', () => ({ driver, received }))`. */
export function testBroadcastDriver(name: string, setup: () => BroadcastDriverHarness | Promise<BroadcastDriverHarness>): void {
    describe(`broadcast driver: ${name}`, () => {
        async function withHarness(work: (harness: BroadcastDriverHarness) => Promise<void>): Promise<void> {
            const harness = await setup()
            try {
                await work(harness)
            } finally {
                await harness.close?.()
            }
        }
        async function publish(harness: BroadcastDriverHarness, ...messages: BroadcastMessage[]): Promise<readonly ReceivedBroadcast[]> {
            const run = harness.run ?? (<T>(work: () => Promise<T>) => work())
            for (const one of messages) await run(() => harness.driver.publish(one))
            return harness.received()
        }

        test('a broadcast reaches its channel with its event and its data', () =>
            withHarness(async (harness) => {
                const data = { orderId: 7, items: [{ sku: 'A-1', quantity: 2 }], note: 'ünïcödé ✓', gift: false, coupon: null }
                assert.deepEqual(await publish(harness, message({ channels: ['orders.7'], data })), [
                    { channel: 'orders.7', event: 'OrderShipped', data, socket: null },
                ])
            }))

        test('a broadcast on several channels reaches each of them once', () =>
            withHarness(async (harness) => {
                const channels = ['announcements', 'private-orders.7', 'presence-room.3']
                const received = await publish(harness, message({ channels }))
                assert.deepEqual(received.map((one) => one.channel).sort(), [...channels].sort())
                for (const one of received) assert.equal(one.event, 'OrderShipped')
            }))

        test('the socket to leave out reaches the service with the broadcast', () =>
            withHarness(async (harness) => {
                const received = await publish(harness, message({ channels: ['orders.7', 'orders.8'], socket: '1234.5678' }))
                assert.deepEqual(
                    received.map((one) => one.socket),
                    ['1234.5678', '1234.5678'],
                )
            }))

        test('broadcasts arrive in the order they were published', () =>
            withHarness(async (harness) => {
                const received = await publish(
                    harness,
                    message({ event: 'First' }),
                    message({ event: 'Second' }),
                    message({ event: 'Third' }),
                )
                assert.deepEqual(
                    received.map((one) => one.event),
                    ['First', 'Second', 'Third'],
                )
            }))

        test('the most data a broadcast may carry, when the driver says, is a positive whole number of bytes', () =>
            withHarness(async ({ driver }) => {
                if (driver.maxData === undefined) return
                assert.ok(Number.isInteger(driver.maxData) && driver.maxData > 0, `maxData is ${driver.maxData}`)
            }))

        test('a private subscription is signed so that the service accepts it, for that socket and channel only', (t) =>
            withHarness(async (harness) => {
                const { driver } = harness
                if (driver.authorize === undefined) {
                    t.skip('the driver does not sign subscriptions')
                    return
                }
                assert.ok(harness.accepts, 'a driver that signs subscriptions needs a harness with accepts()')
                const auth = driver.authorize('1234.5678', 'private-orders.7')
                assert.equal(typeof auth.auth, 'string')
                assert.ok(harness.accepts(auth, '1234.5678', 'private-orders.7'), 'the service accepts the signature')
                assert.ok(!harness.accepts(auth, '1234.9999', 'private-orders.7'), 'another socket cannot use it')
                assert.ok(!harness.accepts(auth, '1234.5678', 'private-orders.8'), 'it opens no other channel')
            }))

        test("a presence subscription is signed with the member's data, which cannot be changed", (t) =>
            withHarness(async (harness) => {
                const { driver } = harness
                if (driver.authorize === undefined) {
                    t.skip('the driver does not sign subscriptions')
                    return
                }
                assert.ok(harness.accepts, 'a driver that signs subscriptions needs a harness with accepts()')
                const member = JSON.stringify({ user_id: 7, user_info: { name: 'Ada' } })
                const auth = driver.authorize('1234.5678', 'presence-room.3', member)
                assert.equal(auth.channel_data, member)
                assert.ok(harness.accepts(auth, '1234.5678', 'presence-room.3'), 'the service accepts the signature')
                const forged = { ...auth, channel_data: JSON.stringify({ user_id: 1, user_info: { name: 'Admin' } }) }
                assert.ok(!harness.accepts(forged, '1234.5678', 'presence-room.3'), "another member's data breaks the signature")
            }))
    })
}
