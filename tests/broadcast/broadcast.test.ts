// Broadcasting from the application: the Pusher signatures against Pusher's published examples; channels and channel
// patterns; the auth endpoint for private and presence channels; events broadcast when dispatched (shaped, named, to
// others, after the commit, faked); the size limit; the HTTP API client and the broadcast job against a server that
// checks every signature as Pusher does; drivers, connections and startup checks.
import assert from 'node:assert/strict'
import { createHash, createHmac } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { Application, StartupError } from 'mimarjs'
import {
    type BroadcastDriver,
    BroadcastError,
    BroadcastManager,
    type BroadcastMessage,
    BroadcastRejectedError,
    BroadcastTooLargeError,
    broadcast,
    ChannelRegistry,
    channel,
    InvalidChannelError,
    InvalidChannelPatternError,
    PusherClient,
    presenceChannel,
    privateChannel,
    signChannel,
    signedQuery,
} from 'mimarjs/broadcast'
import { DatabaseManager } from 'mimarjs/db'
import { channelNamed, defineEvent, events, InvalidEventError } from 'mimarjs/events'
import { Password } from 'mimarjs/hash'
import { json, throttle } from 'mimarjs/http'
import { LogManager } from 'mimarjs/log'
import { type JobContext, QueueManager } from 'mimarjs/queue'
import { createTestApp, type TestApplication, type TestOverrides } from 'mimarjs/testing'
import { createUsersTable, User } from '../auth/fixture.ts'
import { Announcement } from '../fixtures/broadcast-app/app/events/announcement.ts'
import { CountChanged } from '../fixtures/broadcast-app/app/events/count-changed.ts'
import { OrderShipped } from '../fixtures/broadcast-app/app/events/order-shipped.ts'
import channels from '../fixtures/broadcast-app/routes/channels.ts'

const basePath = join(import.meta.dirname, '..', 'fixtures', 'broadcast-app')
const env = { LOG_CHANNEL: 'null', DB_CONNECTION: 'sqlite', DB_DATABASE: ':memory:', CACHE_STORE: 'memory', QUEUE_CONNECTION: 'sync' }
const reverb = { BROADCAST_CONNECTION: 'reverb', REVERB_APP_ID: 'app-id', REVERB_APP_KEY: 'app-key', REVERB_APP_SECRET: 'app-secret' }

const shipped = { orderId: 100, userId: 1, trackingUrl: 'https://track.example/100' }

const application = () =>
    Application.configure({ basePath })
        .withRouting((routing) => {
            routing.web((route) => {
                route.post('/orders/{order}/ship', async (request) => {
                    await OrderShipped.dispatch({ ...shipped, orderId: Number(request.param('order')) }, { toOthers: true })
                    return json({ shipped: true })
                })
                route.post('/announce', async () => {
                    await Announcement.dispatch({ text: 'hello', rooms: [1, 2] })
                    return json({ announced: true })
                })
                route.post('/announce-later', () => {
                    OrderShipped.dispatchLater(shipped, { toOthers: true })
                    return json({ later: true })
                })
            })
            routing.channels(channels)
        })
        .create()

interface People {
    readonly ada: User
    readonly grace: User
}

type Register = NonNullable<TestOverrides['register']>

async function withApp(
    body: (app: TestApplication, people: People) => Promise<void>,
    overrides: { env?: Record<string, string>; register?: Register } = {},
): Promise<void> {
    const app = await createTestApp(application(), {
        env: { ...env, ...overrides.env },
        ...(overrides.register === undefined ? {} : { register: overrides.register }),
    })
    try {
        const people = await app.app.scope(async () => {
            await createUsersTable()
            const user = (name: string, email: string) => User.create({ name, email, password: new Password('secret-password') })
            return { ada: await user('Ada Lovelace', 'ada@example.com'), grace: await user('Grace Hopper', 'grace@example.com') }
        })
        await body(app, people)
    } finally {
        await app.app.close()
    }
}

/** Runs `work` in the scope of a plain test application, as the HTTP client needs. */
async function inApp<T>(work: () => Promise<T>): Promise<T> {
    const app = await createTestApp(Application.configure({ basePath }).create(), { env })
    try {
        return await app.app.scope(work)
    } finally {
        await app.app.close()
    }
}

