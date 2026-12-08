// The WebSocket server: a Pusher-protocol server that Laravel Echo and pusher-js connect to, and that applications
// publish to through the signed HTTP API. It keeps its connections and channels in memory, in one process, or shares
// them with other processes through Redis when scaling is enabled.
//
// Browsers connect to `/app/{key}`; the HTTP API answers under `/apps/{id}`; `/up` says the server is running. Each
// route sits under REVERB_SERVER_PATH when one is set.
import { randomInt } from 'node:crypto'
import diagnostics from 'node:diagnostics_channel'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'
import type { ReverbAppConfig, ReverbConfig } from '../config/index.ts'
import { MimarError } from '../errors/index.ts'
import { isChannelName, maxChannelName } from '../events/index.ts'
import type { Frozen } from '../support/index.ts'
import { answerApi } from './api.ts'
import { Connection, type ReverbActivity, ReverbApp } from './app.ts'
import { type ClientMessage, channelKind, errorFrame, frame, type PusherError, parseMessage, pusherErrors } from './protocol.ts'
import { Backplane, type ReverbScaling } from './scaling.ts'
import type { WsModule, WsServer, WsSocket } from './ws.ts'

/**
 * Each connection, subscription, message and event of every server, for counting them: subscribe with
 * `diagnostics.subscribe('mimar:reverb.activity', listener)`.
 */
export const reverbActivityChannel = diagnostics.channel('mimar:reverb.activity')

/** How many channels one connection may subscribe to at once when its application does not say. */
export const defaultMaxSubscriptions = 100

/** Thrown when the server's settings cannot work, before it starts. */
export class ReverbConfigError extends MimarError {
    constructor(message: string) {
        super('E_REVERB_CONFIG', message)
    }
}

export interface ReverbServerOptions {
    readonly config: Frozen<ReverbConfig>
    /** The `ws` package. */
    readonly ws: WsModule
    /** Called for each connection, subscription, message and event: what `reverb:start --debug` prints. */
    readonly activity?: (activity: ReverbActivity) => void
    /** Milliseconds since the epoch. */
    readonly now?: () => number
    /** Redis, to serve as one with the other processes given the same channel; without it the server serves alone. */
    readonly scaling?: ReverbScaling
}

/** What is wrong with the applications in the settings, so the server cannot start. */
export function reverbProblems(apps: readonly Frozen<ReverbAppConfig>[]): string[] {
    if (apps.length === 0) {
        return ['The WebSocket server has no application to serve. Set REVERB_APP_ID, REVERB_APP_KEY and REVERB_APP_SECRET.']
    }
    const problems: string[] = []
    apps.forEach((app, index) => {
        const which = apps.length === 1 ? 'The application' : `Application ${index + 1} (id "${app.id}")`
        const missing = (
            [
                ['REVERB_APP_ID', app.id],
                ['REVERB_APP_KEY', app.key],
                ['REVERB_APP_SECRET', app.secret],
            ] as const
        )
            .filter(([, value]) => typeof value !== 'string' || value === '')
            .map(([name]) => name)
        if (missing.length > 0) problems.push(`${which} has no ${missing.join(', ')}.`)
        if (apps.findIndex((other) => other.id === app.id) !== index) problems.push(`Two applications have the id "${app.id}".`)
        if (apps.findIndex((other) => other.key === app.key) !== index) problems.push(`Two applications have the key "${app.key}".`)
        if (app.maxMessageSize < 1)
            problems.push(`${which} has REVERB_APP_MAX_MESSAGE_SIZE ${app.maxMessageSize}; it takes at least 1 byte.`)
        if (app.maxSubscriptions !== undefined && !(app.maxSubscriptions >= 1))
            problems.push(`${which} has REVERB_APP_MAX_SUBSCRIPTIONS ${app.maxSubscriptions}; it takes at least 1 channel.`)
    })
    return problems
}

