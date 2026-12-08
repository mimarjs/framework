// The WebSocket server scaled across processes through Redis (REVERB_SCALING_ENABLED): events, client events, cached
// events and closing a user's connections reach every process; presence members are counted once across them; the HTTP
// API answers for all of them; a process that stops, or dies, takes its members with it; one the others presumed gone
// records its subscriptions again; and reverb:start scales through the application's Redis connection. Runs when
// TEST_DATABASES names redis (`pnpm test:db`), against TEST_REDIS_URL (by default CI's Redis service).
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { Application } from 'mimarjs'
import { createTestApp } from 'mimarjs/testing'
import { createClient } from 'redis'
import WebSocket from 'ws'
import type { RedisClient } from '../../src/redis/index.ts'
import { frame, ReverbServer, readBackplaneMessage } from '../../src/reverb/index.ts'
import { api, Client, decode, settings, ws } from './helpers.ts'

const databases = new Set((process.env.TEST_DATABASES ?? 'sqlite').split(',').map((name) => name.trim()))
const url = process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:56379'

interface Node {
    readonly server: ReverbServer
    readonly ws: string
    readonly http: string
}

function member(id: number | string, name: string): object {
    return { user_id: id, user_info: { name } }
}

/** Reads until the answer is `expected`, for two seconds at most. */
async function eventually(read: () => Promise<unknown>, expected: unknown): Promise<void> {
    const deadline = performance.now() + 2000
    for (;;) {
        const actual = await read()
        try {
            assert.deepEqual(actual, expected)
            return
        } catch (error) {
            if (performance.now() > deadline) throw error
        }
        await delay(20)
    }
}

describe('messages between processes', () => {
    test('a process reads only a message of a known kind with the fields it uses; anything else is dropped', () => {
        const deliver = { kind: 'deliver', server: 's', app: 'app-id', channel: 'news', text: '{"event":"E"}', except: null }
        const terminate = { kind: 'terminate', server: 's', app: 'app-id', user: '7' }
        assert.deepEqual(readBackplaneMessage(JSON.stringify(deliver)), deliver)
        assert.deepEqual(readBackplaneMessage(JSON.stringify({ ...deliver, except: '1.2' })), { ...deliver, except: '1.2' })
        assert.deepEqual(readBackplaneMessage(JSON.stringify({ ...deliver, except: undefined, extra: 1 })), deliver)
        assert.deepEqual(readBackplaneMessage(JSON.stringify(terminate)), terminate)
        const dropped = [
            '',
            'not json',
            'null',
            '5',
            '"deliver"',
            '[]',
            '{}',
            JSON.stringify([deliver]),
            JSON.stringify({ ...deliver, kind: 'unknown' }),
            JSON.stringify({ ...deliver, server: undefined }),
            JSON.stringify({ ...deliver, server: 1 }),
            JSON.stringify({ ...deliver, app: null }),
            JSON.stringify({ ...deliver, channel: undefined }),
            JSON.stringify({ ...deliver, text: undefined }),
            JSON.stringify({ ...deliver, text: 42 }),
            JSON.stringify({ ...deliver, except: 7 }),
            JSON.stringify({ ...terminate, user: undefined }),
            JSON.stringify({ ...terminate, user: 7 }),
        ]
        for (const text of dropped) assert.equal(readBackplaneMessage(text), null, text)
    })
})