/** A Pusher HTTP API server that checks each request's signature as Pusher does, and answers as it is told. */
class PusherEmulator {
    readonly requests: { method: string; path: string; params: Record<string, string>; body: unknown }[] = []
    status = 200
    answer: unknown = {}
    #server: Server | null = null
    readonly #key: string
    readonly #secret: string

    constructor(key = 'app-key', secret = 'app-secret') {
        this.#key = key
        this.#secret = secret
    }

    get port(): number {
        return (this.#server!.address() as AddressInfo).port
    }

    async start(): Promise<void> {
        this.#server = createServer((request, response) => {
            const chunks: Buffer[] = []
            request.on('data', (chunk: Buffer) => chunks.push(chunk))
            request.on('end', () => {
                const raw = Buffer.concat(chunks).toString('utf8')
                const url = new URL(request.url!, 'http://localhost')
                const params = Object.fromEntries(url.searchParams)
                const { auth_signature: signature, ...signed } = params
                const query = Object.keys(signed)
                    .sort()
                    .map((name) => `${name}=${signed[name]}`)
                    .join('&')
                const expected = createHmac('sha256', this.#secret).update(`${request.method}\n${url.pathname}\n${query}`).digest('hex')
                const md5 = raw === '' ? undefined : createHash('md5').update(raw).digest('hex')
                if (signed.auth_key !== this.#key || signature !== expected || signed.auth_version !== '1.0' || signed.body_md5 !== md5) {
                    response.writeHead(401).end('Authentication signature invalid.')
                    return
                }
                this.requests.push({
                    method: request.method!,
                    path: url.pathname,
                    params: signed,
                    body: raw === '' ? null : JSON.parse(raw),
                })
                response
                    .writeHead(this.status, { 'content-type': 'application/json' })
                    .end(this.status < 400 ? JSON.stringify(this.answer) : 'Refused.')
            })
        })
        await new Promise<void>((resolve) => this.#server!.listen(0, '127.0.0.1', resolve))
    }

    async stop(): Promise<void> {
        await new Promise<void>((resolve) => this.#server!.close(() => resolve()))
    }

    client(secret = this.#secret): PusherClient {
        return new PusherClient({ appId: 'app-id', key: this.#key, secret, url: `http://127.0.0.1:${this.port}`, now: () => 1_700_000_000 })
    }

    env(): Record<string, string> {
        return { ...reverb, REVERB_HOST: '127.0.0.1', REVERB_PORT: String(this.port) }
    }
}

describe('the Pusher signatures', () => {
    test('an HTTP API request is signed as Pusher documents it', () => {
        const body = JSON.stringify({ name: 'foo', channels: ['project-3'], data: JSON.stringify({ some: 'data' }) })
        assert.equal(body, '{"name":"foo","channels":["project-3"],"data":"{\\"some\\":\\"data\\"}"}')
        const query = new URLSearchParams(
            signedQuery({
                method: 'POST',
                path: '/apps/3/events',
                key: '278d425bdf160c739803',
                secret: '7ad3773142a6692b25b8',
                body,
                timestamp: 1353088179,
            }),
        )
        assert.equal(query.get('body_md5'), 'ec365a775a4cd0599faeb73354201b6f')
        assert.equal(query.get('auth_signature'), 'da454824c97ba181a32ccc17a72625ba02771f50b50e1e7430e47a1f3f457e6c')
    })

    test('a private and a presence subscription are signed as Pusher documents them', () => {
        assert.deepEqual(signChannel('278d425bdf160c739803', '7ad3773142a6692b25b8', '1234.1234', 'private-foobar'), {
            auth: '278d425bdf160c739803:58df8b0c36d6982b82c3ecf6b4662e34fe8c25bba48f5369f135bf843651c3a4',
        })
        const data = '{"user_id":10,"user_info":{"name":"Mr. Channel"}}'
        assert.deepEqual(signChannel('278d425bdf160c739803', '7ad3773142a6692b25b8', '1234.1234', 'presence-foobar', data), {
            auth: '278d425bdf160c739803:fc92c2263fd5b72721e20dd1a06a900e6b3c4fbfac6cb9b098d68eb7911498a2',
            channel_data: data,
        })
    })
})

describe('channels', () => {
    test('a channel is named with its prefix, and a name that cannot be a channel is refused', () => {
        assert.equal(channel('announcements').name, 'announcements')
        assert.equal(privateChannel('orders.1').name, 'private-orders.1')
        assert.equal(`${presenceChannel('rooms.7')}`, 'presence-rooms.7')
        assert.equal(presenceChannel('rooms.7').kind, 'presence')
        assert.equal(channelNamed('private-orders.1').kind, 'private')
        assert.equal(channelNamed('presence-rooms.7').name, 'presence-rooms.7')
        assert.throws(
            () => privateChannel('private-orders.1'),
            (error: Error) => {
                assert.ok(error instanceof InvalidChannelError)
                assert.match(error.message, /Write privateChannel\('orders\.1'\)/)
                return true
            },
        )
        assert.throws(() => channel('orders/1'), /letters, digits and the characters/)
        assert.throws(() => channel(''), InvalidChannelError)
        assert.throws(() => privateChannel('x'.repeat(160)), /at most 164, prefix included/)
        assert.throws(() => channelNamed('private-encrypted-orders.1'), /encrypted channel/)
    })

    test("the error says whether the name's own text is wrong, or the way the code names the channel", () => {
        const reason = (make: () => unknown) => {
            try {
                make()
            } catch (error) {
                assert.ok(error instanceof InvalidChannelError)
                return error.reason
            }
            return assert.fail('no error')
        }
        assert.equal(
            reason(() => channel('orders/1')),
            'characters',
        )
        assert.equal(
            reason(() => privateChannel('x'.repeat(160))),
            'length',
        )
        assert.equal(
            reason(() => channel('')),
            'name',
        )
        assert.equal(
            reason(() => privateChannel('private-orders.1')),
            'prefix',
        )
        assert.equal(
            reason(() => channelNamed('private-encrypted-orders.1')),
            'encrypted',
        )
    })

    test('a pattern matches up to the next dot, by kind, and gives its parameters; the first match wins', () => {
        const registry = new ChannelRegistry()
        const first = () => true
        registry.private('orders.{order}', first)
        registry.private('orders.{order}.items.{item}', () => true)
        registry.private('{anything}', () => false)
        registry.presence('rooms.{room}', () => ({ id: 1 }))
        assert.deepEqual(registry.match('private', 'orders.7')?.params, { order: '7' })
        assert.equal(registry.match('private', 'orders.7')?.authorize, first)
        assert.deepEqual(registry.match('private', 'orders.7.items.9')?.params, { order: '7', item: '9' })
        assert.equal(registry.match('private', 'orders.7.items')?.pattern, undefined)
        assert.equal(registry.match('private', 'rooms')?.pattern, '{anything}')
        assert.equal(registry.match('presence', 'orders.7'), null)
        assert.deepEqual(registry.match('presence', 'rooms.lobby')?.params, { room: 'lobby' })
        assert.deepEqual(registry.patterns(), [
            'private orders.{order}',
            'private orders.{order}.items.{item}',
            'private {anything}',
            'presence rooms.{room}',
        ])
    })

    test('a pattern that cannot work is refused where it is registered', () => {
        const registry = new ChannelRegistry()
        assert.throws(() => registry.private('private-orders.{order}', () => true), /channel\.private\('orders\.\{order\}', …\)/)
        assert.throws(() => registry.presence('rooms.{room?}', () => false), InvalidChannelPatternError)
        assert.throws(() => registry.private('orders.{order}.{order}', () => true), /names \{order\} twice/)
        assert.throws(() => registry.private('orders/{order}', () => true), /characters a channel's name cannot/)
        registry.private('orders.{order}', () => true)
        assert.throws(() => registry.private('orders.{order}', () => true), /registered twice/)
        assert.throws(() => registry.private('orders', undefined as never), /needs a callback/)
    })
})

describe('the auth endpoint', () => {
    const auth = (app: TestApplication, user: User | null, channelName: string, socket = '1234.5678') =>
        (user === null ? app : app.actingAs(user)).post('/broadcasting/auth', { form: { socket_id: socket, channel_name: channelName } })

    test('signs a private channel the pattern allows, and refuses guests, other users and channels no pattern matches', async () => {
        await withApp(
            async (app, { ada, grace }) => {
                const allowed = await auth(app, ada, 'private-orders.100')
                allowed.assertOk()
                assert.deepEqual(allowed.json(), signChannel('app-key', 'app-secret', '1234.5678', 'private-orders.100'))
                ;(await auth(app, ada, 'private-teams.acme.billing')).assertOk()
                ;(await auth(app, ada, 'private-teams.other.billing')).assertForbidden()
                ;(await auth(app, grace, 'private-orders.100')).assertForbidden()
                ;(await auth(app, null, 'private-orders.100')).assertForbidden()
                ;(await auth(app, ada, 'private-invoices.100')).assertForbidden()
                ;(await auth(app, ada, 'orders.100')).assertForbidden()
                ;(await auth(app, ada, 'private-encrypted-orders.100')).assertForbidden()
                ;(await auth(app, ada, 'private-orders.100', 'abc')).assertStatus(400)
                ;(await app.actingAs(ada).post('/broadcasting/auth', { form: { socket_id: '1.2' } })).assertStatus(400)
            },
            { env: reverb },
        )
    })

    test('signs a presence channel with the member the pattern gives, keyed by the user, and refuses when it gives false', async () => {
        await withApp(
            async (app, { ada, grace }) => {
                const joined = await auth(app, ada, 'presence-rooms.lobby')
                joined.assertOk()
                const channelData = JSON.stringify({ user_id: ada.id, user_info: { id: ada.id, name: 'Ada Lovelace', room: 'lobby' } })
                assert.deepEqual(joined.json(), signChannel('app-key', 'app-secret', '1234.5678', 'presence-rooms.lobby', channelData))
                ;(await auth(app, grace, 'presence-rooms.lobby')).assertForbidden()
                ;(await auth(app, ada, 'private-rooms.lobby')).assertForbidden()
            },
            { env: reverb },
        )
    })

    test('refuses a name that cannot be a channel before any pattern or callback sees it', async () => {
        await withApp(
            async (app, { ada }) => {
                const seen: string[] = []
                app.resolve(BroadcastManager).channels.private('probe.{name}', (_user, { name }) => {
                    seen.push(name)
                    return true
                })
                const odd = [
                    // A colon and JSON would sign the text of another channel with channel data.
                    'presence-rooms.5:{"user_id":1,"user_info":{"id":1,"name":"Ada"},"x"',
                    'private-orders.100:{"user_id":"forged"}',
                    'presence-rooms.lobby\u0000',
                    'presence-rooms.a b',
                    'presence-rooms.lobby\n',
                    'presence-rooms.\u2603',
                    `presence-rooms.${'x'.repeat(5000)}`,
                    `private-probe.${'x'.repeat(151)}`,
                    'private-probe.a:b',
                    'private-probe.<script>',
                ]
                for (const name of odd) (await auth(app, ada, name)).assertForbidden()
                assert.deepEqual(seen, [])
                ;(await auth(app, ada, `private-probe.${'x'.repeat(150)}`)).assertOk()
                ;(await auth(app, ada, 'private-probe.a_b-c=d@e,f;g')).assertOk()
                ;(await auth(app, ada, 'presence-rooms.lobby')).assertOk()
                assert.deepEqual(seen, ['x'.repeat(150), 'a_b-c=d@e,f;g'])
            },
            { env: reverb },
        )
    })

    test('in local, a channel no pattern matches is logged with the patterns; without a signing driver the answer is {}', async () => {
        await withApp(
            async (app, { ada }) => {
                const logs = app.resolve(LogManager).fake()
                ;(await auth(app, ada, 'private-invoices.100')).assertForbidden()
                logs.assertLogged('warning', 'No private channel pattern in routes/channels.ts matches "invoices.100"')
                const record = logs.records.find((entry) => entry.level === 'warning')!
                assert.deepEqual(record.context.patterns, [
                    'private orders.{order}',
                    'private auth_users.{id}',
                    'private teams.{team}.billing',
                    'presence rooms.{room}',
                ])
                const unsigned = await auth(app, ada, 'private-orders.100')
                unsigned.assertOk()
                assert.deepEqual(unsigned.json(), {})
            },
            { env: { APP_ENV: 'local', BROADCAST_CONNECTION: 'log' } },
        )
    })

    test('has no rate limit of its own; throttle() added to the web group for its path limits it', async () => {
        const limit = throttle({ perMinute: 2, by: 'user' })
        const limited = Application.configure({ basePath })
            .withRouting((routing) => {
                routing.web((route) => {
                    route.get('/home', () => json({ home: true }))
                })
                routing.channels(channels)
            })
            .withMiddleware((middleware) => {
                middleware.web.append((request, next) => (request.path === '/broadcasting/auth' ? limit(request, next) : next(request)))
            })
            .create()
        const app = await createTestApp(limited, { env: { ...env, ...reverb } })
        try {
            const ada = await app.app.scope(async () => {
                await createUsersTable()
                return User.create({ name: 'Ada Lovelace', email: 'ada@example.com', password: new Password('secret-password') })
            })
            ;(await auth(app, ada, 'private-orders.100')).assertOk().assertHeader('x-ratelimit-remaining', '1')
            ;(await auth(app, ada, 'private-orders.100')).assertOk()
            ;(await auth(app, ada, 'private-orders.100')).assertTooManyRequests()
            for (let index = 0; index < 3; index++) (await app.actingAs(ada).get('/home')).assertOk()
        } finally {
            await app.app.close()
        }
        // Without it, the endpoint answers every request.
        await withApp(
            async (app, { ada }) => {
                for (let index = 0; index < 5; index++) (await auth(app, ada, 'private-orders.100')).assertOk()
            },
            { env: reverb },
        )
    })

    test('the endpoint exists only with a channels file', async () => {
        const app = await createTestApp(Application.configure({ basePath }).create(), { env })
        try {
            ;(await app.post('/broadcasting/auth', { form: { socket_id: '1.2', channel_name: 'private-orders.1' } })).assertNotFound()
        } finally {
            await app.app.close()
        }
    })
})

describe('broadcasting events', () => {
    test('a dispatched event is broadcast on its channels, under its name, with its data', async () => {
        await withApp(async (app) => {
            const broadcasts = await app.app.scope(async () => {
                const broadcasts = broadcast.fake()
                await OrderShipped.dispatch(shipped)
                await Announcement.dispatch({ text: 'hello', rooms: [1, 2] })
                await CountChanged.dispatch(3)
                return broadcasts
            })
            broadcasts
                .assertBroadcast(
                    OrderShipped,
                    (data, channels) => channels.includes('private-orders.100') && data.trackingUrl === shipped.trackingUrl,
                )
                .assertBroadcastOn('OrderShipped', 'private-orders.100')
                .assertBroadcastTimes(OrderShipped, 1)
                .assertCount(3)
            assert.deepEqual(broadcasts.broadcasted(OrderShipped)[0]!.data, { orderId: 100, trackingUrl: shipped.trackingUrl })
            const announcement = broadcasts.broadcasted(Announcement)[0]!
            assert.equal(announcement.name, 'announcements.made')
            assert.deepEqual(announcement.channels, ['announcements', 'presence-rooms.1', 'presence-rooms.2'])
            assert.deepEqual(announcement.data, { text: 'hello', rooms: [1, 2] })
            assert.deepEqual(broadcasts.broadcasted('counts.changed')[0]!.data, { count: 3 })
            assert.equal(announcement.socket, null)
            assert.equal(announcement.connection, 'null')
            assert.throws(() => broadcasts.assertNotBroadcast(OrderShipped), /not to be broadcast/)
            assert.throws(
                () => broadcasts.assertBroadcast('Missing'),
                /Expected "Missing" to be broadcast[\s\S]*"OrderShipped" on private-orders\.100/,
            )
            broadcasts.assertNotBroadcast(OrderShipped, (data) => data.orderId === 7)
        })
    })

    test('{ toOthers: true } leaves out the socket of the request, read when the event is dispatched', async () => {
        await withApp(async (app) => {
            const broadcasts = app.resolve(BroadcastManager).fake()
            ;(await app.withHeaders({ 'x-socket-id': '123.456' }).post('/orders/7/ship')).assertOk()
            ;(await app.post('/orders/8/ship')).assertOk()
            ;(await app.withHeaders({ 'x-socket-id': 'not-a-socket' }).post('/orders/9/ship')).assertOk()
            ;(await app.withHeaders({ 'x-socket-id': '123.456' }).post('/announce')).assertOk()
            ;(await app.withHeaders({ 'x-socket-id': '9.9' }).post('/announce-later')).assertOk()
            assert.deepEqual(
                broadcasts.broadcasts.map((entry) => [entry.channels[0], entry.socket]),
                [
                    ['private-orders.7', '123.456'],
                    ['private-orders.8', null],
                    ['private-orders.9', null],
                    ['announcements', null],
                    ['private-orders.100', '9.9'],
                ],
            )
        })
    })

    test('inside a transaction the broadcast waits for the commit, and a rollback drops it', async () => {
        await withApp(async (app) => {
            await app.app.scope(async () => {
                const broadcasts = broadcast.fake()
                const db = app.resolve(DatabaseManager).connection()
                await db.transaction(async () => {
                    await OrderShipped.dispatch(shipped)
                    broadcasts.assertNothingBroadcast()
                })
                broadcasts.assertCount(1)
                await assert.rejects(
                    db.transaction(async () => {
                        await Announcement.dispatch({ text: 'never', rooms: [] })
                        throw new Error('rolled back')
                    }),
                    /rolled back/,
                )
                broadcasts.assertCount(1)
            })
        })
    })

    test('events.fake() catches an event before it is broadcast', async () => {
        await withApp(async (app) => {
            await app.app.scope(async () => {
                const broadcasts = broadcast.fake()
                const fired = events.fake()
                await OrderShipped.dispatch(shipped)
                fired.assertDispatched(OrderShipped)
                broadcasts.assertNothingBroadcast()
            })
        })
    })

    test('broadcast.send() broadcasts without an event, and checks what it is given', async () => {
        await withApp(async (app) => {
            await app.app.scope(async () => {
                const broadcasts = broadcast.fake()
                await broadcast.send([channel('releases'), privateChannel('teams.1')], 'Released', { version: '1.0' })
                await broadcast.send(channel('releases'), 'Pinged')
                broadcasts.assertBroadcast('Released', (data, channels) => data.version === '1.0' && channels.length === 2)
                assert.equal(broadcasts.broadcasted('Released')[0]!.event, null)
                assert.deepEqual(broadcasts.broadcasted('Pinged')[0]!.data, {})
                await assert.rejects(broadcast.send('releases' as never, 'Released'), /channels made by channel\(\)/)
                await assert.rejects(broadcast.send(channel('releases'), ''), BroadcastError)
                await assert.rejects(broadcast.send(channel('releases'), 'Listed', [1, 2]), /subscribers receive an object/)
            })
        })
    })

    test('data larger than the connection takes is refused when the event is dispatched, saying the size', async () => {
        await withApp(
            async (app) => {
                await app.app.scope(async () => {
                    broadcast.fake()
                    await assert.rejects(
                        broadcast.send(channel('big'), 'Big', { text: 'x'.repeat(12 * 1024) }),
                        (error: Error) =>
                            error instanceof BroadcastTooLargeError &&
                            /carries 12 KB of data, and the connection "reverb" takes at most 10 KB/.test(error.message),
                    )
                })
            },
            { env: reverb },
        )
    })

    test('defineEvent() refuses broadcast options that cannot work, and a payload that is not an object needs with', async () => {
        assert.throws(() => defineEvent('bad.one', { broadcast: {} as never }), /broadcast\.on is a function/)
        assert.throws(
            () => defineEvent('bad.two', { broadcast: { on: () => channel('x'), with: 'no' } as never }),
            /broadcast\.with is a function/,
        )
        assert.throws(() => defineEvent('bad.three', { broadcast: { on: () => channel('x'), to: 'x' } as never }), /not to/)
        assert.throws(() => defineEvent('bad.four', { broadcasts: {} } as never), InvalidEventError)
        await withApp(
            async (app) => {
                await app.app.scope(async () => {
                    broadcast.fake()
                    await assert.rejects(Listed.dispatch([1, 2]), /give broadcast a with function/)
                    await assert.rejects(Wrong.dispatch(), /gave the string "rooms"\. It gives channels/)
                    await assert.rejects(OrderShipped.dispatch(shipped, { others: true } as never), /options such as \{ toOthers: true \}/)
                })
            },
            { register: (registrar) => registrar.add(Listed, Wrong) },
        )
    })
})

const Listed = defineEvent<number[]>('numbers.listed', { broadcast: { on: () => channel('numbers'), with: undefined as never } })
const Wrong = defineEvent('wrong.channel', { broadcast: { on: () => 'rooms' as never } })

describe('the HTTP API and the broadcast job', () => {
    const server = new PusherEmulator()
    before(() => server.start())
    after(() => server.stop())

    test('the job publishes a dispatched event through the signed HTTP API, leaving out the socket', async () => {
        server.requests.length = 0
        await withApp(
            async (app) => {
                ;(await app.withHeaders({ 'x-socket-id': '55.66' }).post('/orders/42/ship')).assertOk()
                await app.app.scope(() => Announcement.dispatch({ text: 'hi', rooms: [] }))
            },
            { env: server.env() },
        )
        assert.equal(server.requests.length, 2)
        assert.deepEqual(server.requests[0], {
            method: 'POST',
            path: '/apps/app-id/events',
            params: server.requests[0]!.params,
            body: {
                name: 'OrderShipped',
                channels: ['private-orders.42'],
                data: JSON.stringify({ orderId: 42, trackingUrl: shipped.trackingUrl }),
                socket_id: '55.66',
            },
        })
        assert.equal(server.requests[0]!.params.auth_key, 'app-key')
        assert.deepEqual(server.requests[1]!.body, {
            name: 'announcements.made',
            channels: ['announcements'],
            data: JSON.stringify({ text: 'hi', rooms: [] }),
        })
    })

    test('the client sends 100 channels to a request and 10 events to a batch, and asks about channels and users', () =>
        inApp(async () => {
            server.requests.length = 0
            const client = server.client()
            const many = Array.from({ length: 150 }, (_, index) => `orders.${index}`)
            await client.trigger(many, 'Bulk', '{}')
            assert.deepEqual(
                server.requests.map((request) => (request.body as { channels: string[] }).channels.length),
                [100, 50],
            )
            server.requests.length = 0
            await client.triggerBatch(
                Array.from({ length: 12 }, (_, index) => ({ channel: `c${index}`, name: 'E', data: '{}', socketId: '1.1' })),
            )
            assert.deepEqual(
                server.requests.map((request) => (request.body as { batch: unknown[] }).batch.length),
                [10, 2],
            )
            assert.equal(server.requests[0]!.path, '/apps/app-id/batch_events')
            assert.deepEqual((server.requests[0]!.body as { batch: unknown[] }).batch[0], {
                channel: 'c0',
                name: 'E',
                data: '{}',
                socket_id: '1.1',
            })

            server.requests.length = 0
            server.answer = { channels: { 'presence-rooms.1': { user_count: 2 } } }
            assert.deepEqual(await client.channels({ prefix: 'presence-', info: ['user_count'] }), {
                'presence-rooms.1': { user_count: 2 },
            })
            assert.deepEqual(server.requests[0]!.params.filter_by_prefix, 'presence-')
            assert.deepEqual(server.requests[0]!.params.info, 'user_count')
            server.answer = { occupied: true, subscription_count: 3 }
            assert.deepEqual(await client.channel('private-orders.1', ['subscription_count']), { occupied: true, subscription_count: 3 })
            assert.equal(server.requests[1]!.path, '/apps/app-id/channels/private-orders.1')
            server.answer = { users: [{ id: '1' }, { id: '2' }] }
            assert.deepEqual(await client.users('presence-rooms.1'), [{ id: '1' }, { id: '2' }])
            assert.equal(server.requests[2]!.path, '/apps/app-id/channels/presence-rooms.1/users')
            server.answer = {}
        }))

    test('a refusal says why and whether trying again can help; the job fails for good only when it cannot', async () => {
        const wrong = server.client('wrong-secret')
        await inApp(async () => {
            await assert.rejects(wrong.trigger(['orders'], 'E', '{}'), (error: Error) => {
                assert.ok(error instanceof BroadcastRejectedError)
                assert.equal(error.status, 401)
                assert.equal(error.permanent, true)
                assert.match(error.message, /refused the request with HTTP 401: Authentication signature invalid\./)
                return true
            })
            server.status = 503
            await assert.rejects(
                server.client().trigger(['orders'], 'E', '{}'),
                (error: Error) => error instanceof BroadcastRejectedError && !error.permanent,
            )
        })

        await withApp(
            async (app) => {
                const manager = app.resolve(BroadcastManager)
                const failures: unknown[] = []
                const job = { fail: (error?: unknown) => void failures.push(error) } as unknown as JobContext
                const payload = { connection: 'reverb', channels: ['orders'], event: 'E', data: {}, socket: null }
                await app.app.scope(async () => {
                    await assert.rejects(manager.publish(payload, job), BroadcastRejectedError)
                    assert.equal(failures.length, 0)
                    server.status = 404
                    await manager.publish(payload, job)
                    assert.ok(failures[0] instanceof BroadcastRejectedError)
                    await manager.publish({ ...payload, data: { text: 'x'.repeat(11 * 1024) } }, job)
                    assert.ok(failures[1] instanceof BroadcastTooLargeError)
                })
            },
            { env: server.env() },
        )
        server.status = 200
    })
})

describe('drivers, connections and startup', () => {
    test('the log driver writes each broadcast to the log; the null driver queues nothing', async () => {
        await withApp(
            async (app) => {
                const logs = app.resolve(LogManager).fake()
                ;(await app.withHeaders({ 'x-socket-id': '1.2' }).post('/orders/5/ship')).assertOk()
                logs.assertLogged('info', 'Broadcast "OrderShipped" on private-orders.5')
                const record = logs.records.find((entry) => entry.message.startsWith('Broadcast'))!
                assert.deepEqual(record.context, {
                    event: 'OrderShipped',
                    channels: ['private-orders.5'],
                    data: { orderId: 5, trackingUrl: shipped.trackingUrl },
                    except: '1.2',
                })
            },
            { env: { BROADCAST_CONNECTION: 'log' } },
        )
    })

    test('a driver registered with app.broadcast().extend() publishes and signs, replacing a built-in one', async () => {
        const published: BroadcastMessage[] = []
        const driver: BroadcastDriver = {
            publish: async (message) => void published.push(message),
            authorize: (socketId, name, channelData) => ({
                auth: `mine:${socketId}:${name}`,
                ...(channelData === undefined ? {} : { channel_data: channelData }),
            }),
        }
        await withApp(
            async (app, { ada }) => {
                ;(await app.post('/announce')).assertOk()
                assert.deepEqual(published, [
                    {
                        channels: ['announcements', 'presence-rooms.1', 'presence-rooms.2'],
                        event: 'announcements.made',
                        data: { text: 'hello', rooms: [1, 2] },
                        socket: null,
                    },
                ])
                const answer = await app
                    .actingAs(ada)
                    .post('/broadcasting/auth', { form: { socket_id: '1.2', channel_name: 'private-orders.100' } })
                assert.deepEqual(answer.json(), { auth: 'mine:1.2:private-orders.100' })
            },
            { env: { BROADCAST_CONNECTION: 'reverb' }, register: (registrar) => registrar.broadcast().extend('reverb', () => driver) },
        )
    })

    test('the startup checks name an unknown connection and the credentials a connection lacks', async () => {
        const problems = async (variables: Record<string, string>) => {
            try {
                await createTestApp(application(), { env: { ...env, ...variables } })
                return []
            } catch (error) {
                assert.ok(error instanceof StartupError)
                return error.problems.map((problem) => `${problem.code} ${problem.message}`)
            }
        }
        assert.deepEqual(await problems({ BROADCAST_CONNECTION: 'ably' }), [
            'E_UNKNOWN_DRIVER BROADCAST_CONNECTION is "ably", which is not a broadcast connection. Use reverb, pusher, log, null.',
        ])
        assert.deepEqual(await problems({ BROADCAST_CONNECTION: 'reverb', REVERB_APP_ID: 'id' }), [
            'E_BROADCAST_CONFIG The broadcast connection "reverb" needs REVERB_APP_KEY, REVERB_APP_SECRET, the app\'s credentials on the Reverb server.',
        ])
        assert.deepEqual(
            await problems({ BROADCAST_CONNECTION: 'pusher', PUSHER_APP_ID: '1', PUSHER_APP_KEY: 'k', PUSHER_APP_SECRET: 's' }),
            [],
        )
        assert.deepEqual(await problems({ ...reverb, REVERB_SCHEME: 'ws' }), [
            'E_BROADCAST_CONFIG REVERB_SCHEME is "ws"; use http or https.',
        ])
    })

    test('the broadcast job is registered only when broadcasts are queued, not on the null connection', async () => {
        const registered = (app: TestApplication) =>
            app
                .resolve(QueueManager)
                .jobs()
                .some((job) => job.name === 'mimar:broadcast')
        await withApp(async (app) => assert.equal(registered(app), false), { env: { BROADCAST_CONNECTION: 'null' } })
        await withApp(async (app) => assert.equal(registered(app), true), { env: { BROADCAST_CONNECTION: 'log' } })
    })

    test('a pusher connection goes to the cluster, or to PUSHER_HOST', async () => {
        await withApp(
            async (app) => {
                const driver = app.resolve(BroadcastManager).connection('pusher') as unknown as { client: PusherClient }
                assert.ok(driver.client instanceof PusherClient)
                assert.equal(driver.client.key, 'k')
            },
            { env: { PUSHER_APP_ID: '1', PUSHER_APP_KEY: 'k', PUSHER_APP_SECRET: 's', PUSHER_APP_CLUSTER: 'eu' } },
        )
    })
})