/**
 * Whether an allowed origin stays within one host or its subdomains: `shop.test`, `*.shop.test`, `eu-*.shop.test`. A
 * `*` matches dots too, so only what follows the last one bounds a match: it must be a dot and a host of two labels or
 * more. A lone `*` is the documented way to accept every origin.
 */
function withinOneHost(pattern: string): boolean {
    const at = pattern.lastIndexOf('*')
    return pattern === '*' || at === -1 || /^\.[^.]+(?:\.[^.]+)+$/.test(pattern.slice(at + 1))
}

/**
 * What the settings allow but likely do not mean, printed when the server starts: an allowed origin whose `*` reaches
 * the hosts of other sites, as `example.*` matches `example.evil.com`.
 */
export function reverbWarnings(apps: readonly Frozen<ReverbAppConfig>[]): string[] {
    const warnings: string[] = []
    apps.forEach((app, index) => {
        const which = apps.length === 1 ? 'The application' : `Application ${index + 1} (id "${app.id}")`
        for (const pattern of app.allowedOrigins) {
            if (withinOneHost(pattern)) continue
            warnings.push(
                `${which} allows the origin "${pattern}", which matches the hosts of other sites too: * matches any characters, dots included, so example.* matches example.evil.com. Write the whole host, with * only at the start, as in *.example.com.`,
            )
        }
    })
    return warnings
}

/** A path segment, unescaped; null when its escapes are malformed. */
function decoded(segment: string): string | null {
    try {
        return decodeURIComponent(segment)
    } catch {
        return null
    }
}

/** The path of a URL, and its query. */
function split(url: string): { path: string; query: URLSearchParams } {
    const at = url.indexOf('?')
    return at === -1
        ? { path: url, query: new URLSearchParams() }
        : { path: url.slice(0, at), query: new URLSearchParams(url.slice(at + 1)) }
}

/** Whether a connection from `origin` may connect: `*` matches any part of a host. */
export function originAllowed(allowed: readonly string[], origin: string | null): boolean {
    if (allowed.includes('*')) return true
    if (origin === null || origin === '') return false
    let host: string
    try {
        host = new URL(origin).hostname.toLowerCase()
    } catch {
        return false
    }
    if (host === '') return false
    return allowed.some((pattern) => {
        const source = pattern
            .toLowerCase()
            .split('*')
            .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
            .join('.*')
        return new RegExp(`^${source}$`).test(host)
    })
}

export class ReverbServer {
    readonly #apps: ReverbApp[]
    readonly #config: Frozen<ReverbConfig>
    readonly #prefix: string
    readonly #wss: WsServer
    readonly #now: () => number
    readonly #activity: (activity: ReverbActivity) => void
    readonly #backplane: Backplane | null
    #http: Server | null = null
    #sweep: ReturnType<typeof setInterval> | null = null
    #sequence = 0
    /** Every open socket, refused ones included, so closing the server can wait for them. */
    readonly #sockets = new Set<WsSocket>()

