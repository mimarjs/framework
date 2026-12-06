// The WebSocket server, driven by a raw WebSocket client and plain HTTP: the connection (handshake, unknown apps,
// origins, the connection limit, pings, idle connections, message size, invalid messages, the rate limit); public
// channels (subscribing, leaving, names, channels it does not serve, client events); the signed HTTP API (events,
// batches, validation, signatures, sizes, channel queries, health, a path prefix); the application's broadcaster
// publishing through it end to end; and the reverb:start command.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { Application } from 'mimarjs'
import { BroadcastManager, type PusherClient, signedQuery } from 'mimarjs/broadcast'
import { frameworkConfig } from '../../src/config/index.ts'
import { createEnv } from '../../src/env/index.ts'
import { json } from 'mimarjs/http'
import { createTestApp } from 'mimarjs/testing'
import WebSocket from 'ws'
import type { ReverbAppConfig, ReverbConfig } from '../../src/config/index.ts'
import { describeActivity } from '../../src/foundation/reverb-commands.ts'
import { loadWs, originAllowed, type ReverbActivity, ReverbServer, verifySignature } from '../../src/reverb/index.ts'
import { Announcement } from '../fixtures/broadcast-app/app/events/announcement.ts'

const ws = loadWs(import.meta.dirname)!

function app(overrides: Partial<ReverbAppConfig> = {}): ReverbAppConfig {
    return {
        id: 'app-id',
        key: 'app-key',
        secret: 'app-secret',
        allowedOrigins: ['*'],
        pingInterval: Temporal.Duration.from({ seconds: 60 }),
        activityTimeout: Temporal.Duration.from({ seconds: 30 }),
        maxMessageSize: 10_000,
        maxConnections: null,
        rateLimiting: { enabled: false, maxAttempts: 60, decay: Temporal.Duration.from({ seconds: 1 }), terminate: false },
        ...overrides,
    }
}

function settings(apps: ReverbAppConfig[] = [app()], server: Partial<ReverbConfig['server']> = {}): ReverbConfig {
    return { server: { host: '127.0.0.1', port: 0, path: '', maxRequestSize: 65_536, ...server }, apps }
}

interface Running {
    readonly server: ReverbServer
    readonly http: string
    readonly ws: string
    readonly activity: ReverbActivity[]
}

async function withServer(config: ReverbConfig, body: (running: Running) => Promise<void>): Promise<void> {
    const activity: ReverbActivity[] = []
    const server = new ReverbServer({ config, ws, activity: (entry) => activity.push(entry) })
    const address = await server.listen()
    try {
        await body({ server, http: `http://127.0.0.1:${address.port}`, ws: `ws://127.0.0.1:${address.port}`, activity })
    } finally {
        await server.close()
    }
}

interface Message {
    readonly event: string
    readonly data?: unknown
    readonly channel?: string
    readonly [field: string]: unknown
}

/** A raw WebSocket client that keeps what it receives, to wait for. */
class Client {
    readonly received: Message[] = []
    readonly #waiting: { test: (message: Message) => boolean; resolve: (message: Message) => void }[] = []
    readonly socket: WebSocket
    readonly closed: Promise<{ code: number; reason: string }>
    pings = 0

    constructor(socket: WebSocket) {
        this.socket = socket
        socket.on('message', (data) => {
            const message = JSON.parse(String(data)) as Message
            const waiter = this.#waiting.findIndex((entry) => entry.test(message))
            if (waiter === -1) this.received.push(message)
            else this.#waiting.splice(waiter, 1)[0]!.resolve(message)
        })
        socket.on('ping', () => {
            this.pings++
        })
        this.closed = new Promise((resolve) => socket.on('close', (code, reason) => resolve({ code, reason: String(reason) })))
    }

    static async open(url: string, options: { origin?: string } = {}): Promise<Client> {
        const socket = new WebSocket(url, options.origin === undefined ? {} : { origin: options.origin })
        const client = new Client(socket)
        await new Promise<void>((resolve, reject) => {
            socket.once('open', () => resolve())
            socket.once('error', reject)
        })
        return client
    }

    /** Connects to the app with `key` and waits for pusher:connection_established. */
    static async connect(base: string, key = 'app-key', options: { origin?: string } = {}): Promise<{ client: Client; socketId: string }> {
        const client = await Client.open(`${base}/app/${key}?protocol=7&client=js&version=8.4.0&flash=false`, options)
        const established = await client.next('pusher:connection_established')
        return { client, socketId: (JSON.parse(established.data as string) as { socket_id: string }).socket_id }
    }

    send(message: object | string): void {
        this.socket.send(typeof message === 'string' ? message : JSON.stringify(message))
    }

    /** The next message with this event (the first already received, or the next to come), within two seconds. */
    next(event: string, channel?: string): Promise<Message> {
        const test = (message: Message) => message.event === event && (channel === undefined || message.channel === channel)
        const at = this.received.findIndex(test)
        if (at !== -1) return Promise.resolve(this.received.splice(at, 1)[0]!)
        return new Promise((resolve, reject) => {
            const timer = setTimeout(
                () => reject(new Error(`No ${event} message within 2 s. Received: ${JSON.stringify(this.received)}`)),
                2000,
            )
            this.#waiting.push({
                test,
                resolve: (message) => {
                    clearTimeout(timer)
                    resolve(message)
                },
            })
        })
    }

    async subscribe(channel: string): Promise<void> {
        this.send({ event: 'pusher:subscribe', data: { auth: '', channel } })
        await this.next('pusher_internal:subscription_succeeded', channel)
    }

    /** Lets messages in flight arrive, then says whether any with this event came. */
    async quiet(event: string): Promise<boolean> {
        await delay(100)
        return !this.received.some((message) => message.event === event)
    }

    close(): void {
        this.socket.close()
    }
}