describe('scaling across processes', { skip: !databases.has('redis') && 'TEST_DATABASES does not name redis' }, () => {
    const clients: RedisClient[] = []
    const channels: string[] = []

    async function connect(): Promise<RedisClient> {
        const redis = createClient({ url }) as unknown as RedisClient
        redis.on('error', () => {})
        await redis.connect()
        clients.push(redis)
        return redis
    }

    /** A scaling channel of the test's own, so the tests' keys never meet. */
    function scalingChannel(): string {
        const name = `mimar-test-reverb-${randomUUID()}`
        channels.push(name)
        return name
    }

    /** A server process, in this one, scaled on `channel`. */
    async function node(channel: string, heartbeat?: number): Promise<Node> {
        const redis = await connect()
        const subscriber = redis.duplicate()
        subscriber.on('error', () => {})
        await subscriber.connect()
        clients.push(subscriber)
        const server = new ReverbServer({
            config: settings(),
            ws,
            scaling: { redis, subscriber, channel, ...(heartbeat === undefined ? {} : { heartbeat }) },
        })
        const { port } = await server.listen()
        return { server, ws: `ws://127.0.0.1:${port}`, http: `http://127.0.0.1:${port}` }
    }

    async function pair(body: (a: Node, b: Node) => Promise<void>): Promise<void> {
        const channel = scalingChannel()
        const a = await node(channel)
        const b = await node(channel)
        try {
            await body(a, b)
        } finally {
            await a.server.close()
            await b.server.close()
        }
    }

    const users = async (node: Node, channel = 'presence-room') =>
        (await api(node.http, 'GET', `/apps/app-id/channels/${channel}/users`)).body

    after(async () => {
        const redis = clients[0] ?? (await connect())
        for (const channel of channels) {
            let cursor = '0'
            do {
                const [next, keys] = await redis.sendCommand<[string, string[]]>(['SCAN', cursor, 'MATCH', `${channel}*`, 'COUNT', '1000'])
                if (keys.length > 0) await redis.sendCommand(['DEL', ...keys])
                cursor = next
            } while (cursor !== '0')
        }
        await Promise.all(clients.map((client) => client.close().catch(() => client.destroy())))
    })

    test('an event published through one process reaches the subscribers of every process, but the socket left out', async () => {
        await pair(async (a, b) => {
            const one = await Client.connect(a.ws)
            const two = await Client.connect(b.ws)
            await one.client.subscribe('news')
            await two.client.subscribe('news')
            const sent = await api(b.http, 'POST', '/apps/app-id/events', {
                body: { name: 'headline', channel: 'news', data: '{"title":"Hi"}' },
            })
            assert.deepEqual(sent, { status: 200, body: {} })
            for (const { client } of [one, two]) assert.equal((await client.next('headline', 'news')).data, '{"title":"Hi"}')

            await api(a.http, 'POST', '/apps/app-id/events', {
                body: { name: 'headline', channel: 'news', data: '{}', socket_id: two.socketId },
            })
            await one.client.next('headline', 'news')
            assert.equal(await two.client.quiet('headline'), true)

            // Either process's HTTP API counts the subscribers of both.
            for (const node of [a, b]) {
                const info = { params: { info: 'subscription_count' } }
                assert.deepEqual((await api(node.http, 'GET', '/apps/app-id/channels/news', info)).body, {
                    occupied: true,
                    subscription_count: 2,
                })
                assert.deepEqual((await api(node.http, 'GET', '/apps/app-id/channels', info)).body, {
                    channels: { news: { subscription_count: 2 } },
                })
                assert.deepEqual((await api(node.http, 'GET', '/apps/app-id/connections')).body, { connections: 2 })
            }
            one.client.close()
            await eventually(async () => (await api(b.http, 'GET', '/apps/app-id/connections')).body, { connections: 1 })
            two.client.close()
            await eventually(async () => (await api(a.http, 'GET', '/apps/app-id/channels')).body, { channels: {} })
            assert.deepEqual((await api(b.http, 'GET', '/apps/app-id/channels/news')).body, { occupied: false })
        })
    })

    test('a presence member is counted once across processes, joining with their first connection and leaving with their last', async () => {
        await pair(async (a, b) => {
            const ada = await Client.connect(a.ws)
            const alan = await Client.connect(b.ws)
            const adaAgain = await Client.connect(b.ws)
            assert.deepEqual(decode(await ada.client.join('presence-room', member(1, 'Ada'))), {
                presence: { count: 1, ids: [1], hash: { 1: { name: 'Ada' } } },
            })
            assert.deepEqual(decode(await alan.client.join('presence-room', member(2, 'Alan'))), {
                presence: { count: 2, ids: [1, 2], hash: { 1: { name: 'Ada' }, 2: { name: 'Alan' } } },
            })
            assert.deepEqual(decode(await ada.client.next('pusher_internal:member_added', 'presence-room')), member(2, 'Alan'))

            // Ada's second tab, on the other process, with her id as a string: nobody hears of her again.
            const again = decode(await adaAgain.client.join('presence-room', member('1', 'Ada'))) as { presence: { count: number } }
            assert.equal(again.presence.count, 2)
            assert.equal(await ada.client.quiet('pusher_internal:member_added'), true)
            assert.equal(await alan.client.quiet('pusher_internal:member_added'), true)
            for (const node of [a, b]) {
                assert.deepEqual(await users(node), { users: [{ id: 1 }, { id: 2 }] })
                const info = await api(node.http, 'GET', '/apps/app-id/channels/presence-room', { params: { info: 'user_count' } })
                assert.deepEqual(info.body, { occupied: true, user_count: 2 })
            }

            // Her first tab leaves, and she is still there in the other; then that one closes.
            ada.client.send({ event: 'pusher:unsubscribe', data: { channel: 'presence-room' } })
            assert.equal(await alan.client.quiet('pusher_internal:member_removed'), true)
            adaAgain.client.close()
            assert.deepEqual(decode(await alan.client.next('pusher_internal:member_removed', 'presence-room')), { user_id: 1 })
            assert.deepEqual(await users(a), { users: [{ id: 2 }] })
            ada.client.close()
            alan.client.close()
        })
    })

    test('client events and cached events reach the subscribers of every process', async () => {
        await pair(async (a, b) => {
            const one = await Client.connect(a.ws)
            const two = await Client.connect(b.ws)
            await one.client.join('private-chat')
            await two.client.join('private-chat')
            one.client.send({ event: 'client-typing', channel: 'private-chat', data: { name: 'Ada' } })
            assert.deepEqual((await two.client.next('client-typing', 'private-chat')).data, { name: 'Ada' })
            assert.equal(await one.client.quiet('client-typing'), true)

            await one.client.subscribe('cache-prices')
            await one.client.next('pusher:cache_miss', 'cache-prices')
            await api(a.http, 'POST', '/apps/app-id/events', { body: { name: 'price', channel: 'cache-prices', data: '{"usd":1}' } })
            await one.client.next('price', 'cache-prices')
            await two.client.subscribe('cache-prices')
            assert.equal((await two.client.next('price', 'cache-prices')).data, '{"usd":1}')
            const succeeded = two.client.log.findIndex(
                (message) => message.event === 'pusher_internal:subscription_succeeded' && message.channel === 'cache-prices',
            )
            assert.equal(two.client.log[succeeded + 1]?.event, 'price', 'replayed right after the subscription succeeded')

            // Once no process has a subscriber, the event is forgotten.
            for (const { client } of [one, two]) client.send({ event: 'pusher:unsubscribe', data: { channel: 'cache-prices' } })
            await eventually(async () => (await api(a.http, 'GET', '/apps/app-id/channels')).body, { channels: { 'private-chat': {} } })
            await two.client.subscribe('cache-prices')
            await two.client.next('pusher:cache_miss', 'cache-prices')
            one.client.close()
            two.client.close()
        })
    })

    test("terminating a user's connections closes them on every process", async () => {
        await pair(async (a, b) => {
            const one = await Client.connect(a.ws)
            const two = await Client.connect(b.ws)
            const other = await Client.connect(b.ws)
            await one.client.join('presence-room', member(7, 'Grace'))
            await two.client.join('presence-room', member(7, 'Grace'))
            await other.client.join('presence-room', member(8, 'Linus'))
            assert.deepEqual(await api(a.http, 'POST', '/apps/app-id/users/7/terminate_connections', { body: {} }), {
                status: 200,
                body: {},
            })
            await one.client.closed
            await two.client.closed
            assert.deepEqual(decode(await other.client.next('pusher_internal:member_removed', 'presence-room')), { user_id: 7 })
            assert.equal(await other.client.quiet('pusher_internal:member_removed'), true, 'told once')
            assert.deepEqual(await users(a), { users: [{ id: 8 }] })
            other.client.close()
        })
    })

    test('a message on the scaling channel that no process would send is dropped, and the process keeps serving', async () => {
        const channel = scalingChannel()
        const a = await node(channel)
        const redis = await connect()
        try {
            const { client } = await Client.connect(a.ws)
            await client.subscribe('news')
            await client.join('presence-room', member(1, 'Ada'))
            const frames: string[] = []
            client.socket.on('message', (data) => frames.push(String(data)))
            const other = { server: 'another-process', app: 'app-id' }
            const forged = [
                'not json',
                'null',
                '5',
                '"deliver"',
                '[]',
                '{}',
                JSON.stringify({ ...other, kind: 'deliver', channel: 'news' }),
                JSON.stringify({ ...other, kind: 'deliver', channel: 'presence-room' }),
                JSON.stringify({ ...other, kind: 'deliver', channel: 'news', text: 42 }),
                JSON.stringify({ ...other, kind: 'deliver', channel: 'news', text: '{}', except: 7 }),
                JSON.stringify({ kind: 'deliver', app: 'app-id', channel: 'news', text: '{}' }),
                JSON.stringify({ ...other, kind: 'terminate' }),
                JSON.stringify({ ...other, kind: 'unknown', channel: 'news', text: '{}' }),
            ]
            for (const text of forged) await redis.sendCommand(['PUBLISH', channel, text])
            // A well-formed message sent after them still arrives, and is all the browser received.
            const headline = frame('headline', '{}', 'news')
            await redis.sendCommand([
                'PUBLISH',
                channel,
                JSON.stringify({ ...other, kind: 'deliver', channel: 'news', text: headline, except: null }),
            ])
            await client.next('headline', 'news')
            assert.deepEqual(frames, [headline])
            assert.equal(client.socket.readyState, WebSocket.OPEN)
            assert.deepEqual(await users(a), { users: [{ id: 1 }] })
            client.close()
        } finally {
            await a.server.close()
        }
    })

    test('a process that stops tells the subscribers of the others which members left with it', async () => {
        const channel = scalingChannel()
        const a = await node(channel)
        const b = await node(channel)
        try {
            const ada = await Client.connect(a.ws)
            const alan = await Client.connect(b.ws)
            await ada.client.join('presence-room', member(1, 'Ada'))
            await alan.client.join('presence-room', member(2, 'Alan'))
            await ada.client.subscribe('news')
            await a.server.close()
            assert.deepEqual(decode(await ada.client.next('pusher:error')), { code: 4200, message: 'Server is shutting down' })
            assert.deepEqual(decode(await alan.client.next('pusher_internal:member_removed', 'presence-room')), { user_id: 1 })
            assert.deepEqual(await users(b), { users: [{ id: 2 }] })
            assert.deepEqual((await api(b.http, 'GET', '/apps/app-id/channels')).body, { channels: { 'presence-room': {} } })
            assert.deepEqual((await api(b.http, 'GET', '/apps/app-id/connections')).body, { connections: 1 })
            alan.client.close()
        } finally {
            await a.server.close()
            await b.server.close()
        }
    })

    test('a process that dies is forgotten once its heartbeat runs out, and its members leave', async () => {
        const channel = scalingChannel()
        const b = await node(channel, 200)
        const script = join(import.meta.dirname, '../fixtures/reverb/scaled-server.ts')
        const child = spawn(process.execPath, ['--conditions=mimar-source', script, url, channel], { stdio: ['ignore', 'pipe', 'inherit'] })
        try {
            const port = await new Promise<string>((resolve, reject) => {
                let output = ''
                child.stdout.on('data', (chunk: Buffer) => {
                    output += String(chunk)
                    const found = /^(\d+)\n/.exec(output)
                    if (found) resolve(found[1]!)
                })
                child.once('exit', (code) => reject(new Error(`The server process exited with ${code}.`)))
            })
            const grace = await Client.connect(`ws://127.0.0.1:${port}`)
            const alan = await Client.connect(b.ws)
            await alan.client.join('presence-room', member(2, 'Alan'))
            await grace.client.join('presence-room', member(3, 'Grace'))
            assert.deepEqual(decode(await alan.client.next('pusher_internal:member_added', 'presence-room')), member(3, 'Grace'))
            assert.deepEqual((await api(b.http, 'GET', '/apps/app-id/connections')).body, { connections: 2 })

            child.kill('SIGKILL')
            await grace.client.closed
            assert.deepEqual(decode(await alan.client.next('pusher_internal:member_removed', 'presence-room')), { user_id: 3 })
            assert.deepEqual(await users(b), { users: [{ id: 2 }] })
            assert.deepEqual((await api(b.http, 'GET', '/apps/app-id/connections')).body, { connections: 1 })
            alan.client.close()
        } finally {
            child.kill('SIGKILL')
            await b.server.close()
        }
    })

    test('a process the others presumed gone records its subscriptions again at its next heartbeat', async () => {
        const channel = scalingChannel()
        const redis = await connect()
        const a = await node(channel, 1000)
        const [server] = await redis.sendCommand<string[]>(['SMEMBERS', `${channel}:servers`])
        const b = await node(channel, 100)
        try {
            const ada = await Client.connect(a.ws)
            const alan = await Client.connect(b.ws)
            await ada.client.join('presence-room', member(1, 'Ada'))
            await alan.client.join('presence-room', member(2, 'Alan'))
            await ada.client.next('pusher_internal:member_added', 'presence-room')

            // Right after A says it is alive, its heartbeat is lost, as when it stalls for too long: B forgets it.
            const heartbeat = `${channel}:server:${server}`
            while (Number(await redis.sendCommand(['PTTL', heartbeat])) < 2950) await delay(5)
            await redis.sendCommand(['DEL', heartbeat])
            assert.deepEqual(decode(await alan.client.next('pusher_internal:member_removed', 'presence-room')), { user_id: 1 })
            assert.deepEqual(await users(b), { users: [{ id: 2 }] })

            // A finds itself forgotten at its next beat, and records Ada again.
            assert.deepEqual(decode(await alan.client.next('pusher_internal:member_added', 'presence-room')), member(1, 'Ada'))
            assert.deepEqual(await users(b), { users: [{ id: 2 }, { id: 1 }] })
            assert.deepEqual((await api(b.http, 'GET', '/apps/app-id/connections')).body, { connections: 2 })
            ada.client.close()
            alan.client.close()
        } finally {
            await a.server.close()
            await b.server.close()
        }
    })

    test('reverb:start scales through the Redis connection with REVERB_SCALING_ENABLED', async () => {
        const channel = scalingChannel()
        const instance = await createTestApp(Application.configure({ basePath: import.meta.dirname }).create(), {
            env: {
                LOG_CHANNEL: 'null',
                REDIS_URL: url,
                REVERB_APP_ID: 'app-id',
                REVERB_APP_KEY: 'app-key',
                REVERB_APP_SECRET: 'app-secret',
                REVERB_APP_ALLOWED_ORIGINS: '*',
                REVERB_SCALING_ENABLED: 'true',
                REVERB_SCALING_CHANNEL: channel,
            },
        })
        const b = await node(channel)
        try {
            const stop = new AbortController()
            let output = ''
            let listening!: (port: string) => void
            const port = new Promise<string>((resolve) => {
                listening = resolve
            })
            const run = instance.app.console.run(['reverb:start', '--host=127.0.0.1', '--port=0'], {
                stdout: (text) => {
                    output += text
                    const found = /listens on 127\.0\.0\.1:(\d+) for app-id with the others on the Redis channel "/.exec(text)
                    if (found) listening(found[1]!)
                },
                stderr: (text) => {
                    output += text
                },
                signal: stop.signal,
            })
            const one = await Client.connect(`ws://127.0.0.1:${await port}`)
            const two = await Client.connect(b.ws)
            await one.client.subscribe('news')
            await two.client.subscribe('news')
            await api(b.http, 'POST', '/apps/app-id/events', { body: { name: 'headline', channel: 'news', data: '{}' } })
            await one.client.next('headline', 'news')
            await two.client.next('headline', 'news')
            stop.abort()
            assert.equal(await run, 0, output)
            await eventually(
                async () => (await api(b.http, 'GET', '/apps/app-id/channels/news', { params: { info: 'subscription_count' } })).body,
                {
                    occupied: true,
                    subscription_count: 1,
                },
            )
            two.client.close()
        } finally {
            await b.server.close()
            await instance.app.close()
        }
    })
})