    constructor(options: ReverbServerOptions) {
        const problems = reverbProblems(options.config.apps)
        if (problems.length > 0) throw new ReverbConfigError(problems.join('\n'))
        this.#config = options.config
        this.#now = options.now ?? (() => Temporal.Now.instant().epochMilliseconds)
        const activity = options.activity ?? (() => {})
        this.#activity = (entry) => {
            activity(entry)
            if (reverbActivityChannel.hasSubscribers) reverbActivityChannel.publish(entry)
        }
        this.#backplane =
            options.scaling === undefined
                ? null
                : new Backplane(
                      options.scaling,
                      options.config.apps.map((app) => app.id),
                  )
        this.#apps = options.config.apps.map((app) => new ReverbApp(app, this.#activity, this.#backplane))
        const trimmed = options.config.server.path.replace(/^\/+|\/+$/g, '')
        this.#prefix = trimmed === '' ? '' : `/${trimmed}`
        // Each application checks its own message size; the socket refuses anything larger than the largest.
        const maxPayload = Math.max(...options.config.apps.map((app) => app.maxMessageSize))
        this.#wss = new options.ws.WebSocketServer({ noServer: true, maxPayload, perMessageDeflate: false, clientTracking: false })
    }

    /** The address it listens on, once listening. */
    get address(): AddressInfo | null {
        const address = this.#http?.address()
        return typeof address === 'object' && address !== null ? address : null
    }

    /** Starts listening, on the configured host and port unless others are given. Resolves once it listens. */
    async listen(port: number = this.#config.server.port, host: string = this.#config.server.host): Promise<AddressInfo> {
        if (this.#http !== null) throw new ReverbConfigError('The WebSocket server is already listening.')
        await this.#backplane?.start({
            receive: (message) =>
                void this.#app(message.app)
                    ?.receive(message)
                    .catch(() => {}),
            departed: (departures) => {
                for (const { app, channel, member } of departures)
                    void this.#app(app)
                        ?.departed(channel, member)
                        .catch(() => {})
            },
            rejoin: () => {
                for (const app of this.#apps) void app.rejoin().catch(() => {})
            },
        })
        const http = createServer((request, response) => void this.#request(request, response))
        http.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => this.#upgrade(request, socket, head))
        http.on('clientError', (_error, socket) => socket.destroy())
        this.#http = http
        try {
            await new Promise<void>((resolve, reject) => {
                http.once('error', reject)
                http.listen(port, host, () => {
                    http.off('error', reject)
                    resolve()
                })
            })
        } catch (error) {
            this.#http = null
            await this.#backplane?.stop().catch(() => [])
            throw error
        }
        const interval = Math.min(...this.#apps.map((app) => app.config.pingInterval.total('milliseconds')))
        this.#sweep = setInterval(() => this.#ping(), Math.max(10, Math.floor(interval / 4)))
        this.#sweep.unref()
        return this.address!
    }

    /** How many connections are open, across the applications. */
    get connections(): number {
        return this.#apps.reduce((total, app) => total + app.connections.size, 0)
    }

    /**
     * Stops: tells every connection to reconnect (4200) and closes it, stops listening, and waits up to `grace` ms for
     * the browsers to answer the close before cutting the rest off. With scaling, it forgets its subscriptions in Redis
     * and tells the other processes' subscribers which presence members left with them.
     */
    async close(grace = 3000): Promise<void> {
        if (this.#sweep !== null) clearInterval(this.#sweep)
        this.#sweep = null
        await Promise.all(this.#apps.map((app) => app.closeAll(pusherErrors.shuttingDown)))
        if (this.#backplane !== null) {
            const departures = await this.#backplane.stop().catch(() => [])
            for (const { app, channel, member } of departures)
                await this.#app(app)
                    ?.departed(channel, member)
                    .catch(() => {})
        }
        this.#wss.close()
        const http = this.#http
        this.#http = null
        if (http !== null) {
            await new Promise<void>((resolve) => {
                http.close(() => resolve())
                http.closeAllConnections()
            })
        }
        const deadline = performance.now() + grace
        while (this.#sockets.size > 0 && performance.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10))
        for (const socket of this.#sockets) socket.terminate()
        this.#sockets.clear()
    }

    #app(id: string): ReverbApp | undefined {
        return this.#apps.find((app) => app.id === id)
    }

    /** The path after the server's prefix, or null when the path is not under it. */
    #route(path: string): string | null {
        if (this.#prefix === '') return path
        if (path === this.#prefix) return '/'
        return path.startsWith(`${this.#prefix}/`) ? path.slice(this.#prefix.length) : null
    }

    async #request(request: IncomingMessage, response: ServerResponse): Promise<void> {
        const { path: fullPath, query } = split(request.url ?? '/')
        const path = this.#route(fullPath)
        try {
            if (path === '/up' && (request.method === 'GET' || request.method === 'HEAD')) {
                response.writeHead(200, { 'content-type': 'application/json' })
                response.end(JSON.stringify({ health: 'OK' }))
                return
            }
            if (path !== null && /^\/app\/[^/]+$/.test(path)) {
                response.writeHead(426, { 'content-type': 'text/plain; charset=utf-8', upgrade: 'websocket' })
                response.end('This address takes WebSocket connections.')
                return
            }
            const context = {
                apps: this.#apps,
                maxRequestSize: this.#config.server.maxRequestSize,
                now: () => Math.floor(this.#now() / 1000),
            }
            if (path !== null && (await answerApi(context, request, response, path, fullPath, query))) return
            response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
            response.end('Not found.')
        } catch {
            if (!response.headersSent) response.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
            response.end('The server could not answer the request.')
        }
    }

    #upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
        // A browser that goes away mid-handshake is no error of the server's.
        socket.on('error', () => socket.destroy())
        const { path: fullPath } = split(request.url ?? '/')
        const path = this.#route(fullPath)
        const match = path === null ? null : /^\/app\/([^/]+)$/.exec(path)
        if (match === null || request.method !== 'GET') {
            socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
            return
        }
        const key = decoded(match[1]!)
        const origin = typeof request.headers.origin === 'string' ? request.headers.origin : null
        this.#wss.handleUpgrade(request, socket, head, (ws) => {
            this.#sockets.add(ws)
            ws.on('close', () => this.#sockets.delete(ws))
            ws.on('error', () => ws.terminate())
            this.#open(ws, key ?? '', origin)
        })
    }

    #refuse(ws: WsSocket, app: string | null, origin: string | null, error: PusherError): void {
        ws.send(errorFrame(error))
        ws.close(error.code, error.message)
        this.#activity({ kind: 'refused', app, origin, error })
    }

    #open(ws: WsSocket, key: string, origin: string | null): void {
        const app = this.#apps.find((candidate) => candidate.config.key === key)
        const refusal =
            app === undefined
                ? pusherErrors.unknownApp
                : !originAllowed(app.config.allowedOrigins, origin)
                  ? pusherErrors.originNotAllowed
                  : app.hasRoom()
                    ? null
                    : pusherErrors.overQuota
        if (app === undefined || refusal !== null) {
            this.#refuse(ws, app?.id ?? null, origin, refusal ?? pusherErrors.unknownApp)
            return
        }

        const socketId = `${randomInt(1, 1_000_000_000)}.${++this.#sequence}`
        const connection = new Connection(app, socketId, ws, this.#now())
        app.connections.set(socketId, connection)
        ws.on('message', (data, isBinary) => this.#message(connection, data, isBinary))
        ws.on('ping', () => {
            connection.controlFrames = true
            connection.touch(this.#now())
        })
        ws.on('pong', () => connection.touch(this.#now()))
        ws.on('close', () => void app.disconnect(connection).catch(() => {}))
        ws.on('error', () => void app.disconnect(connection).catch(() => {}))
        const activityTimeout = Math.max(1, Math.round(app.config.activityTimeout.total('seconds')))
        connection.send(frame('pusher:connection_established', { socket_id: socketId, activity_timeout: activityTimeout }))
        this.#activity({ kind: 'connected', app: app.id, socket: socketId, origin })
    }

    #message(connection: Connection, data: Buffer | ArrayBuffer | Buffer[], isBinary: boolean): void {
        const now = this.#now()
        connection.touch(now)
        const bytes = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer)
        const { app } = connection
        if (bytes.length > app.config.maxMessageSize) {
            connection.socket.close(1009, 'Message too big')
            return
        }
        const text = bytes.toString('utf8')
        this.#activity({ kind: 'received', app: app.id, socket: connection.socketId, message: text })
        if (!connection.allows(now)) {
            this.#fail(connection, pusherErrors.rateLimited)
            if (app.config.rateLimiting.terminate) connection.close()
            return
        }
        const message = isBinary ? ({ kind: 'invalid' } as const) : parseMessage(text)
        connection
            .enqueue(() => (connection.closed ? undefined : this.#handle(connection, message)))
            .catch(() => {
                // Redis failed, with scaling: the browser reconnects and subscribes again.
                this.#fail(connection, pusherErrors.serverError)
                connection.close()
                void app.disconnect(connection).catch(() => {})
            })
    }

    async #handle(connection: Connection, message: ClientMessage): Promise<void> {
        const { app } = connection
        switch (message.kind) {
            case 'ping':
                connection.send(frame('pusher:pong'))
                return
            case 'pong':
            case 'ignored':
                return
            case 'invalid':
                this.#fail(connection, pusherErrors.invalidMessage)
                return
            case 'subscribe':
                await this.#subscribe(connection, message)
                return
            case 'unsubscribe':
                await app.unsubscribe(connection, message.channel)
                return
            case 'client': {
                const error = await app.whisper(connection, message.event, message.channel, message.data)
                if (error !== null) this.#fail(connection, error)
                return
            }
        }
    }

    #fail(connection: Connection, error: PusherError): void {
        connection.error(error)
        this.#activity({ kind: 'error', app: connection.app.id, socket: connection.socketId, error })
    }

    /**
     * Subscribes a connection to a channel: a public one at once; a private or presence one when its `auth` is the
     * application's signature, which /broadcasting/auth gave the browser. A wrong one is answered with 4009 and the
     * connection stays open, as Laravel Reverb answers it.
     *
     * A name with other characters than a channel's is refused: one with a colon would make the signed text
     * `socket:channel:channel_data` ambiguous, and with scaling would share Redis keys with another channel. So is
     * `channel_data` on a channel that is not a presence channel, where no member is named, so that the server does not
     * rely on the application's signatures alone to keep a `user_id` off a private channel. So is a subscription past
     * the application's limit, so one connection cannot make the server hold any number of channels.
     */
    async #subscribe(connection: Connection, message: Extract<ClientMessage, { kind: 'subscribe' }>): Promise<void> {
        const name = message.channel
        if (!isChannelName(name)) {
            const reason =
                name === ''
                    ? 'Channel name is empty'
                    : name.length > maxChannelName
                      ? 'Channel name is too long'
                      : 'Channel name is invalid'
            connection.send(frame('pusher:subscription_error', { type: 'InvalidChannelName', error: reason, status: 4300 }, name))
            return
        }
        if (message.channelData !== null && channelKind(name) !== 'presence') {
            const error = 'Channel data is accepted on presence channels only'
            connection.send(frame('pusher:subscription_error', { type: 'InvalidChannelData', error, status: 4300 }, name))
            return
        }
        const { app } = connection
        const limit = app.config.maxSubscriptions ?? defaultMaxSubscriptions
        if (!connection.channels.has(name) && connection.channels.size >= limit) {
            const error = `Subscription limit reached: a connection subscribes to ${limit} channels at most`
            connection.send(frame('pusher:subscription_error', { type: 'LimitReached', error, status: 4300 }, name))
            return
        }
        if (channelKind(name) !== 'public' && !app.authorizes(connection, name, message.auth, message.channelData)) {
            this.#fail(connection, pusherErrors.unauthorized)
            return
        }
        await app.subscribe(connection, name, message.channelData, message.member)
    }

    /** Pings each connection silent for its ping interval, and closes one that stayed silent as long again. */
    #ping(): void {
        const now = this.#now()
        for (const app of this.#apps) {
            const interval = app.config.pingInterval.total('milliseconds')
            for (const connection of [...app.connections.values()]) {
                if (now - connection.lastActive < interval) continue
                if (connection.pinged) {
                    connection.close(pusherErrors.pongNotReceived)
                    void app.disconnect(connection).catch(() => {})
                    continue
                }
                connection.pinged = true
                connection.lastActive = now
                if (connection.controlFrames) connection.socket.ping()
                else connection.send(frame('pusher:ping'))
            }
        }
    }
}
