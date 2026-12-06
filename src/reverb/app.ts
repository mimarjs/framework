// One application the WebSocket server serves: its open connections and its channels with subscribers. A channel exists
// while it has subscribers, and is forgotten when the last one leaves.
import type { ReverbAppConfig } from '../config/index.ts'
import type { Frozen } from '../support/index.ts'
import { type ChannelKind, channelKind, errorFrame, frame, type PusherError } from './protocol.ts'
import { type WsSocket, wsOpen } from './ws.ts'

/** What happened on the server, for `--debug` and for watching it. */
export type ReverbActivity =
    | { readonly kind: 'connected'; readonly app: string; readonly socket: string; readonly origin: string | null }
    | { readonly kind: 'refused'; readonly app: string | null; readonly origin: string | null; readonly error: PusherError }
    | { readonly kind: 'disconnected'; readonly app: string; readonly socket: string }
    | { readonly kind: 'subscribed' | 'unsubscribed'; readonly app: string; readonly socket: string; readonly channel: string }
    | { readonly kind: 'received'; readonly app: string; readonly socket: string; readonly message: string }
    | { readonly kind: 'error'; readonly app: string; readonly socket: string; readonly error: PusherError }
    | { readonly kind: 'published'; readonly app: string; readonly event: string; readonly channel: string; readonly recipients: number }

/** A browser's open connection to an application. */
export class Connection {
    /** The channels it is subscribed to. */
    readonly channels = new Set<string>()
    /** When it last sent anything, in milliseconds. */
    lastActive: number
    /** Whether the server pinged it and waits for an answer. */
    pinged = false
    /** Whether it pings with WebSocket control frames, so the server pings it the same way. */
    controlFrames = false
    readonly app: ReverbApp
    readonly socketId: string
    readonly socket: WsSocket
    #window: { started: number; attempts: number } | null = null

    constructor(app: ReverbApp, socketId: string, socket: WsSocket, now: number) {
        this.app = app
        this.socketId = socketId
        this.socket = socket
        this.lastActive = now
    }

    send(text: string): void {
        if (this.socket.readyState === wsOpen) this.socket.send(text)
    }

    error(error: PusherError): void {
        this.send(errorFrame(error))
    }

    /** Closes the connection, telling the browser why first when there is a reason. */
    close(error?: PusherError): void {
        if (error !== undefined) this.error(error)
        if (this.socket.readyState === wsOpen) this.socket.close(error?.code ?? 1000, error?.message ?? '')
    }

    touch(now: number): void {
        this.lastActive = now
        this.pinged = false
    }

    /** Counts a message against the rate limit, and says whether it may be handled. */
    allows(now: number): boolean {
        const limit = this.app.config.rateLimiting
        if (!limit.enabled) return true
        const decay = limit.decay.total('milliseconds')
        if (this.#window === null || now - this.#window.started >= decay) this.#window = { started: now, attempts: 0 }
        if (this.#window.attempts >= limit.maxAttempts) return false
        this.#window.attempts++
        return true
    }
}

/** A channel with subscribers. */
export class Channel {
    readonly name: string
    readonly kind: ChannelKind
    /** Its subscribers, by socket id. */
    readonly subscribers = new Map<string, Connection>()

    constructor(name: string) {
        this.name = name
        this.kind = channelKind(name)
    }

    /** Sends a message to every subscriber but `except`, and says how many received it. */
    broadcast(text: string, except: string | null): number {
        let recipients = 0
        for (const [socket, connection] of this.subscribers) {
            if (socket === except) continue
            connection.send(text)
            recipients++
        }
        return recipients
    }
}

/** What the HTTP API may ask about a channel: `info=occupied,subscription_count,user_count`. */
export interface InfoFields {
    readonly occupied: boolean
    readonly subscriptionCount: boolean
    readonly userCount: boolean
}

export function parseInfo(info: string | null): InfoFields {
    const fields = new Set((info ?? '').split(',').map((field) => field.trim()))
    return { occupied: fields.has('occupied'), subscriptionCount: fields.has('subscription_count'), userCount: fields.has('user_count') }
}

export class ReverbApp {
    readonly config: Frozen<ReverbAppConfig>
    readonly connections = new Map<string, Connection>()
    readonly #channels = new Map<string, Channel>()
    readonly #activity: (activity: ReverbActivity) => void

    constructor(config: Frozen<ReverbAppConfig>, activity: (activity: ReverbActivity) => void) {
        this.config = config
        this.#activity = activity
    }

    get id(): string {
        return this.config.id
    }

    /** Whether one more connection fits under REVERB_APP_MAX_CONNECTIONS. */
    hasRoom(): boolean {
        return this.config.maxConnections === null || this.connections.size < this.config.maxConnections
    }

    channel(name: string): Channel | null {
        return this.#channels.get(name) ?? null
    }

    subscribe(connection: Connection, name: string): Channel {
        let channel = this.#channels.get(name)
        if (channel === undefined) {
            channel = new Channel(name)
            this.#channels.set(name, channel)
        }
        channel.subscribers.set(connection.socketId, connection)
        connection.channels.add(name)
        this.#activity({ kind: 'subscribed', app: this.id, socket: connection.socketId, channel: name })
        return channel
    }

    unsubscribe(connection: Connection, name: string): void {
        if (!connection.channels.delete(name)) return
        const channel = this.#channels.get(name)
        if (channel !== undefined) {
            channel.subscribers.delete(connection.socketId)
            if (channel.subscribers.size === 0) this.#channels.delete(name)
        }
        this.#activity({ kind: 'unsubscribed', app: this.id, socket: connection.socketId, channel: name })
    }

    /** Forgets a connection that closed, leaving its channels. */
    disconnect(connection: Connection): void {
        if (this.connections.get(connection.socketId) !== connection) return
        for (const name of [...connection.channels]) this.unsubscribe(connection, name)
        this.connections.delete(connection.socketId)
        this.#activity({ kind: 'disconnected', app: this.id, socket: connection.socketId })
    }

    /** Sends an event the application published to each channel's subscribers but the socket `except`. */
    publish(event: string, data: string, channels: readonly string[], except: string | null): void {
        for (const name of new Set(channels)) {
            const channel = this.#channels.get(name)
            if (channel === undefined) continue
            const recipients = channel.broadcast(frame(event, data, name), except)
            this.#activity({ kind: 'published', app: this.id, event, channel: name, recipients })
        }
    }

    /** A channel's details, as the HTTP API answers them. */
    info(name: string, want: InfoFields): Record<string, unknown> {
        const channel = this.#channels.get(name)
        const details: Record<string, unknown> = {}
        if (want.occupied) details.occupied = channel !== undefined
        if (channel === undefined) return details
        if (want.subscriptionCount && channel.kind !== 'presence') details.subscription_count = channel.subscribers.size
        if (want.userCount && channel.kind === 'presence') details.user_count = channel.subscribers.size
        return details
    }

    /** The channels with subscribers whose names start with `prefix`, by name, with their details. */
    list(prefix: string, want: InfoFields): Record<string, Record<string, unknown>> {
        const names = [...this.#channels.keys()].filter((name) => name.startsWith(prefix)).sort()
        return Object.fromEntries(names.map((name) => [name, this.info(name, { ...want, occupied: false })]))
    }

    /** How many connections are subscribed to at least one channel. */
    subscribed(): number {
        let count = 0
        for (const connection of this.connections.values()) if (connection.channels.size > 0) count++
        return count
    }
}
