// One application the WebSocket server serves: its open connections and its channels with subscribers. A channel exists
// while it has subscribers, and is forgotten when the last one leaves, with a cache channel's latest event.
//
// A presence channel counts each user once, however many tabs they subscribe from: the others hear of a member when
// their first connection joins, and that they left when their last one leaves.
//
// With a backplane (REVERB_SCALING_ENABLED), several server processes serve the application as one: each keeps its own
// connections, while subscriptions, presence members and cached events live in Redis, and what a channel's subscribers
// must receive reaches every process.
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
    memberChange,
    type PusherError,
    pusherErrors,
} from './protocol.ts'
import type { Backplane, BackplaneMessage } from './scaling.ts'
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
    /** Whether it closed, so the messages it sent before are no longer handled. */
    closed = false
    readonly app: ReverbApp
    readonly socketId: string
    readonly socket: WsSocket
    #window: { started: number; attempts: number } | null = null
    #queue: Promise<void> = Promise.resolve()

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

    /**
     * Runs `task` once the tasks queued before it are done, so the connection's messages are handled one at a time, in
     * the order they came, even when handling one waits for Redis.
     */
    enqueue(task: () => Promise<void> | void): Promise<void> {
        const next = this.#queue.then(task)
        this.#queue = next.catch(() => {})
        return next
    }

    /** Resolves once the queued tasks are done. */
    idle(): Promise<void> {
        return this.#queue
    }
}

/** A connection's subscription to a channel. */
export interface Subscriber {
    readonly connection: Connection
    /** Who it subscribes as, on a presence channel; null without channel_data. */
    readonly member: Member | null
    /** The channel_data the application signed, which the others receive when it joins as a new member. */
    readonly channelData: string | null
    /**
     * The messages for it held back while its subscription is being recorded, before it is told the subscription
     * succeeded; null once it was told.
     */
    pending: string[] | null
    /**
     * On a presence channel scaled through Redis, the keys of the members it knows of once it was told the subscription
     * succeeded: those the list named, then each join and leave it heard of since. Null otherwise.
     */
    known: Set<string> | null
}

/**
 * Whether a subscriber hears of a presence member joining or leaving: not when it already knows, as when another
 * process announces a member its list named, or a leave from before the list was made. Notes what it hears.
 */
function news(subscriber: Subscriber, change: { readonly added: boolean; readonly key: string }): boolean {
    const known = subscriber.known
    if (known === null) return true
    if (change.added === known.has(change.key)) return false
    if (change.added) known.add(change.key)
    else known.delete(change.key)
    return true
}

