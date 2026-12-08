// The WebSocket server, driven by a raw WebSocket client and plain HTTP: the connection (handshake, unknown apps,
// origins, the connection limit, pings, idle connections, message size, invalid messages, the rate limit); channels
// (public ones, names, private and presence ones signed by the application, presence members counted once per user,
// cache channels, client events); the signed HTTP API (events, batches, validation, signatures, sizes, channel and
// user queries, terminating a user's connections, health, a path prefix); the application's broadcaster publishing
// through it, and real pusher-js and Laravel Echo subscribing through the application's auth endpoint, end to end; and
// the reverb:start command.
import assert from 'node:assert/strict'
import diagnostics from 'node:diagnostics_channel'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import Echo from 'laravel-echo'
import { Application } from 'mimarjs'
import { BroadcastManager, type PusherClient, signChannel } from 'mimarjs/broadcast'
import { Password } from 'mimarjs/hash'
import { json } from 'mimarjs/http'
import { defineNotification, notify } from 'mimarjs/notification'
import { createTestApp, type TestApplication } from 'mimarjs/testing'
import Pusher from 'pusher-js'
import WebSocket from 'ws'
import { frameworkConfig } from '../../src/config/index.ts'
import { createEnv } from '../../src/env/index.ts'
import { describeActivity } from '../../src/foundation/reverb-commands.ts'
import {
    Channel,
    Connection,
    frame,
    originAllowed,
    type ReverbActivity,
    ReverbApp,
    ReverbServer,
    reverbWarnings,
    verifySignature,
    type WsSocket,
    wsOpen,
} from '../../src/reverb/index.ts'
import { createUsersTable, User } from '../auth/fixture.ts'
import { Announcement } from '../fixtures/broadcast-app/app/events/announcement.ts'
import { OrderShipped } from '../fixtures/broadcast-app/app/events/order-shipped.ts'
import channels from '../fixtures/broadcast-app/routes/channels.ts'
import { api, app, Client, decode, settings, signed, withServer, ws } from './helpers.ts'

describe('the connection', () => {
    test('a browser gets its socket id and the activity timeout; the data is JSON in a string, as pusher-js reads it', async () => {
        await withServer(settings(), async ({ ws: base, activity }) => {
            const client = await Client.open(`${base}/app/app-key?protocol=7&client=js&version=8.4.0`)
            const established = await client.next('pusher:connection_established')
            assert.equal(typeof established.data, 'string')
            const data = decode(established) as { socket_id: string; activity_timeout: number }
            assert.match(data.socket_id, /^\d+\.\d+$/)
            assert.equal(data.activity_timeout, 30)
            assert.ok(activity.some((entry) => entry.kind === 'connected' && entry.socket === data.socket_id))
            const other = await Client.connect(base)
            assert.notEqual(other.socketId, data.socket_id)
            client.close()
            other.client.close()
        })
    })

    test('an unknown key, an origin not allowed and a full application are told why and closed with the code', async () => {
        const config = settings([app({ allowedOrigins: ['shop.test', '*.example.org'], maxConnections: 2 })])
        await withServer(config, async ({ ws: base }) => {
            const unknown = await Client.open(`${base}/app/nope`, { origin: 'http://shop.test' })
            assert.deepEqual(decode(await unknown.next('pusher:error')), { code: 4001, message: 'Application does not exist' })
            assert.equal((await unknown.closed).code, 4001)

            const evil = await Client.open(`${base}/app/app-key`, { origin: 'https://evil.test' })
            assert.deepEqual(decode(await evil.next('pusher:error')), { code: 4009, message: 'Origin not allowed' })
            assert.equal((await evil.closed).code, 4009)
            const none = await Client.open(`${base}/app/app-key`)
            assert.equal((await none.closed).code, 4009)

            const first = await Client.connect(base, 'app-key', { origin: 'http://shop.test:3000' })
            const second = await Client.connect(base, 'app-key', { origin: 'https://admin.example.org' })
            const third = await Client.open(`${base}/app/app-key`, { origin: 'http://shop.test' })
            assert.deepEqual(decode(await third.next('pusher:error')), { code: 4004, message: 'Application is over connection quota' })
            assert.equal((await third.closed).code, 4004)
            first.client.close()
            await first.client.closed
            await delay(20)
            const again = await Client.connect(base, 'app-key', { origin: 'http://shop.test' })
            again.client.close()
            second.client.close()
        })
    })

    test('allowed origins match the host, with * for any part of it', () => {
        assert.equal(originAllowed(['*'], null), true)
        assert.equal(originAllowed(['shop.test'], 'https://shop.test:8443'), true)
        assert.equal(originAllowed(['SHOP.test'], 'https://shop.TEST'), true)
        assert.equal(originAllowed(['*.shop.test'], 'https://eu.shop.test'), true)
        assert.equal(originAllowed(['*.shop.test'], 'https://shop.test'), false)
        assert.equal(originAllowed(['shop.test'], 'https://shop.test.evil.test'), false)
        assert.equal(originAllowed(['shop.test'], 'not a url'), false)
        assert.equal(originAllowed(['shop.test'], null), false)
    })

    test("an allowed origin whose * reaches beyond one host's subdomains is warned of at startup", () => {
        const wide = ['example.*', '*example.com', 'shop*', 'ex*ample.com', '*.com', '*.', 'shop.*.test']
        assert.deepEqual(
            reverbWarnings([app({ allowedOrigins: ['shop.test', '*.shop.test', 'eu-*.shop.test', '*.*.shop.test', '*'] })]),
            [],
        )
        const warnings = reverbWarnings([app({ allowedOrigins: ['shop.test', ...wide] })])
        assert.deepEqual(
            warnings.map((warning) => /"([^"]+)"/.exec(warning)![1]),
            wide,
        )
        assert.equal(
            warnings[0],
            'The application allows the origin "example.*", which matches the hosts of other sites too: * matches any characters, dots included, so example.* matches example.evil.com. Write the whole host, with * only at the start, as in *.example.com.',
        )
        assert.match(
            reverbWarnings([app(), app({ id: 'two', key: 'two-key', allowedOrigins: ['example.*'] })])[0]!,
            /^Application 2 \(id "two"\) allows the origin "example\.\*"/,
        )
    })

    test('pusher:ping is answered with pusher:pong; other events and messages are ignored', async () => {
        await withServer(settings(), async ({ ws: base }) => {
            const { client } = await Client.connect(base)
            client.send({ event: 'pusher:ping', data: {} })
            await client.next('pusher:pong')
            client.send({ event: 'something-else', channel: 'news', data: {} })
            assert.equal(await client.quiet('pusher:error'), true)
            client.close()
        })
    })

    test('a silent connection is pinged after the ping interval, and closed with 4201 if it does not answer', async () => {
        await withServer(settings([app({ pingInterval: Temporal.Duration.from({ milliseconds: 150 }) })]), async ({ ws: base }) => {
            const answering = await Client.connect(base)
            const silent = await Client.connect(base)
            const control = await Client.connect(base)
            // A client that pings with WebSocket control frames is pinged the same way, which ws answers by itself.
            control.client.socket.ping()
            await answering.client.next('pusher:ping')
            answering.client.send({ event: 'pusher:pong' })
            await silent.client.next('pusher:ping')
            assert.deepEqual(decode(await silent.client.next('pusher:error')), { code: 4201, message: 'Pong reply not received in time' })
            assert.equal((await silent.client.closed).code, 4201)
            await answering.client.next('pusher:ping')
            answering.client.send({ event: 'pusher:pong' })
            assert.equal(answering.client.socket.readyState, WebSocket.OPEN)
            assert.ok(control.client.pings >= 1)
            assert.equal(control.client.socket.readyState, WebSocket.OPEN)
            assert.equal(control.client.received.filter((message) => message.event === 'pusher:ping').length, 0)
            answering.client.close()
            control.client.close()
        })
    })

    test('a message larger than REVERB_APP_MAX_MESSAGE_SIZE closes the connection with 1009', async () => {
        await withServer(settings([app({ maxMessageSize: 100 })]), async ({ ws: base }) => {
            const { client } = await Client.connect(base)
            client.send({ event: 'pusher:ping', data: { padding: 'x'.repeat(200) } })
            assert.equal((await client.closed).code, 1009)
        })
    })

    test("each application's own message size limit holds when the server serves another with a larger one", async () => {
        const config = settings([app({ maxMessageSize: 100 }), app({ id: 'roomy-id', key: 'roomy-key', maxMessageSize: 10_000 })])
        await withServer(config, async ({ ws: base }) => {
            const message = { event: 'pusher:ping', data: { padding: 'x'.repeat(200) } }
            const roomy = await Client.connect(base, 'roomy-key')
            roomy.client.send(message)
            await roomy.client.next('pusher:pong')
            const { client } = await Client.connect(base)
            client.send(message)
            const closed = await Promise.race([client.closed, delay(1000, null, { ref: false })])
            assert.equal(closed?.code, 1009)
            assert.equal(roomy.client.socket.readyState, WebSocket.OPEN)
            roomy.client.close()
        })
    })

    test('a message that is not a Pusher message is answered with 4200, and the connection stays open', async () => {
        await withServer(settings(), async ({ ws: base }) => {
            const { client } = await Client.connect(base)
            for (const text of ['not json', '[]', '{"event":42}', '{"event":"pusher:subscribe","data":{}}', '{"event":"pusher:nope"}']) {
                client.send(text)
                assert.deepEqual(decode(await client.next('pusher:error')), { code: 4200, message: 'Invalid message format' }, text)
            }
            client.send({ event: 'pusher:ping' })
            await client.next('pusher:pong')
            client.close()
        })
    })

    test('the rate limit answers extra messages with 4301, or closes the connection when it terminates', async () => {
        const limited = (terminate: boolean) =>
            settings([app({ rateLimiting: { enabled: true, maxAttempts: 3, decay: Temporal.Duration.from({ seconds: 10 }), terminate } })])
        await withServer(limited(false), async ({ ws: base }) => {
            const { client } = await Client.connect(base)
            for (let index = 0; index < 3; index++) client.send({ event: 'pusher:ping' })
            for (let index = 0; index < 3; index++) await client.next('pusher:pong')
            client.send({ event: 'pusher:ping' })
            assert.deepEqual(decode(await client.next('pusher:error')), { code: 4301, message: 'Rate limit exceeded' })
            assert.equal(client.socket.readyState, WebSocket.OPEN)
            client.close()
        })
        await withServer(limited(true), async ({ ws: base }) => {
            const { client } = await Client.connect(base)
            for (let index = 0; index < 4; index++) client.send({ event: 'pusher:ping' })
            await client.next('pusher:error')
            await client.closed
        })
    })

    test('an upgrade to another path is refused; /app/{key} without an upgrade answers 426', async () => {
        await withServer(settings(), async ({ ws: base, http }) => {
            await assert.rejects(Client.open(`${base}/somewhere`), /404/)
            const response = await fetch(`${http}/app/app-key`)
            assert.equal(response.status, 426)
        })
    })
})

