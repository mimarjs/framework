// What the WebSocket server's tests share: the settings of a test application, a raw WebSocket client that keeps what
// it receives, subscriptions signed as /broadcasting/auth signs them, and signed HTTP API requests.
import { setTimeout as delay } from 'node:timers/promises'
import { signChannel, signedQuery } from 'mimarjs/broadcast'
import WebSocket from 'ws'
import type { ReverbAppConfig, ReverbConfig } from '../../src/config/index.ts'
import { loadWs, type ReverbActivity, ReverbServer, type ReverbServerOptions } from '../../src/reverb/index.ts'

export const ws = loadWs(import.meta.dirname)!

export function app(overrides: Partial<ReverbAppConfig> = {}): ReverbAppConfig {
    return {
        id: 'app-id',
        key: 'app-key',
        secret: 'app-secret',
        allowedOrigins: ['*'],
        pingInterval: Temporal.Duration.from({ seconds: 60 }),
        activityTimeout: Temporal.Duration.from({ seconds: 30 }),
        maxMessageSize: 10_000,
        maxConnections: null,
        acceptClientEventsFrom: 'members',
        rateLimiting: { enabled: false, maxAttempts: 60, decay: Temporal.Duration.from({ seconds: 1 }), terminate: false },
        ...overrides,
    }
}

export function settings(apps: ReverbAppConfig[] = [app()], server: Partial<ReverbConfig['server']> = {}): ReverbConfig {
    return {
        server: {
            host: '127.0.0.1',
            port: 0,
            path: '',
            maxRequestSize: 65_536,
            scaling: { enabled: false, channel: 'reverb', connection: 'default' },
            ...server,
        },
        apps,
    }
}

export interface Running {
    readonly server: ReverbServer
    readonly http: string
    readonly ws: string
    readonly activity: ReverbActivity[]
}

export async function withServer(
    config: ReverbConfig,
    body: (running: Running) => Promise<void>,
    options: Partial<ReverbServerOptions> = {},
): Promise<void> {
    const activity: ReverbActivity[] = []
    const server = new ReverbServer({ config, ws, activity: (entry) => activity.push(entry), ...options })
    const address = await server.listen()
    try {
        await body({ server, http: `http://127.0.0.1:${address.port}`, ws: `ws://127.0.0.1:${address.port}`, activity })
    } finally {
        await server.close()
    }
}

export interface Message {
    readonly event: string
    readonly data?: unknown
    readonly channel?: string
    readonly [field: string]: unknown
}

/** A raw WebSocket client that keeps what it receives, to wait for. */
export class Client {
    /** What it received and nobody waited for yet. */
    readonly received: Message[] = []
    /** Everything it received, in order. */
    readonly log: Message[] = []
    readonly #waiting: { test: (message: Message) => boolean; resolve: (message: Message) => void }[] = []
    readonly socket: WebSocket
    readonly closed: Promise<{ code: number; reason: string }>
    pings = 0
    /** The socket id the server gave it, once connected. */
    socketId = ''

    constructor(socket: WebSocket) {
        this.socket = socket
        socket.on('message', (data) => {
            const message = JSON.parse(String(data)) as Message
            this.log.push(message)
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
        client.socketId = (JSON.parse(established.data as string) as { socket_id: string }).socket_id
        return { client, socketId: client.socketId }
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

    /** Subscribes, with the application's signature for a private or presence channel, and waits for the answer. */
    subscribe(channel: string, data: object = { auth: '', channel }): Promise<Message> {
        this.send({ event: 'pusher:subscribe', data })
        return this.next('pusher_internal:subscription_succeeded', channel)
    }

    /** Subscribes to a private or presence channel as the application signs it, as `member` on a presence one. */
    join(channel: string, member?: object): Promise<Message> {
        return this.subscribe(channel, signed(this.socketId, channel, member))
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

export function decode(message: Message): unknown {
    return JSON.parse(message.data as string)
}

/** A subscription as /broadcasting/auth signs it: `auth`, and a presence member's `channel_data`. */
export function signed(socketId: string, channel: string, member?: object): { channel: string; auth: string; channel_data?: string } {
    return {
        channel,
        ...signChannel('app-key', 'app-secret', socketId, channel, member === undefined ? undefined : JSON.stringify(member)),
    }
}

/** A signed HTTP API request, as Pusher's libraries sign it. */
export async function api(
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