function decode(message: Message): unknown {
    return JSON.parse(message.data as string)
}

/** A signed HTTP API request, as Pusher's libraries sign it. */
async function api(
    base: string,
    method: 'GET' | 'POST',
    path: string,
    options: {
        body?: unknown
        params?: Record<string, string>
        secret?: string
        timestamp?: number
        prefix?: string
        signPrefix?: boolean
    } = {},
): Promise<{ status: number; body: unknown }> {
    const body = options.body === undefined ? null : typeof options.body === 'string' ? options.body : JSON.stringify(options.body)
    const prefix = options.prefix ?? ''
    const query = signedQuery({
        method,
        path: options.signPrefix === true ? `${prefix}${path}` : path,
        key: 'app-key',
        secret: options.secret ?? 'app-secret',
        body,
        timestamp: options.timestamp ?? Math.floor(Date.now() / 1000),
        ...(options.params === undefined ? {} : { params: options.params }),
    })
    const response = await fetch(`${base}${prefix}${path}?${query}`, {
        method,
        ...(body === null ? {} : { body, headers: { 'content-type': 'application/json' } }),
    })
    const text = await response.text()
    let parsed: unknown = text
    try {
        parsed = JSON.parse(text)
    } catch {}
    return { status: response.status, body: parsed }
}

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

    test('private and presence channels, empty and too-long names get a subscription_error, and no subscription', async () => {
        await withServer(settings(), async ({ ws: base, http }) => {
            const { client } = await Client.connect(base)
            for (const channel of ['private-orders.1', 'presence-rooms.1']) {
                client.send({ event: 'pusher:subscribe', data: { channel, auth: 'app-key:abc' } })
                const error = await client.next('pusher:subscription_error', channel)
                assert.deepEqual(decode(error), { type: 'AuthError', error: 'This server serves public channels only', status: 4300 })
            }
            const long = 'x'.repeat(165)
            client.send({ event: 'pusher:subscribe', data: { channel: long } })
            assert.deepEqual(decode(await client.next('pusher:subscription_error', long)), {
                type: 'InvalidChannelName',
                error: 'Channel name is too long',
                status: 4300,
            })
            await client.subscribe('x'.repeat(164))
            const { body } = await api(http, 'GET', '/apps/app-id/channels')
            assert.deepEqual(Object.keys((body as { channels: object }).channels), ['x'.repeat(164)])
            client.close()
        })
    })

    test('client events are refused: on public channels, and on channels the connection is not a member of', async () => {
        await withServer(settings(), async ({ ws: base }) => {
            const { client } = await Client.connect(base)
            await client.subscribe('news')
            client.send({ event: 'client-typing', channel: 'news', data: {} })
            assert.deepEqual(decode(await client.next('pusher:error')), {
                code: 4301,
                message: 'Client events are accepted on private and presence channels only',
            })
            client.send({ event: 'client-typing', channel: 'private-chat', data: {} })
            assert.deepEqual(decode(await client.next('pusher:error')), { code: 4009, message: 'Connection is unauthorized' })
            client.close()
        })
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
                })
            })
            .create()

    test('a dispatched event reaches subscribers through the reverb connection, leaving out the sender; channel queries answer', async () => {
        await withServer(settings(), async ({ ws: base, server }) => {
            const port = String(server.address!.port)
            const instance = await createTestApp(application(), {
                env: {
                    ...env,
                    BROADCAST_CONNECTION: 'reverb',
                    REVERB_APP_ID: 'app-id',
                    REVERB_APP_KEY: 'app-key',
                    REVERB_APP_SECRET: 'app-secret',
                    REVERB_HOST: '127.0.0.1',
                    REVERB_PORT: port,
                },
            })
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
        assert.deepEqual(config.server, { host: '0.0.0.0', port: 8080, path: '/reverb', maxRequestSize: 65_536 })
        const only = config.apps[0]!
        assert.deepEqual(
            [only.id, only.key, only.secret, only.allowedOrigins, only.maxConnections],
            ['id', 'key', 'secret', ['shop.test'], 500],
        )
        assert.equal(only.pingInterval.total('seconds'), 120)
        assert.equal(only.activityTimeout.total('seconds'), 30)
        assert.equal(only.maxMessageSize, 10_000)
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
    })

    test('reverb:start serves until stopped, then tells each connection to reconnect; --debug prints what happens', async () => {
        const instance = await createTestApp(Application.configure({ basePath: import.meta.dirname }).create(), {
            env: {
                LOG_CHANNEL: 'null',
                REVERB_APP_ID: 'app-id',
                REVERB_APP_KEY: 'app-key',
                REVERB_APP_SECRET: 'app-secret',
                REVERB_APP_ALLOWED_ORIGINS: '*',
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

    test('--debug lines say what happened', () => {
        assert.equal(
            describeActivity({ kind: 'published', app: 'a', event: 'OrderShipped', channel: 'news', recipients: 1 }),
            'Event "OrderShipped" sent on news to 1 connection.',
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