describe('public channels', () => {
    test('subscribing answers subscription_succeeded on the channel; events reach subscribers until they leave', async () => {
        await withServer(settings(), async ({ ws: base, http }) => {
            const { client } = await Client.connect(base)
            const other = await Client.connect(base)
            client.send({ event: 'pusher:subscribe', data: JSON.stringify({ channel: 'news' }) })
            const succeeded = await client.next('pusher_internal:subscription_succeeded', 'news')
            assert.equal(succeeded.data, '{}')
            await other.client.subscribe('news')
            await client.subscribe('news')

            const data = JSON.stringify({ headline: 'Hello' })
            assert.equal(
                (await api(http, 'POST', '/apps/app-id/events', { body: { name: 'Published', channels: ['news'], data } })).status,
                200,
            )
            for (const subscriber of [client, other.client]) {
                const event = await subscriber.next('Published', 'news')
                assert.deepEqual(event, { event: 'Published', data, channel: 'news' })
            }
            assert.equal(await client.quiet('Published'), true, 'subscribing twice receives each event once')

            client.send({ event: 'pusher:unsubscribe', data: { channel: 'news' } })
            await delay(50)
            await api(http, 'POST', '/apps/app-id/events', { body: { name: 'Later', channel: 'news', data: '{}' } })
            await other.client.next('Later', 'news')
            assert.equal(await client.quiet('Later'), true)
            client.close()
            other.client.close()
        })
    })

    test('empty and too-long names get a subscription_error, and no subscription', async () => {
        await withServer(settings(), async ({ ws: base, http }) => {
            const { client } = await Client.connect(base)
            const long = 'x'.repeat(165)
            client.send({ event: 'pusher:subscribe', data: { channel: long } })
            assert.deepEqual(decode(await client.next('pusher:subscription_error', long)), {
                type: 'InvalidChannelName',
                error: 'Channel name is too long',
                status: 4300,
            })
            client.send({ event: 'pusher:subscribe', data: { channel: '' } })
            assert.deepEqual(decode(await client.next('pusher:subscription_error', '')), {
                type: 'InvalidChannelName',
                error: 'Channel name is empty',
                status: 4300,
            })
            await client.subscribe('x'.repeat(164))
            const { body } = await api(http, 'GET', '/apps/app-id/channels')
            assert.deepEqual(Object.keys((body as { channels: object }).channels), ['x'.repeat(164)])
            client.close()
        })
    })

    test('a name with characters a channel cannot have gets a subscription_error, signed or not, and no subscription', async () => {
        await withServer(settings(), async ({ ws: base, http }) => {
            const { client, socketId } = await Client.connect(base)
            const invalid = { type: 'InvalidChannelName', error: 'Channel name is invalid', status: 4300 }
            // A colon would make `socket:channel:channel_data` ambiguous: this name signed is `private-x` with channel data.
            const colon = 'private-x:{"user_id":"admin"}'
            client.send({ event: 'pusher:subscribe', data: signed(socketId, colon) })
            assert.deepEqual(decode(await client.next('pusher:subscription_error', colon)), invalid)
            for (const name of ['foo:users', 'news\u0000', 'news room', 'news\n', '\u2603', '<b>']) {
                client.send({ event: 'pusher:subscribe', data: { channel: name } })
                assert.deepEqual(decode(await client.next('pusher:subscription_error', name)), invalid, JSON.stringify(name))
            }
            const long = 'x'.repeat(5000)
            client.send({ event: 'pusher:subscribe', data: { channel: long } })
            assert.deepEqual(decode(await client.next('pusher:subscription_error', long)), {
                ...invalid,
                error: 'Channel name is too long',
            })
            assert.deepEqual((await api(http, 'GET', '/apps/app-id/channels')).body, { channels: {} })
            await client.subscribe('a_b-c=d@e,f;g.h')
            client.close()
        })
    })

    test('a connection subscribes to REVERB_APP_MAX_SUBSCRIPTIONS channels at most, 100 by default', async () => {
        await withServer(settings([app({ maxSubscriptions: 3 })]), async ({ ws: base, http }) => {
            const { client } = await Client.connect(base)
            for (const name of ['a', 'b', 'c']) await client.subscribe(name)
            client.send({ event: 'pusher:subscribe', data: { channel: 'd' } })
            assert.deepEqual(decode(await client.next('pusher:subscription_error', 'd')), {
                type: 'LimitReached',
                error: 'Subscription limit reached: a connection subscribes to 3 channels at most',
                status: 4300,
            })
            await client.subscribe('a')
            client.send({ event: 'pusher:unsubscribe', data: { channel: 'a' } })
            await client.subscribe('d')
            const other = await Client.connect(base)
            await other.client.subscribe('e')
            const { body } = await api(http, 'GET', '/apps/app-id/channels')
            assert.deepEqual(Object.keys((body as { channels: object }).channels), ['b', 'c', 'd', 'e'])
            client.close()
            other.client.close()
        })
        await withServer(settings(), async ({ ws: base }) => {
            const { client } = await Client.connect(base)
            for (let index = 0; index < 100; index++) client.send({ event: 'pusher:subscribe', data: { channel: `c${index}` } })
            for (let index = 0; index < 100; index++) await client.next('pusher_internal:subscription_succeeded', `c${index}`)
            client.send({ event: 'pusher:subscribe', data: { channel: 'c100' } })
            assert.equal((decode(await client.next('pusher:subscription_error', 'c100')) as { type: string }).type, 'LimitReached')
            client.close()
        })
    })
})

