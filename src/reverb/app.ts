// One application the WebSocket server serves: its open connections and its channels with subscribers. A channel exists
// while it has subscribers, and is forgotten when the last one leaves, with a cache channel's latest event.
//
// A presence channel counts each user once, however many tabs they subscribe from: the others hear of a member when
// their first connection joins, and that they left when their last one leaves.
import { timingSafeEqual } from 'node:crypto'
import { pusherHmac } from '../broadcast/index.ts'
import type { ReverbAppConfig } from '../config/index.ts'
import type { Frozen } from '../support/index.ts'
import {
    type ChannelKind,
    channelCaches,
    channelKind,
    clientEventFrame,
    errorFrame,
    frame,
    type Member,
    type PusherError,
    pusherErrors,
} from './protocol.ts'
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
    | {
          readonly kind: 'whispered'
          readonly app: string
          readonly socket: string
          readonly event: string
          readonly channel: string
          readonly recipients: number
      }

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

/** A connection's subscription to a channel. */
export interface Subscriber {
    readonly connection: Connection
    /** Who it subscribes as, on a presence channel; null without channel_data. */
    readonly member: Member | null
}

/** A channel with subscribers. */
export class Channel {
    readonly name: string
    readonly kind: ChannelKind
    /** Whether it replays its latest event to each new subscriber. */
    readonly caches: boolean
    /** A cache channel's latest event, as sent; null until there is one. */
    cached: string | null = null
    /** Its subscribers, by socket id. */
    readonly subscribers = new Map<string, Subscriber>()
    /**
     * A presence channel's members by user key, in the order they joined, each with its subscriptions in the order they
     * came. The first subscription stands for the member.
     */
    readonly #members = new Map<string, Subscriber[]>()
    /** Presence subscriptions whose channel_data names no user, which leave the member list unknown. */
    #anonymous = 0

    constructor(name: string) {
        this.name = name
        this.kind = channelKind(name)
        this.caches = channelCaches(name)
    }

    /**
     * Adds a connection's subscription, replacing one it has. Says whether it joins a presence channel as a new member,
     * which the other subscribers are told.
     */
    subscribe(connection: Connection, member: Member | null): boolean {
        this.unsubscribe(connection.socketId)
        const subscriber: Subscriber = { connection, member }
        this.subscribers.set(connection.socketId, subscriber)
        if (this.kind !== 'presence') return false
        const key = member?.key ?? null
        if (key === null) {
            this.#anonymous++
            return true
        }
        const subscriptions = this.#members.get(key)
        if (subscriptions !== undefined) {
            subscriptions.push(subscriber)
            return false
        }
        this.#members.set(key, [subscriber])
        return true
    }

    /**
     * Removes a connection's subscription: undefined when it had none; the member who left, when it was a presence
     * member's last connection; null otherwise.
     */
    unsubscribe(socketId: string): Member | null | undefined {
        const subscriber = this.subscribers.get(socketId)
        if (subscriber === undefined) return undefined
        this.subscribers.delete(socketId)
        if (this.kind !== 'presence') return null
        const key = subscriber.member?.key ?? null
        if (key === null) {
            this.#anonymous--
            return null
        }
        const subscriptions = this.#members.get(key)!
        subscriptions.splice(subscriptions.indexOf(subscriber), 1)
        if (subscriptions.length > 0) return null
        this.#members.delete(key)
        return subscriber.member
    }

    /** Sends a message to every subscriber but `except`, and says how many received it. */
    broadcast(text: string, except: string | null): number {
        let recipients = 0
        for (const [socket, { connection }] of this.subscribers) {
            if (socket === except) continue
            connection.send(text)
            recipients++
        }
        return recipients
    }