/** What pusher_internal:subscription_succeeded carries on a presence channel. */
export function presenceData(members: readonly Member[]): object {
    return {
        presence: {
            count: members.length,
            ids: members.map((member) => member.id),
            hash: Object.fromEntries(members.map((member) => [member.key, member.info ?? {}])),
        },
    }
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
     * Adds a connection's subscription, replacing one it has; `pending` holds its messages back until it is told the
     * subscription succeeded. Says whether it joins a presence channel as a new member, which the others are told.
     */
    subscribe(
        connection: Connection,
        member: Member | null,
        channelData: string | null,
        pending: boolean,
    ): { subscriber: Subscriber; joins: boolean } {
        this.unsubscribe(connection.socketId)
        const subscriber: Subscriber = { connection, member, channelData, pending: pending ? [] : null, known: null }
        this.subscribers.set(connection.socketId, subscriber)
        if (this.kind !== 'presence') return { subscriber, joins: false }
        const key = member?.key ?? null
        if (key === null) {
            this.#anonymous++
            return { subscriber, joins: true }
        }
        const subscriptions = this.#members.get(key)
        if (subscriptions !== undefined) {
            subscriptions.push(subscriber)
            return { subscriber, joins: false }
        }
        this.#members.set(key, [subscriber])
        return { subscriber, joins: true }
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

    /**
     * Sends a message to every subscriber but `except`, and says how many received it. A presence member's join or
     * leave skips the subscribers that already know of it.
     */
    broadcast(text: string, except: string | null): number {
        const change = this.kind === 'presence' ? memberChange(text) : null
        let recipients = 0
        for (const [socket, subscriber] of this.subscribers) {
            if (socket === except) continue
            if (subscriber.pending !== null) subscriber.pending.push(text)
            else if (change === null || news(subscriber, change)) subscriber.connection.send(text)
            else continue
            recipients++
        }
        return recipients
    }

    /**
     * Sends a subscriber the messages held back for it, and stops holding them back. On a presence channel, `members` are
     * those its subscription_succeeded listed: from then on it hears only of the joins and leaves that change what it
     * knows, so each member is announced once. Another process may announce a member after the list was made with them
     * in it, and the announcement may arrive after the subscriber was told the list: the two come over different Redis
     * connections.
     */
    release(subscriber: Subscriber, members: readonly Member[] = []): void {
        const pending = subscriber.pending ?? []
        subscriber.pending = null
        if (this.kind === 'presence') subscriber.known = new Set(members.flatMap((member) => (member.key === null ? [] : [member.key])))
        for (const text of pending) {
            const change = subscriber.known === null ? null : memberChange(text)
            if (change === null || news(subscriber, change)) subscriber.connection.send(text)
        }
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
        return this.kind === 'presence' ? presenceData(this.members()) : {}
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

function memberAdded(name: string, channelData: string | null): string {
    return frame('pusher_internal:member_added', channelData ?? '{}', name)
}

function memberRemoved(name: string, member: Member): string {
    return frame('pusher_internal:member_removed', { user_id: member.id }, name)
}

export class ReverbApp {
    readonly config: Frozen<ReverbAppConfig>
    readonly connections = new Map<string, Connection>()
    readonly #channels = new Map<string, Channel>()
    readonly #activity: (activity: ReverbActivity) => void
    readonly #backplane: Backplane | null
    /** How many of its connections are subscribed to at least one channel. */
    #subscribed = 0

    constructor(config: Frozen<ReverbAppConfig>, activity: (activity: ReverbActivity) => void, backplane: Backplane | null = null) {
        this.config = config
        this.#activity = activity
        this.#backplane = backplane
    }

    get id(): string {
        return this.config.id
    }

    /** Whether one more connection fits under REVERB_APP_MAX_CONNECTIONS, which each process counts on its own. */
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
     * channel_data the application signed. Subscribing again to a channel leaves it first.
     */
    async subscribe(connection: Connection, name: string, channelData: string | null, member: Member | null): Promise<void> {
        if (connection.channels.has(name)) await this.unsubscribe(connection, name)
        let channel = this.#channels.get(name)
        if (channel === undefined) {
            channel = new Channel(name)
            this.#channels.set(name, channel)
        }
        const backplane = this.#backplane
        const { subscriber, joins } = channel.subscribe(connection, member, channelData, backplane !== null)
        connection.channels.add(name)
        if (connection.channels.size === 1) this.#count(1)
        this.#activity({ kind: 'subscribed', app: this.id, socket: connection.socketId, channel: name })
        if (backplane === null) {
            connection.send(frame('pusher_internal:subscription_succeeded', channel.subscriptionData(), name))
            if (channel.caches) connection.send(channel.cached ?? frame('pusher:cache_miss', undefined, name))
            if (joins) channel.broadcast(memberAdded(name, channelData), connection.socketId)
            return
        }

        // Recorded in Redis before anything else this process asks of it, so a leave that follows comes after it.
        const joined = await backplane.join(this.id, name, connection.socketId, channel.kind === 'presence', member, channel.caches)
        // It unsubscribed, or closed, meanwhile.
        if (channel.subscribers.get(connection.socketId) !== subscriber) return
        const data = channel.kind === 'presence' ? presenceData(joined.members) : {}
        connection.send(frame('pusher_internal:subscription_succeeded', data, name))
        if (channel.caches) connection.send(joined.cached ?? frame('pusher:cache_miss', undefined, name))
        channel.release(subscriber, joined.members)
        if (joined.joined) await this.#deliver(name, memberAdded(name, channelData), connection.socketId, false)
    }

    async unsubscribe(connection: Connection, name: string): Promise<void> {
        if (!connection.channels.delete(name)) return
        if (connection.channels.size === 0) this.#count(-1)
        const channel = this.#channels.get(name)
        const left = channel?.unsubscribe(connection.socketId)
        if (channel !== undefined && channel.subscribers.size === 0) this.#channels.delete(name)
        this.#activity({ kind: 'unsubscribed', app: this.id, socket: connection.socketId, channel: name })
        const backplane = this.#backplane
        if (backplane === null) {
            if (left && channel !== undefined && channel.subscribers.size > 0) channel.broadcast(memberRemoved(name, left), null)
            return
        }
        const departed = await backplane.leave(this.id, name, connection.socketId)
        if (departed !== null) await this.#deliver(name, memberRemoved(name, departed), null, false)
    }

    /**
     * Forgets a connection that closed: at once from the connections counted, and from its channels once the messages it
     * sent before are handled.
     */
    disconnect(connection: Connection): Promise<void> {
        if (this.connections.get(connection.socketId) !== connection) return Promise.resolve()
        this.connections.delete(connection.socketId)
        connection.closed = true
        return connection.enqueue(async () => {
            await Promise.all([...connection.channels].map((name) => this.unsubscribe(connection, name)))
            this.#activity({ kind: 'disconnected', app: this.id, socket: connection.socketId })
        })
    }

    /**
     * Closes every connection as the server stops, telling each browser why, and forgets them here without telling the
     * other processes: stopping the backplane forgets this process's subscriptions at once. Resolves once the messages
     * they sent before are handled.
     */
    closeAll(error: PusherError): Promise<void> {
        const connections = [...this.connections.values()]
        for (const connection of connections) {
            connection.close(error)
            connection.closed = true
            connection.channels.clear()
            this.#activity({ kind: 'disconnected', app: this.id, socket: connection.socketId })
        }
        this.connections.clear()
        this.#channels.clear()
        this.#subscribed = 0
        return Promise.all(connections.map((connection) => connection.idle())).then(() => {})
    }

    /**
     * Sends an event the application published to each channel's subscribers but the socket `except`. A cache channel
     * keeps it for those who subscribe later, while it has subscribers.
     */
    async publish(event: string, data: string, channels: readonly string[], except: string | null): Promise<void> {
        const caches = !event.startsWith('pusher_internal:')
        for (const name of new Set(channels)) {
            const recipients = await this.#deliver(name, frame(event, data, name), except, caches)
            if (recipients !== null) this.#activity({ kind: 'published', app: this.id, event, channel: name, recipients })
        }
    }

    /**
     * Relays a client event, such as Echo's whisper, to the channel's other subscribers. Returns the error to answer
     * with when the connection may not send it: client events go on private and presence channels only, from the
     * connections REVERB_APP_ACCEPT_CLIENT_EVENTS_FROM accepts.
     */
    async whisper(connection: Connection, event: string, name: string, data: unknown): Promise<PusherError | null> {
        if (channelKind(name) === 'public') return pusherErrors.clientEvents
        const accepted = this.config.acceptClientEventsFrom
        if (accepted === 'none') return pusherErrors.clientEventsDisabled
        const subscriber = this.#channels.get(name)?.subscribers.get(connection.socketId)
        if (subscriber === undefined && accepted !== 'all') return pusherErrors.notAMember
        const text = clientEventFrame(event, name, data, subscriber?.member?.id ?? null)
        const recipients = await this.#deliver(name, text, connection.socketId, true)
        if (recipients !== null) {
            this.#activity({ kind: 'whispered', app: this.id, socket: connection.socketId, event, channel: name, recipients })
        }
        return null
    }

    /** The ids of a presence channel's users, in the order they joined; why not, when it has none or is not one. */
    async users(name: string): Promise<unknown[] | 'unoccupied' | 'not presence'> {
        const backplane = this.#backplane
        if (backplane === null) {
            const channel = this.#channels.get(name)
            if (channel === undefined) return 'unoccupied'
            if (channel.kind !== 'presence') return 'not presence'
            return channel.members().map((member) => member.id)
        }
        if ((await backplane.counts(this.id, name)).subscriptions === 0) return 'unoccupied'
        if (channelKind(name) !== 'presence') return 'not presence'
        return (await backplane.members(this.id, name)).map((member) => member.id)
    }

    /**
     * Closes every connection subscribed to a presence channel as the user `id` (compared as text), as Laravel Reverb
     * terminates a user's connections, on every process.
     */
    async terminate(id: string): Promise<void> {
        await this.#backplane?.send({ kind: 'terminate', app: this.id, user: id })
        await this.#terminateHere(id)
    }

    /** A channel's details, as the HTTP API answers them. */
    async info(name: string, want: InfoFields): Promise<Record<string, unknown>> {
        const counts = await this.#counts(name)
        const details: Record<string, unknown> = {}
        if (want.occupied) details.occupied = counts !== null
        if (counts === null) return details
        const presence = channelKind(name) === 'presence'
        if (want.subscriptionCount && !presence) details.subscription_count = counts.subscriptions
        if (want.userCount && presence) details.user_count = counts.users
        return details
    }

    /** The channels with subscribers whose names start with `prefix`, by name, with their details. */
    async list(prefix: string, want: InfoFields): Promise<Record<string, Record<string, unknown>>> {
        const all = this.#backplane === null ? [...this.#channels.keys()].sort() : await this.#backplane.channels(this.id)
        const names = all.filter((name) => name.startsWith(prefix))
        const details = await Promise.all(names.map((name) => this.info(name, { ...want, occupied: false })))
        return Object.fromEntries(names.map((name, index) => [name, details[index]!]))
    }

    /** How many connections are subscribed to at least one channel, on every process. */
    async subscribed(): Promise<number> {
        return this.#backplane === null ? this.#subscribed : await this.#backplane.subscribed(this.id)
    }

    /** Handles what another process sent: a message for this process's subscribers, or closing a user's connections. */
    async receive(message: BackplaneMessage): Promise<void> {
        if (message.kind === 'deliver') this.#channels.get(message.channel)?.broadcast(message.text, message.except)
        else await this.#terminateHere(message.user)
    }

    /** Tells every process's subscribers that a member left, as when the process they were connected to went away. */
    async departed(name: string, member: Member): Promise<void> {
        await this.#deliver(name, memberRemoved(name, member), null, false)
    }

    /**
     * Records this process's subscriptions again, after the others presumed it gone and forgot them, and announces the
     * members who join again.
     */
    async rejoin(): Promise<void> {
        const backplane = this.#backplane
        if (backplane === null) return
        await backplane.count(this.id, this.#subscribed)
        for (const channel of [...this.#channels.values()]) {
            const presence = channel.kind === 'presence'
            for (const subscriber of [...channel.subscribers.values()]) {
                const socket = subscriber.connection.socketId
                const joined = await backplane.join(this.id, channel.name, socket, presence, subscriber.member, channel.caches)
                if (joined.joined) await this.#deliver(channel.name, memberAdded(channel.name, subscriber.channelData), null, false)
            }
        }
    }

    /**
     * Sends a message to a channel's subscribers but `except`, on this process and, through the backplane, on the
     * others; a cache channel keeps it when `cache`. Says how many of this process's connections received it; null when
     * the channel has no subscriber here.
     */
    async #deliver(name: string, text: string, except: string | null, cache: boolean): Promise<number | null> {
        const backplane = this.#backplane
        if (backplane !== null) {
            if (cache && channelCaches(name)) await backplane.cache(this.id, name, text)
            await backplane.send({ kind: 'deliver', app: this.id, channel: name, text, except })
        }
        const channel = this.#channels.get(name)
        if (channel === undefined) return null
        if (cache && channel.caches) channel.cached = text
        return channel.broadcast(text, except)
    }

    async #terminateHere(id: string): Promise<void> {
        const connections = new Set<Connection>()
        for (const channel of this.#channels.values()) {
            if (channel.kind === 'presence') for (const connection of channel.connectionsOf(id)) connections.add(connection)
        }
        await Promise.all(
            [...connections].map((connection) => {
                connection.close()
                return this.disconnect(connection)
            }),
        )
    }

    /** A channel's subscriptions and presence users, on every process; null when it has no subscriber. */
    async #counts(name: string): Promise<{ subscriptions: number; users: number } | null> {
        if (this.#backplane === null) {
            const channel = this.#channels.get(name)
            return channel === undefined ? null : { subscriptions: channel.subscribers.size, users: channel.userCount }
        }
        const counts = await this.#backplane.counts(this.id, name)
        return counts.subscriptions === 0 ? null : counts
    }

    /**
     * Counts a connection that subscribed to its first channel, or left its last, and records the count in Redis for the
     * other processes. The write goes before the subscription's own, so it is done when the subscription is.
     */
    #count(change: 1 | -1): void {
        this.#subscribed += change
        this.#backplane?.count(this.id, this.#subscribed).catch(() => {
            // Redis is unreachable: the next change records the count again.
        })
    }
}