describe('private, presence and cache channels, and client events', () => {
    test('private and presence channels take the application signature; any other is answered with 4009, and no subscription', async () => {
        await withServer(settings(), async ({ ws: base, http, activity }) => {
            const { client, socketId } = await Client.connect(base)
            const other = await Client.connect(base)
            assert.equal((await client.join('private-orders.1')).data, '{}')
            const member = JSON.stringify({ user_id: 1 })
            const refused = [
                { channel: 'private-orders.2', auth: 'app-key:0123' },
                { channel: 'private-orders.2' },
                { channel: 'private-orders.2', auth: null },
                signed(other.socketId, 'private-orders.2'),
                { ...signed(socketId, 'private-orders.1'), channel: 'private-orders.2' },
                { ...signed(socketId, 'presence-room', { user_id: 1 }), channel_data: JSON.stringify({ user_id: 2 }) },
                { channel: 'presence-room', ...signChannel('app-key', 'other-secret', socketId, 'presence-room', member) },
            ]
            for (const data of refused) {
                client.send({ event: 'pusher:subscribe', data })
                assert.deepEqual(decode(await client.next('pusher:error')), { code: 4009, message: 'Connection is unauthorized' })
            }
            assert.ok(activity.some((entry) => entry.kind === 'error' && entry.error.code === 4009))

            // Only the signature after the key counts, as Laravel Reverb reads it.
            const bare = signed(socketId, 'private-orders.3')
            await client.subscribe('private-orders.3', { ...bare, auth: bare.auth.split(':')[1] })
            await client.join('private-encrypted-orders.1')
            client.send({ event: 'pusher:subscribe', data: { ...signed(socketId, 'presence-room', { user_id: 1 }), channel_data: '[1]' } })
            assert.deepEqual(decode(await client.next('pusher:error')), { code: 4200, message: 'Invalid message format' })

            const { body } = await api(http, 'GET', '/apps/app-id/channels')
            assert.deepEqual(Object.keys((body as { channels: object }).channels), [
                'private-encrypted-orders.1',
                'private-orders.1',
                'private-orders.3',
            ])
            const data = JSON.stringify({ ciphertext: 'abc', nonce: 'def' })
            await api(http, 'POST', '/apps/app-id/events', { body: { name: 'Sealed', channel: 'private-encrypted-orders.1', data } })
            assert.equal((await client.next('Sealed', 'private-encrypted-orders.1')).data, data)
            client.close()
            other.client.close()
        })
    })

    test('channel_data is refused on a channel that is not a presence channel, even when the application signed it', async () => {
        await withServer(settings(), async ({ ws: base, http }) => {
            const { client, socketId } = await Client.connect(base)
            const refused = { type: 'InvalidChannelData', error: 'Channel data is accepted on presence channels only', status: 4300 }
            // Signed by the application with the channel data, so only the check on the channel's kind refuses it.
            const forged = signed(socketId, 'private-orders.1', { user_id: 'admin' })
            client.send({ event: 'pusher:subscribe', data: forged })
            assert.deepEqual(decode(await client.next('pusher:subscription_error', 'private-orders.1')), refused)
            client.send({ event: 'pusher:subscribe', data: { channel: 'news', channel_data: JSON.stringify({ user_id: 1 }) } })
            assert.deepEqual(decode(await client.next('pusher:subscription_error', 'news')), refused)
            client.send({ event: 'pusher:subscribe', data: { ...signed(socketId, 'private-encrypted-orders.1', { user_id: 1 }) } })
            assert.deepEqual(decode(await client.next('pusher:subscription_error', 'private-encrypted-orders.1')), refused)
            assert.deepEqual((await api(http, 'GET', '/apps/app-id/channels')).body, { channels: {} })
            // Without it, the same channels, and a presence channel with it, are joined as before.
            await client.join('private-orders.1')
            await client.subscribe('news')
            await client.join('presence-room', { user_id: 1 })
            client.close()
        })
    })

    test('presence channels list each user once, however many tabs; the others hear when the first tab joins and the last leaves', async () => {
        await withServer(settings(), async ({ ws: base, http }) => {
            const adaFirst = await Client.connect(base)
            const adaSecond = await Client.connect(base)
            const grace = await Client.connect(base)
            const ada = { user_id: 1, user_info: { name: 'Ada' } }

            assert.deepEqual(decode(await adaFirst.client.join('presence-room', ada)), {
                presence: { count: 1, ids: [1], hash: { 1: { name: 'Ada' } } },
            })
            assert.deepEqual(decode(await grace.client.join('presence-room', { user_id: '2', user_info: { name: 'Grace' } })), {
                presence: { count: 2, ids: [1, '2'], hash: { 1: { name: 'Ada' }, 2: { name: 'Grace' } } },
            })
            const added = await adaFirst.client.next('pusher_internal:member_added', 'presence-room')
            assert.equal(typeof added.data, 'string')
            assert.deepEqual(decode(added), { user_id: '2', user_info: { name: 'Grace' } })

            // Ada again from another tab, her id as a string: the same user, so nobody hears of her.
            assert.deepEqual(decode(await adaSecond.client.join('presence-room', { user_id: '1', user_info: { name: 'Ada' } })), {
                presence: { count: 2, ids: [1, '2'], hash: { 1: { name: 'Ada' }, 2: { name: 'Grace' } } },
            })
            assert.equal(await grace.client.quiet('pusher_internal:member_added'), true)
            assert.equal(await adaFirst.client.quiet('pusher_internal:member_added'), true)

            const get = (path: string, params?: Record<string, string>) =>
                api(http, 'GET', `/apps/app-id/${path}`, params === undefined ? {} : { params })
            assert.deepEqual(await get('channels/presence-room/users'), { status: 200, body: { users: [{ id: 1 }, { id: '2' }] } })
            assert.deepEqual(await get('channels/presence-room', { info: 'user_count,subscription_count' }), {
                status: 200,
                body: { occupied: true, user_count: 2 },
            })
            assert.deepEqual(await get('channels', { info: 'user_count' }), {
                status: 200,
                body: { channels: { 'presence-room': { user_count: 2 } } },
            })

            adaFirst.client.close()
            await adaFirst.client.closed
            assert.equal(await grace.client.quiet('pusher_internal:member_removed'), true, 'Ada is still there in her other tab')
            adaSecond.client.send({ event: 'pusher:unsubscribe', data: { channel: 'presence-room' } })
            assert.deepEqual(decode(await grace.client.next('pusher_internal:member_removed', 'presence-room')), { user_id: '1' })
            assert.deepEqual(await get('channels/presence-room/users'), { status: 200, body: { users: [{ id: '2' }] } })

            // A subscriber the application signed without a user leaves the member list unknown, as in Laravel Reverb.
            const nobody = await Client.connect(base)
            assert.deepEqual(decode(await nobody.client.subscribe('presence-room', signed(nobody.socketId, 'presence-room'))), {
                presence: { count: 0, ids: [], hash: {} },
            })
            assert.deepEqual(decode(await grace.client.next('pusher_internal:member_added', 'presence-room')), {})
            adaSecond.client.close()
            grace.client.close()
            nobody.client.close()
        })
    })

    test('cache channels replay their latest event to each new subscriber, or say there is none, while they have subscribers', async () => {
        await withServer(settings(), async ({ ws: base, http }) => {
            const first = await Client.connect(base)
            await first.client.subscribe('cache-prices')
            await first.client.next('pusher:cache_miss', 'cache-prices')
            for (const price of [1, 2]) {
                const body = { name: 'PriceChanged', channel: 'cache-prices', data: JSON.stringify({ price }) }
                await api(http, 'POST', '/apps/app-id/events', { body })
                assert.deepEqual(decode(await first.client.next('PriceChanged', 'cache-prices')), { price })
            }
            const second = await Client.connect(base)
            second.client.send({ event: 'pusher:subscribe', data: { channel: 'cache-prices' } })
            assert.deepEqual(decode(await second.client.next('PriceChanged', 'cache-prices')), { price: 2 })
            assert.deepEqual(
                second.client.log.slice(1).map((message) => message.event),
                ['pusher_internal:subscription_succeeded', 'PriceChanged'],
                'the replay comes right after subscription_succeeded',
            )
            assert.equal(await second.client.quiet('pusher:cache_miss'), true)

            // Private and presence cache channels, client events included.
            await first.client.join('private-cache-desk')
            await first.client.next('pusher:cache_miss', 'private-cache-desk')
            await second.client.join('private-cache-desk')
            await second.client.next('pusher:cache_miss', 'private-cache-desk')
            first.client.send({ event: 'client-moved', channel: 'private-cache-desk', data: { x: 3 } })
            await second.client.next('client-moved', 'private-cache-desk')
            const third = await Client.connect(base)
            await third.client.join('private-cache-desk')
            assert.deepEqual((await third.client.next('client-moved', 'private-cache-desk')).data, { x: 3 })
            await third.client.join('presence-cache-room', { user_id: 3 })
            await third.client.next('pusher:cache_miss', 'presence-cache-room')

            for (const peer of [first, second]) {
                peer.client.close()
                await peer.client.closed
            }
            await delay(20)
            await third.client.subscribe('cache-prices')
            await third.client.next('pusher:cache_miss', 'cache-prices')
            third.client.close()
        })
    })

    test('client events reach the channel other subscribers, with the sender user_id on presence; members only by default', async () => {
        await withServer(settings(), async ({ ws: base, activity }) => {
            const ada = await Client.connect(base)
            const grace = await Client.connect(base)
            const outsider = await Client.connect(base)
            await ada.client.join('presence-chat', { user_id: 1 })
            await grace.client.join('presence-chat', { user_id: 2 })

            ada.client.send({ event: 'client-typing', channel: 'presence-chat', data: { typing: true }, user_id: 99 })
            assert.deepEqual(await grace.client.next('client-typing', 'presence-chat'), {
                event: 'client-typing',
                channel: 'presence-chat',
                data: { typing: true },
                user_id: 1,
            })
            assert.equal(await ada.client.quiet('client-typing'), true, 'the sender does not hear its own event')
            ada.client.send({ event: 'client-typing', channel: 'presence-chat', data: JSON.stringify({ typing: false }) })
            assert.deepEqual((await grace.client.next('client-typing', 'presence-chat')).data, { typing: false })
            assert.ok(activity.some((entry) => entry.kind === 'whispered' && entry.event === 'client-typing' && entry.recipients === 1))

            await ada.client.join('private-chat')
            await grace.client.join('private-chat')
            grace.client.send({ event: 'client-wave', channel: 'private-chat', data: {} })
            assert.deepEqual(await ada.client.next('client-wave', 'private-chat'), {
                event: 'client-wave',
                channel: 'private-chat',
                data: {},
            })

            outsider.client.send({ event: 'client-wave', channel: 'private-chat', data: {} })
            assert.deepEqual(decode(await outsider.client.next('pusher:error')), {
                code: 4009,
                message: 'The client is not a member of the specified channel.',
            })
            await outsider.client.subscribe('news')
            outsider.client.send({ event: 'client-wave', channel: 'news', data: {} })
            assert.deepEqual(decode(await outsider.client.next('pusher:error')), {
                code: 4301,
                message: 'Client events are accepted on private and presence channels only',
            })
            assert.equal(await ada.client.quiet('client-wave'), true)
            for (const peer of [ada, grace, outsider]) peer.client.close()
        })
    })

    test('REVERB_APP_ACCEPT_CLIENT_EVENTS_FROM=all accepts them from any connection; none from no connection', async () => {
        await withServer(settings([app({ acceptClientEventsFrom: 'all' })]), async ({ ws: base }) => {
            const member = await Client.connect(base)
            const outsider = await Client.connect(base)
            await member.client.join('private-chat')
            outsider.client.send({ event: 'client-wave', channel: 'private-chat', data: { from: 'outside' } })
            assert.deepEqual((await member.client.next('client-wave', 'private-chat')).data, { from: 'outside' })
            outsider.client.send({ event: 'client-wave', channel: 'private-nobody', data: {} })
            assert.equal(await outsider.client.quiet('pusher:error'), true)
            member.client.close()
            outsider.client.close()
        })
        await withServer(settings([app({ acceptClientEventsFrom: 'none' })]), async ({ ws: base }) => {
            const { client } = await Client.connect(base)
            await client.join('private-chat')
            client.send({ event: 'client-wave', channel: 'private-chat', data: {} })
            assert.deepEqual(decode(await client.next('pusher:error')), {
                code: 4301,
                message: 'The app does not have client messaging enabled.',
            })
            client.close()
        })
    })

    test('a subscriber scaled through Redis hears of each member once, as its list left them, while held back and after', () => {
        // Scaled through Redis, another process may announce a join that the subscriber's member list already shows, or a
        // leave from before the list was made, while the subscription is being recorded or after it was told the list.
        const sent: string[] = []
        const socket = { readyState: wsOpen, send: (text: string) => sent.push(text) } as unknown as WsSocket
        const connection = new Connection(new ReverbApp(app(), () => {}), '1.1', socket, 0)
        const channel = new Channel('presence-room')
        const grace = { id: 3, key: '3', info: null }
        const { subscriber } = channel.subscribe(connection, grace, JSON.stringify({ user_id: 3 }), true)
        const added = (id: unknown) => frame('pusher_internal:member_added', JSON.stringify({ user_id: id }), 'presence-room')
        const removed = (id: unknown) => frame('pusher_internal:member_removed', { user_id: id }, 'presence-room')
        const news = frame('news', { title: 'Hello' }, 'presence-room')
        for (const text of [added(1), removed(2), added('4'), news, removed(1), added(1)]) channel.broadcast(text, null)
        assert.deepEqual(sent, [], 'held back')

        channel.release(subscriber, [{ id: 1, key: '1', info: null }, { id: 4, key: '4', info: null }, grace])
        assert.deepEqual(sent, [news, removed(1), added(1)])
        assert.equal(channel.broadcast(added('4'), null), 0, 'already in its list')
        assert.equal(channel.broadcast(removed(2), null), 0, 'never in its list')
        for (const text of [added(5), added(5), news, removed(5), removed(5)]) channel.broadcast(text, null)
        assert.deepEqual(sent.slice(3), [added(5), news, removed(5)], 'sent at once after, each change once')
    })
})