    /** A presence channel's members, in the order they joined; none while a subscriber names no user. */
    members(): Member[] {
        if (this.#anonymous > 0) return []
        return [...this.#members.values()].map((subscriptions) => subscriptions[0]!.member!)
    }

    /** How many users are subscribed to a presence channel. */
    get userCount(): number {
        return this.#members.size
    }

    /** The connections subscribed to a presence channel as the user with this key. */
    connectionsOf(key: string): Connection[] {
        return (this.#members.get(key) ?? []).map((subscriber) => subscriber.connection)
    }

    /** What pusher_internal:subscription_succeeded carries: a presence channel's members, an empty object otherwise. */
    subscriptionData(): object {
        if (this.kind !== 'presence') return {}
        const members = this.members()
        return {
            presence: {
                count: members.length,
                ids: members.map((member) => member.id),
                hash: Object.fromEntries(members.map((member) => [member.key, member.info ?? {}])),
            },
        }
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

    /** Whether a subscription's `auth` is the application's signature of the socket id, the channel and its channel_data. */
    authorizes(connection: Connection, channel: string, auth: string | null, channelData: string | null): boolean {
        if (auth === null || auth === '') return false
        // `key:signature`, of which only the signature counts, as Laravel Reverb checks it.
        const colon = auth.indexOf(':')
        const given = Buffer.from(colon === -1 ? auth : auth.slice(colon + 1))
        const signed = channelData === null ? `${connection.socketId}:${channel}` : `${connection.socketId}:${channel}:${channelData}`
        const expected = Buffer.from(pusherHmac(this.config.secret, signed))
        return given.length === expected.length && timingSafeEqual(given, expected)
    }

    /**
     * Subscribes a connection, which the server has authorized, and answers it with subscription_succeeded, then a cache
     * channel's latest event (or pusher:cache_miss). A new presence member is announced to the others with the
     * channel_data the application signed.
     */
    subscribe(connection: Connection, name: string, channelData: string | null, member: Member | null): Channel {
        let channel = this.#channels.get(name)
        if (channel === undefined) {
            channel = new Channel(name)
            this.#channels.set(name, channel)
        }
        const joins = channel.subscribe(connection, member)
        connection.channels.add(name)
        connection.send(frame('pusher_internal:subscription_succeeded', channel.subscriptionData(), name))
        if (channel.caches) connection.send(channel.cached ?? frame('pusher:cache_miss', undefined, name))
        if (joins) channel.broadcast(frame('pusher_internal:member_added', channelData ?? '{}', name), connection.socketId)
        this.#activity({ kind: 'subscribed', app: this.id, socket: connection.socketId, channel: name })
        return channel
    }

    unsubscribe(connection: Connection, name: string): void {
        if (!connection.channels.delete(name)) return
        const channel = this.#channels.get(name)
        if (channel !== undefined) {
            const left = channel.unsubscribe(connection.socketId)
            if (channel.subscribers.size === 0) this.#channels.delete(name)
            else if (left) channel.broadcast(frame('pusher_internal:member_removed', { user_id: left.id }, name), null)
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

    /**
     * Sends an event the application published to each channel's subscribers but the socket `except`. A cache channel
     * keeps it for those who subscribe later, while it has subscribers.
     */
    publish(event: string, data: string, channels: readonly string[], except: string | null): void {
        for (const name of new Set(channels)) {
            const channel = this.#channels.get(name)
            if (channel === undefined) continue
            const text = frame(event, data, name)
            if (channel.caches && !event.startsWith('pusher_internal:')) channel.cached = text
            const recipients = channel.broadcast(text, except)
            this.#activity({ kind: 'published', app: this.id, event, channel: name, recipients })
        }
    }

    /**
     * Relays a client event, such as Echo's whisper, to the channel's other subscribers. Returns the error to answer
     * with when the connection may not send it: client events go on private and presence channels only, from the
     * connections REVERB_APP_ACCEPT_CLIENT_EVENTS_FROM accepts.
     */
    whisper(connection: Connection, event: string, name: string, data: unknown): PusherError | null {
        if (channelKind(name) === 'public') return pusherErrors.clientEvents
        const accepted = this.config.acceptClientEventsFrom
        if (accepted === 'none') return pusherErrors.clientEventsDisabled
        const channel = this.#channels.get(name)
        const subscriber = channel?.subscribers.get(connection.socketId)
        if (subscriber === undefined && accepted !== 'all') return pusherErrors.notAMember
        if (channel === undefined) return null
        const text = clientEventFrame(event, name, data, subscriber?.member?.id ?? null)
        if (channel.caches) channel.cached = text
        const recipients = channel.broadcast(text, connection.socketId)
        this.#activity({ kind: 'whispered', app: this.id, socket: connection.socketId, event, channel: name, recipients })
        return null
    }

    /** The ids of a presence channel's users, in the order they joined; why not, when it has none or is not one. */
    users(name: string): unknown[] | 'unoccupied' | 'not presence' {
        const channel = this.#channels.get(name)
        if (channel === undefined) return 'unoccupied'
        if (channel.kind !== 'presence') return 'not presence'
        return channel.members().map((member) => member.id)
    }

    /**
     * Closes every connection subscribed to a presence channel as the user `id` (compared as text), as Laravel Reverb
     * terminates a user's connections. Says how many it closed.
     */
    terminate(id: string): number {
        const connections = new Set<Connection>()
        for (const channel of this.#channels.values()) {
            if (channel.kind === 'presence') for (const connection of channel.connectionsOf(id)) connections.add(connection)
        }
        for (const connection of connections) {
            connection.close()
            this.disconnect(connection)
        }
        return connections.size
    }

    /** A channel's details, as the HTTP API answers them. */
    info(name: string, want: InfoFields): Record<string, unknown> {
        const channel = this.#channels.get(name)
        const details: Record<string, unknown> = {}
        if (want.occupied) details.occupied = channel !== undefined
        if (channel === undefined) return details
        if (want.subscriptionCount && channel.kind !== 'presence') details.subscription_count = channel.subscribers.size
        if (want.userCount && channel.kind === 'presence') details.user_count = channel.userCount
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