describe('the HTTP API', () => {
    test('signatures match Pusher published example, and are refused when wrong, stale or for another body', async () => {
        const body = '{"name":"foo","channels":["project-3"],"data":"{\\"some\\":\\"data\\"}"}'
        const query = new URLSearchParams(
            'auth_key=278d425bdf160c739803&auth_timestamp=1353088179&auth_version=1.0&body_md5=ec365a775a4cd0599faeb73354201b6f&auth_signature=da454824c97ba181a32ccc17a72625ba02771f50b50e1e7430e47a1f3f457e6c',
        )
        const request = { method: 'POST', path: '/apps/3/events', query, body }
        assert.equal(verifySignature('7ad3773142a6692b25b8', request, 1353088179), true)
        assert.equal(verifySignature('7ad3773142a6692b25b8', request, 1353088179 + 600), true)
        assert.equal(verifySignature('7ad3773142a6692b25b8', request, 1353088179 + 601), false)
        assert.equal(verifySignature('wrong', request, 1353088179), false)
        assert.equal(verifySignature('7ad3773142a6692b25b8', { ...request, body: `${body} ` }, 1353088179), false)
        assert.equal(verifySignature('7ad3773142a6692b25b8', { ...request, path: '/apps/4/events' }, 1353088179), false)

        await withServer(settings(), async ({ http }) => {
            const event = { name: 'E', channel: 'news', data: '{}' }
            assert.equal((await api(http, 'POST', '/apps/app-id/events', { body: event })).status, 200)
            assert.deepEqual(await api(http, 'POST', '/apps/app-id/events', { body: event, secret: 'wrong' }), {
                status: 401,
                body: 'Authentication signature invalid.',
            })
            const stale = await api(http, 'POST', '/apps/app-id/events', { body: event, timestamp: Math.floor(Date.now() / 1000) - 601 })
            assert.equal(stale.status, 401)
            assert.deepEqual(await api(http, 'POST', '/apps/other/events', { body: event }), {
                status: 404,
                body: 'No matching application for ID [other].',
            })
            const unsigned = await fetch(`${http}/apps/app-id/events`, { method: 'POST', body: JSON.stringify(event) })
            assert.equal(unsigned.status, 401)
        })
    })

    test('events: the socket_id is left out, info answers the channels details, and a body too large is refused', async () => {
        await withServer(settings(undefined, { maxRequestSize: 400 }), async ({ ws: base, http, activity }) => {
            const sender = await Client.connect(base)
            const other = await Client.connect(base)
            await sender.client.subscribe('news')
            await other.client.subscribe('news')
            await other.client.subscribe('sports')
            const answer = await api(http, 'POST', '/apps/app-id/events', {
                body: {
                    name: 'Scored',
                    channels: ['news', 'sports', 'empty', 'news'],
                    data: '{"goals":2}',
                    socket_id: sender.socketId,
                    info: 'subscription_count,occupied',
                },
            })
            assert.deepEqual(answer, {
                status: 200,
                body: {
                    channels: {
                        news: { occupied: true, subscription_count: 2 },
                        sports: { occupied: true, subscription_count: 1 },
                        empty: { occupied: false },
                    },
                },
            })
            await other.client.next('Scored', 'news')
            await other.client.next('Scored', 'sports')
            assert.equal(await other.client.quiet('Scored'), true, 'a channel named twice is sent once')
            assert.equal(await sender.client.quiet('Scored'), true)
            assert.deepEqual(
                activity
                    .filter((entry) => entry.kind === 'published')
                    .map((entry) => entry.kind === 'published' && [entry.channel, entry.recipients]),
                [
                    ['news', 1],
                    ['sports', 1],
                ],
            )
            const large = await api(http, 'POST', '/apps/app-id/events', { body: { name: 'E', channel: 'news', data: 'x'.repeat(500) } })
            assert.deepEqual(large, { status: 413, body: 'The request body is too large.' })
            sender.client.close()
            other.client.close()
        })
    })

    test('events and batches are validated as Laravel validates them, with 422 and the messages by field', async () => {
        await withServer(settings(), async ({ http }) => {
            const post = (path: string, body: unknown) => api(http, 'POST', `/apps/app-id/${path}`, { body })
            assert.deepEqual(await post('events', {}), {
                status: 422,
                body: {
                    name: ['The name field is required.'],
                    data: ['The data field is required.'],
                    channels: ['The channels field is required when channel is not present.'],
                    channel: ['The channel field is required when channels is not present.'],
                },
            })
            assert.deepEqual(await post('events', { name: 1, data: {}, channels: 'news', socket_id: 3, info: true }), {
                status: 422,
                body: {
                    name: ['The name field must be a string.'],
                    data: ['The data field must be a string.'],
                    channels: ['The channels field must be an array.'],
                    socket_id: ['The socket id field must be a string.'],
                    info: ['The info field must be a string.'],
                },
            })
            assert.deepEqual(await post('events', { name: 'E', data: '{}', channels: ['ok', 7] }), {
                status: 422,
                body: { 'channels.1': ['The channels.1 field must be a string.'] },
            })
            assert.deepEqual(await post('events', '[1]'), { status: 400, body: 'The request body must be a JSON object.' })
            assert.deepEqual(await post('batch_events', {}), { status: 422, body: { batch: ['The batch field is required.'] } })
            assert.deepEqual(await post('batch_events', { batch: {} }), {
                status: 422,
                body: { batch: ['The batch field must be an array.'] },
            })
            assert.deepEqual(await post('batch_events', { batch: [{ name: 'E', data: '{}', channel: 'a' }, { channel: 3 }] }), {
                status: 422,
                body: {
                    'batch.1.name': ['The batch.1.name field is required.'],
                    'batch.1.data': ['The batch.1.data field is required.'],
                    'batch.1.channel': ['The batch.1.channel field must be a string.'],
                },
            })
        })
    })

    test('a channel the API names must have a channel name: events, batches and channel queries refuse any other', async () => {
        await withServer(settings(), async ({ ws: base, http }) => {
            const { client } = await Client.connect(base)
            await client.subscribe('foo')
            const post = (path: string, body: unknown) => api(http, 'POST', `/apps/app-id/${path}`, { body })
            assert.deepEqual(await post('events', { name: 'E', data: '{}', channel: 'foo:users' }), {
                status: 422,
                body: { channel: ['The channel field format is invalid.'] },
            })
            assert.deepEqual(await post('events', { name: 'E', data: '{}', channels: ['foo', 'foo bar', 'x'.repeat(5000)] }), {
                status: 422,
                body: {
                    'channels.1': ['The channels.1 field format is invalid.'],
                    'channels.2': ['The channels.2 field format is invalid.'],
                },
            })
            assert.deepEqual(await post('batch_events', { batch: [{ name: 'E', data: '{}', channel: 'foo\u0000' }] }), {
                status: 422,
                body: { 'batch.0.channel': ['The batch.0.channel field format is invalid.'] },
            })
            assert.equal(await client.quiet('E'), true, 'nothing was published')
            const refused = { status: 400, body: 'The channel name is invalid.' }
            assert.deepEqual(await api(http, 'GET', '/apps/app-id/channels/foo:users'), refused)
            assert.deepEqual(await api(http, 'GET', '/apps/app-id/channels/foo%20bar'), refused)
            assert.deepEqual(await api(http, 'GET', '/apps/app-id/channels/presence-room:users/users'), refused)
            assert.deepEqual((await api(http, 'GET', '/apps/app-id/channels/foo')).body, { occupied: true })
            client.close()
        })
    })

    test('batch_events publishes each event to its channel, and answers info for those that ask', async () => {
        await withServer(settings(), async ({ ws: base, http }) => {
            const { client, socketId } = await Client.connect(base)
            await client.subscribe('a')
            await client.subscribe('b')
            const batch = [
                { name: 'One', channel: 'a', data: '1' },
                { name: 'Two', channel: 'b', data: '2', socket_id: socketId },
                { name: 'Three', channel: 'b', data: '3' },
            ]
            assert.deepEqual(await api(http, 'POST', '/apps/app-id/batch_events', { body: { batch } }), {
                status: 200,
                body: { batch: {} },
            })
            assert.deepEqual(await client.next('One', 'a'), { event: 'One', data: '1', channel: 'a' })
            await client.next('Three', 'b')
            assert.equal(await client.quiet('Two'), true)
            const info = await api(http, 'POST', '/apps/app-id/batch_events', {
                body: {
                    batch: [
                        { name: 'Four', channel: 'a', data: '4', info: 'subscription_count' },
                        { name: 'Five', channel: 'c', data: '5' },
                    ],
                },
            })
            assert.deepEqual(info, { status: 200, body: { batch: [{ subscription_count: 1 }, {}] } })
            client.close()
        })
    })

    test('channels, one channel, users and connections answer what is subscribed', async () => {
        await withServer(settings(), async ({ ws: base, http }) => {
            const first = await Client.connect(base)
            const second = await Client.connect(base)
            const idle = await Client.connect(base)
            await first.client.subscribe('orders.1')
            await first.client.subscribe('news')
            await second.client.subscribe('orders.2')
            await second.client.subscribe('news')
            const get = (path: string, params?: Record<string, string>) =>
                api(http, 'GET', `/apps/app-id/${path}`, params === undefined ? {} : { params })
            assert.deepEqual(await get('channels'), { status: 200, body: { channels: { news: {}, 'orders.1': {}, 'orders.2': {} } } })
            assert.deepEqual(await get('channels', { filter_by_prefix: 'orders.', info: 'subscription_count' }), {
                status: 200,
                body: { channels: { 'orders.1': { subscription_count: 1 }, 'orders.2': { subscription_count: 1 } } },
            })
            assert.deepEqual(await get('channels/news', { info: 'subscription_count' }), {
                status: 200,
                body: { occupied: true, subscription_count: 2 },
            })
            assert.deepEqual(await get('channels/nobody'), { status: 200, body: { occupied: false } })
            assert.deepEqual(await get('channels/news/users'), { status: 400, body: {} })
            assert.deepEqual(await get('channels/presence-room/users'), { status: 404, body: {} })
            assert.deepEqual(await get('connections'), { status: 200, body: { connections: 2 } })
            first.client.close()
            await first.client.closed
            await delay(20)
            assert.deepEqual(await get('channels'), { status: 200, body: { channels: { news: {}, 'orders.2': {} } } })
            second.client.close()
            idle.client.close()
        })
    })

    test('terminate_connections closes the connections of a presence user, and the others hear the user left', async () => {
        await withServer(settings(), async ({ ws: base, http }) => {
            const ada = [await Client.connect(base), await Client.connect(base)]
            const grace = await Client.connect(base)
            for (const tab of ada) await tab.client.join('presence-room', { user_id: 7 })
            await ada[0]!.client.subscribe('news')
            await grace.client.join('presence-room', { user_id: 8 })
            assert.deepEqual(await api(http, 'POST', '/apps/app-id/users/7/terminate_connections', { body: {} }), { status: 200, body: {} })
            for (const tab of ada) assert.equal((await tab.client.closed).code, 1000)
            assert.deepEqual(decode(await grace.client.next('pusher_internal:member_removed', 'presence-room')), { user_id: 7 })
            assert.deepEqual(await api(http, 'GET', '/apps/app-id/channels/presence-room/users'), {
                status: 200,
                body: { users: [{ id: 8 }] },
            })
            assert.deepEqual(await api(http, 'GET', '/apps/app-id/connections'), { status: 200, body: { connections: 1 } })
            assert.deepEqual(await api(http, 'GET', '/apps/app-id/channels'), { status: 200, body: { channels: { 'presence-room': {} } } })
            assert.deepEqual(await api(http, 'POST', '/apps/app-id/users/9/terminate_connections'), { status: 200, body: {} })
            assert.equal((await api(http, 'POST', '/apps/app-id/users/8/terminate_connections', { secret: 'wrong' })).status, 401)
            assert.equal((await fetch(`${http}/apps/app-id/users/8/terminate_connections`)).status, 405)
            grace.client.close()
        })
    })

    test('/up answers while it runs; other paths, and malformed ones, 404 and other methods 405', async () => {
        await withServer(settings(), async ({ http }) => {
            const up = await fetch(`${http}/up`)
            assert.equal(up.status, 200)
            assert.deepEqual(await up.json(), { health: 'OK' })
            assert.equal((await fetch(`${http}/elsewhere`)).status, 404)
            assert.equal((await fetch(`${http}/apps/%E0%A4%A/channels`)).status, 404)
            const wrong = await fetch(`${http}/apps/app-id/events`)
            assert.equal(wrong.status, 405)
            assert.equal(wrong.headers.get('allow'), 'POST')
        })
    })

    test('REVERB_SERVER_PATH puts every route under it; signatures cover the path with or without it', async () => {
        await withServer(settings(undefined, { path: '/reverb/' }), async ({ ws: base, http }) => {
            const { client } = await Client.connect(`${base}/reverb`)
            await client.subscribe('news')
            const event = { name: 'E', channel: 'news', data: '{}' }
            assert.equal((await api(http, 'POST', '/apps/app-id/events', { body: event, prefix: '/reverb' })).status, 200)
            assert.equal((await api(http, 'POST', '/apps/app-id/events', { body: event, prefix: '/reverb', signPrefix: true })).status, 200)
            await client.next('E', 'news')
            await client.next('E', 'news')
            assert.equal((await fetch(`${http}/reverb/up`)).status, 200)
            assert.equal((await fetch(`${http}/up`)).status, 404)
            assert.equal((await api(http, 'POST', '/apps/app-id/events', { body: event })).status, 404)
            await assert.rejects(Client.open(`${base}/app/app-key`), /404/)
            client.close()
        })
    })
})

describe('the application publishing through it', () => {
    const basePath = join(import.meta.dirname, '..', 'fixtures', 'broadcast-app')
    const env = { LOG_CHANNEL: 'null', DB_CONNECTION: 'sqlite', DB_DATABASE: ':memory:', CACHE_STORE: 'memory', QUEUE_CONNECTION: 'sync' }
    const application = () =>
        Application.configure({ basePath })
            .withRouting((routing) => {
                routing.web((route) => {
                    route.post('/announce', async () => {
                        await Announcement.dispatch({ text: 'hello', rooms: [1] }, { toOthers: true })
                        return json({ announced: true })
                    })
                    route.post('/orders/{order}/ship', async (request) => {
                        const orderId = Number(request.param('order'))
                        await OrderShipped.dispatch({ orderId, userId: 1, trackingUrl: `https://track.example/${orderId}` })
                        return json({ shipped: true })
                    })
                })
                routing.channels(channels)
            })
            .create()

    /** The fixture application, broadcasting through the reverb connection to the server on `port`. */
    const connected = (port: number) =>
        createTestApp(application(), {
            env: {
                ...env,
                BROADCAST_CONNECTION: 'reverb',
                REVERB_APP_ID: 'app-id',
                REVERB_APP_KEY: 'app-key',
                REVERB_APP_SECRET: 'app-secret',
                REVERB_HOST: '127.0.0.1',
                REVERB_PORT: String(port),
            },
        })

    test('a dispatched event reaches subscribers through the reverb connection, leaving out the sender; channel queries answer', async () => {
        await withServer(settings(), async ({ ws: base, server }) => {
            const instance = await connected(server.address!.port)
            try {
                const sender = await Client.connect(base)
                const other = await Client.connect(base)
                await sender.client.subscribe('announcements')
                await other.client.subscribe('announcements')
                ;(await instance.withHeaders({ 'x-socket-id': sender.socketId }).post('/announce')).assertOk()
                const event = await other.client.next('announcements.made', 'announcements')
                assert.deepEqual(decode(event), { text: 'hello', rooms: [1] })
                assert.equal(await sender.client.quiet('announcements.made'), true)

                await instance.app.scope(async () => {
                    const { client } = instance.app.resolve(BroadcastManager).connection('reverb') as unknown as { client: PusherClient }
                    assert.deepEqual(await client.channels({ info: ['subscription_count'] }), { announcements: { subscription_count: 2 } })
                    assert.deepEqual(await client.channel('announcements', ['subscription_count']), {
                        occupied: true,
                        subscription_count: 2,
                    })
                    await client.triggerBatch([{ channel: 'announcements', name: 'Batched', data: '{"n":1}' }])
                })
                await other.client.next('Batched', 'announcements')
                sender.client.close()
                other.client.close()
            } finally {
                await instance.app.close()
            }
        })
    })
})

describe('pusher-js and Laravel Echo', () => {
    const basePath = join(import.meta.dirname, '..', 'fixtures', 'broadcast-app')
    const env = { LOG_CHANNEL: 'null', DB_CONNECTION: 'sqlite', DB_DATABASE: ':memory:', CACHE_STORE: 'memory', QUEUE_CONNECTION: 'sync' }
    const application = () =>
        Application.configure({ basePath })
            .withRouting((routing) => {
                routing.web((route) => {
                    route.post('/announce', async () => {
                        await Announcement.dispatch({ text: 'hello', rooms: [1] })
                        return json({ announced: true })
                    })
                    route.post('/orders/{order}/ship', async (request) => {
                        const orderId = Number(request.param('order'))
                        await OrderShipped.dispatch({ orderId, userId: 1, trackingUrl: `https://track.example/${orderId}` })
                        return json({ shipped: true })
                    })
                })
                routing.channels(channels)
            })
            .create()

    interface EchoChannel {
        subscribed(callback: () => void): unknown
        error(callback: (error: unknown) => void): unknown
    }

    /** What `register` calls back with, within two seconds. */
    function once<T>(register: (resolve: (value: T) => void, reject: (error: Error) => void) => unknown, what = 'callback'): Promise<T> {
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error(`No ${what} within 2 s.`)), 2000)
            register(
                (value) => {
                    clearTimeout(timer)
                    resolve(value)
                },
                (error) => {
                    clearTimeout(timer)
                    reject(error)
                },
            )
        })
    }

    /** Resolves once Echo's subscription succeeds; rejects when the auth endpoint refuses it. */
    const subscribed = (channel: EchoChannel) =>
        once<void>((resolve, reject) => {
            channel.subscribed(() => resolve())
            channel.error((error) => reject(new Error(JSON.stringify(error))))
        }, 'subscription')

    /** Echo in Node, as a browser runs it, authorizing through the application's /broadcasting/auth as `user`. */
    function echoFor(instance: TestApplication, user: User, port: number) {
        return new Echo({
            broadcaster: 'reverb',
            key: 'app-key',
            wsHost: '127.0.0.1',
            wsPort: port,
            forceTLS: false,
            enabledTransports: ['ws'],
            withoutInterceptors: true,
            Pusher,
            channelAuthorization: {
                customHandler: (
                    params: { socketId: string; channelName: string },
                    callback: (error: Error | null, data: { auth: string; channel_data?: string } | null) => void,
                ) => {
                    const form = { socket_id: params.socketId, channel_name: params.channelName }
                    instance
                        .actingAs(user)
                        .post('/broadcasting/auth', { form })
                        .then((response) =>
                            response.status === 200
                                ? callback(null, response.json() as { auth: string; channel_data?: string })
                                : callback(new Error(`The auth endpoint answered ${response.status}.`), null),
                        )
                },
            },
        } as never)
    }

    test('Echo subscribes to public, private and presence channels through the application, and receives what it dispatches', async () => {
        await withServer(settings(), async ({ server }) => {
            const port = server.address!.port
            const instance = await createTestApp(application(), {
                env: {
                    ...env,
                    BROADCAST_CONNECTION: 'reverb',
                    REVERB_APP_ID: 'app-id',
                    REVERB_APP_KEY: 'app-key',
                    REVERB_APP_SECRET: 'app-secret',
                    REVERB_HOST: '127.0.0.1',
                    REVERB_PORT: String(port),
                },
            })
            const echoes: ReturnType<typeof echoFor>[] = []
            try {
                const people = await instance.app.scope(async () => {
                    await createUsersTable()
                    const user = (name: string, email: string) => User.create({ name, email, password: new Password('secret-password') })
                    return {
                        ada: await user('Ada Lovelace', 'ada@example.com'),
                        alan: await user('Alan Turing', 'alan@example.com'),
                        grace: await user('Grace Hopper', 'grace@example.com'),
                    }
                })
                const connect = (user: User) => {
                    const echo = echoFor(instance, user, port)
                    echoes.push(echo)
                    return echo
                }
                const ada = connect(people.ada)
                const alan = connect(people.alan)
                const grace = connect(people.grace)
                const member = (user: User) => ({ id: user.id, name: user.name, room: '1' })

                const announcements = ada.channel('announcements')
                const orders = ada.private(`orders.${people.ada.id * 100}`)
                const room = ada.join('rooms.1')
                const here = once<unknown[]>((resolve) => room.here(resolve))
                await Promise.all([subscribed(announcements), subscribed(orders), subscribed(room)])
                assert.deepEqual(await here, [member(people.ada)])

                const joining = once<unknown>((resolve) => room.joining(resolve))
                const alanRoom = alan.join('rooms.1')
                await subscribed(alanRoom)
                assert.deepEqual(await joining, member(people.alan))
                await assert.rejects(subscribed(grace.join('rooms.1')), /AuthError/)
                await assert.rejects(subscribed(grace.private(`orders.${people.ada.id * 100}`)), /AuthError/)

                const whispered = once<unknown>((resolve) => room.listenForWhisper('typing', resolve))
                alanRoom.whisper('typing', { name: 'Alan' })
                assert.deepEqual(await whispered, { name: 'Alan' })

                const shipped = once<unknown>((resolve) => orders.listen('.OrderShipped', resolve))
                const announced = once<unknown>((resolve) => announcements.listen('.announcements.made', resolve))
                const inRoom = once<unknown>((resolve) => room.listen('.announcements.made', resolve))
                ;(await instance.post(`/orders/${people.ada.id * 100}/ship`)).assertOk()
                ;(await instance.post('/announce')).assertOk()
                assert.deepEqual(await shipped, {
                    orderId: people.ada.id * 100,
                    trackingUrl: `https://track.example/${people.ada.id * 100}`,
                })
                assert.deepEqual(await announced, { text: 'hello', rooms: [1] })
                assert.deepEqual(await inRoom, { text: 'hello', rooms: [1] })

                // A notification's broadcast reaches Echo's notification() on the user's own channel.
                const own = ada.private(`auth_users.${people.ada.id}`)
                await subscribed(own)
                await assert.rejects(subscribed(grace.private(`auth_users.${people.ada.id}`)), /AuthError/)
                const notified = once<Record<string, unknown>>((resolve) => own.notification(resolve), 'notification')
                const Shipped = defineNotification({
                    name: 'orders.shipped',
                    via: ['broadcast'],
                    broadcast: (_user: User, data: { orderId: number }) => ({ orderId: data.orderId }),
                })
                await instance.app.scope(() => notify(people.ada, Shipped.with({ orderId: 7 })))
                const notification = await notified
                assert.match(String(notification.id), /^[0-9A-HJKMNP-TV-Z]{26}$/)
                assert.deepEqual(notification, { orderId: 7, id: notification.id, type: 'orders.shipped' })

                const leaving = once<unknown>((resolve) => room.leaving(resolve))
                alan.leave('rooms.1')
                assert.deepEqual(await leaving, member(people.alan))
            } finally {
                for (const echo of echoes) echo.disconnect()
                await instance.app.close()
            }
        })
    })
})

describe('the settings and the command', () => {
    test('one application comes from REVERB_APP_*, allowed from the host of APP_URL; none without REVERB_APP_ID', () => {
        const read = (values: Record<string, string>) => frameworkConfig(createEnv(values)).config.reverb
        assert.deepEqual(read({}).apps, [])
        const config = read({
            APP_URL: 'https://shop.test',
            REVERB_APP_ID: 'id',
            REVERB_APP_KEY: 'key',
            REVERB_APP_SECRET: 'secret',
            REVERB_APP_PING_INTERVAL: '2m',
            REVERB_APP_MAX_CONNECTIONS: '500',
            REVERB_SERVER_PATH: '/reverb',
        })
        assert.deepEqual(config.server, {
            host: '0.0.0.0',
            port: 8080,
            path: '/reverb',
            maxRequestSize: 65_536,
            scaling: { enabled: false, channel: 'reverb', connection: 'default' },
        })
        assert.deepEqual(read({ REVERB_SCALING_ENABLED: 'true', REVERB_SCALING_CHANNEL: 'shop' }).server.scaling, {
            enabled: true,
            channel: 'shop',
            connection: 'default',
        })
        const only = config.apps[0]!
        assert.deepEqual(
            [only.id, only.key, only.secret, only.allowedOrigins, only.maxConnections],
            ['id', 'key', 'secret', ['shop.test'], 500],
        )
        assert.equal(only.pingInterval.total('seconds'), 120)
        assert.equal(only.activityTimeout.total('seconds'), 30)
        assert.equal(only.maxMessageSize, 10_000)
        assert.equal(only.maxSubscriptions, 100)
        assert.equal(read({ REVERB_APP_ID: 'id', REVERB_APP_MAX_SUBSCRIPTIONS: '500' }).apps[0]!.maxSubscriptions, 500)
        assert.equal(only.acceptClientEventsFrom, 'members')
        assert.equal(read({ REVERB_APP_ID: 'id', REVERB_APP_ACCEPT_CLIENT_EVENTS_FROM: 'none' }).apps[0]!.acceptClientEventsFrom, 'none')
        assert.equal(read({ REVERB_APP_ID: 'id', REVERB_APP_ALLOWED_ORIGINS: '*' }).apps[0]!.allowedOrigins[0], '*')
    })

    test('the server refuses settings that cannot work', () => {
        assert.throws(() => new ReverbServer({ config: settings([]), ws }), /no application to serve. Set REVERB_APP_ID/)
        assert.throws(
            () => new ReverbServer({ config: settings([app({ key: '', secret: '' })]), ws }),
            /has no REVERB_APP_KEY, REVERB_APP_SECRET/,
        )
        assert.throws(
            () => new ReverbServer({ config: settings([app(), app({ key: 'other' })]), ws }),
            /Two applications have the id "app-id"/,
        )
        assert.throws(
            () => new ReverbServer({ config: settings([app({ maxSubscriptions: 0 })]), ws }),
            /has REVERB_APP_MAX_SUBSCRIPTIONS 0; it takes at least 1 channel/,
        )
    })

    test('reverb:start serves until stopped, then tells each connection to reconnect; --debug prints what happens', async () => {
        const instance = await createTestApp(Application.configure({ basePath: import.meta.dirname }).create(), {
            env: {
                LOG_CHANNEL: 'null',
                REVERB_APP_ID: 'app-id',
                REVERB_APP_KEY: 'app-key',
                REVERB_APP_SECRET: 'app-secret',
                REVERB_APP_ALLOWED_ORIGINS: '*,example.*',
            },
        })
        try {
            const stop = new AbortController()
            let output = ''
            let listening!: (port: string) => void
            const port = new Promise<string>((resolve) => {
                listening = resolve
            })
            const run = instance.app.console.run(['reverb:start', '--host=127.0.0.1', '--port=0', '--debug'], {
                stdout: (text) => {
                    output += text
                    const found = /listens on 127\.0\.0\.1:(\d+) for app-id/.exec(text)
                    if (found) listening(found[1]!)
                },
                stderr: (text) => {
                    output += text
                },
                signal: stop.signal,
            })
            const { client, socketId } = await Client.connect(`ws://127.0.0.1:${await port}`)
            await client.subscribe('news')
            stop.abort()
            assert.equal(await run, 0, output)
            assert.deepEqual(decode(await client.next('pusher:error')), { code: 4200, message: 'Server is shutting down' })
            assert.equal((await client.closed).code, 4200)
            assert.match(output, new RegExp(`Connection ${socketId.replace('.', '\\.')} opened\\.`))
            assert.match(output, /subscribed to news\./)
            assert.match(output, /The WebSocket server stopped\./)
            assert.match(output, /allows the origin "example\.\*", which matches the hosts of other sites too/)
        } finally {
            await instance.app.close()
        }
    })

    test('reverb:start says what is missing without an application', async () => {
        const instance = await createTestApp(Application.configure({ basePath: import.meta.dirname }).create(), {
            env: { LOG_CHANNEL: 'null' },
        })
        try {
            const result = await instance.command('reverb:start')
            assert.equal(result.exitCode, 1)
            assert.match(result.errorOutput, /no application to serve\. Set REVERB_APP_ID, REVERB_APP_KEY and REVERB_APP_SECRET\./)
        } finally {
            await instance.app.close()
        }
    })

    test('every server reports what happens on the mimar:reverb.activity channel, for counting it', async () => {
        const seen: ReverbActivity[] = []
        const listener = (entry: unknown) => seen.push(entry as ReverbActivity)
        diagnostics.subscribe('mimar:reverb.activity', listener)
        try {
            await withServer(settings(), async ({ ws: base }) => {
                const { client, socketId } = await Client.connect(base)
                await client.subscribe('news')
                assert.deepEqual(
                    seen.filter((entry) => 'socket' in entry && entry.socket === socketId).map((entry) => entry.kind),
                    ['connected', 'received', 'subscribed'],
                )
                client.close()
            })
        } finally {
            diagnostics.unsubscribe('mimar:reverb.activity', listener)
        }
    })

    test('--debug lines say what happened', () => {
        assert.equal(
            describeActivity({ kind: 'published', app: 'a', event: 'OrderShipped', channel: 'news', recipients: 1 }),
            'Event "OrderShipped" sent on news to 1 connection.',
        )
        assert.equal(
            describeActivity({
                kind: 'whispered',
                app: 'a',
                socket: '1.2',
                event: 'client-typing',
                channel: 'presence-chat',
                recipients: 2,
            }),
            'Client event "client-typing" from 1.2 sent on presence-chat to 2 connections.',
        )
        assert.equal(
            describeActivity({
                kind: 'refused',
                app: null,
                origin: 'https://evil.test',
                error: { code: 4009, message: 'Origin not allowed' },
            }),
            'Connection refused from https://evil.test: Origin not allowed (4009).',
        )
    })
})
