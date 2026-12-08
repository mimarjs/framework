// The application's broadcasting: its connections and their drivers, the channel patterns routes/channels.ts
// registers, the job that publishes each broadcast, the fake, and the auth endpoint's answer. A broadcast is shaped and
// checked when it is dispatched, queued (so it waits for the transaction to commit, and is tried again when the server
// fails), and published by the job through the connection's driver.
import diagnostics from 'node:diagnostics_channel'
import type { BroadcastConfig } from '../config/index.ts'
import type { DatabaseConnection } from '../db/index.ts'
import { abort, MimarError } from '../errors/index.ts'
import { type AnyEventBroadcast, type BroadcastChannel, EventBroadcaster, isChannel, isChannelName } from '../events/index.ts'
import { HttpRequest, type HttpResponse, json, requestSlot } from '../http/index.ts'
import { isModel } from '../model/index.ts'
import { defineJob, type JobContext, type JobDispatcher } from '../queue/index.ts'
import { currentApplication, currentScope, currentUser } from '../scope/index.ts'
import type { Clock, Frozen } from '../support/index.ts'
import { ChannelRegistry } from './channels.ts'
import {
    type BroadcastDriver,
    type BroadcastDriverFactory,
    BroadcastTooLargeError,
    builtInBroadcastDrivers,
    NullBroadcastDriver,
    pusherSettings,
} from './driver.ts'
import { BroadcastFake } from './fake.ts'
import { BroadcastRejectedError } from './pusher.ts'

/** What the `mimar:broadcast.publish` channel publishes for each broadcast sent through a connection's driver. */
export interface BroadcastPublishEvent {
    readonly connection: string
    readonly event: string
    readonly channels: readonly string[]
}

/** Traces every broadcast publish: subscribe with `diagnostics.tracingChannel('mimar:broadcast.publish')`. */
export const broadcastPublishChannel = diagnostics.tracingChannel<BroadcastPublishEvent>('mimar:broadcast.publish')

export interface BroadcastManagerOptions {
    readonly config: Frozen<BroadcastConfig>
    /** Drivers registered with `app.broadcast().extend()`. */
    readonly drivers: ReadonlyMap<string, BroadcastDriverFactory>
    /** Writes a line to the application's log. */
    readonly log: (level: 'info' | 'warning', message: string, values: Record<string, unknown>) => void
    readonly clock: Clock
    /** The queue, which the broadcasts go through. */
    readonly jobs: () => JobDispatcher
    /** The default database connection, whose transaction a faked broadcast waits for. Throws when there is none. */
    readonly database: () => DatabaseConnection
    /** APP_ENV: in `local`, a refused subscription logs the patterns it was checked against. */
    readonly environment: string
}

/** Thrown when a broadcast cannot be made, where it is dispatched. */
export class BroadcastError extends MimarError {
    constructor(message: string) {
        super('E_BROADCAST', message)
    }
}

/** Thrown when a connection names a driver that does not exist. */
export class UnknownBroadcastConnectionError extends MimarError {
    constructor(name: string, known: readonly string[]) {
        super(
            'E_UNKNOWN_BROADCAST_CONNECTION',
            `There is no broadcast connection named "${name}". The connections are ${known.join(', ')}; a driver is added with app.broadcast().extend().`,
        )
    }
}

/** What the broadcast job carries: one broadcast, ready to publish. */
export interface BroadcastJobPayload {
    readonly connection: string
    readonly channels: readonly string[]
    readonly event: string
    readonly data: Record<string, unknown>
    readonly socket: string | null
}

/** Publishes one broadcast through its connection. Registered on the queue by the application. */
export const broadcastJob = defineJob({
    name: 'mimar:broadcast',
    tries: 3,
    backoff: ['5 seconds', '30 seconds'],
    async handle(payload: BroadcastJobPayload, job: JobContext) {
        await currentApplication('the broadcast job').resolve(BroadcastManager).publish(payload, job)
    },
})

/** What `broadcast.send()` may say besides the channels, the name and the data. */
export interface SendOptions {
    /** Leave out the browser tab that made the request (its `X-Socket-Id` header). */
    readonly toOthers?: boolean
    /** The queue the broadcast goes on. */
    readonly queue?: string
}

interface Outgoing {
    readonly event: { readonly name: string } | null
    readonly name: string
    readonly channels: readonly string[]
    readonly data: Record<string, unknown>
    readonly socket: string | null
    readonly queue: string | null
}

export class BroadcastManager extends EventBroadcaster {
    static readonly builtInDrivers: readonly string[] = Object.keys(builtInBroadcastDrivers).sort()

    /** The channel patterns of routes/channels.ts. */
    readonly channels = new ChannelRegistry()
    readonly config: Frozen<BroadcastConfig>
    readonly #options: BroadcastManagerOptions
    readonly #connections = new Map<string, BroadcastDriver>()
    #fake: BroadcastFake | null = null

    constructor(options: BroadcastManagerOptions) {
        super()
        this.#options = options
        this.config = options.config
    }

    /** Whether a connection of this name exists, with a driver that exists. */
    static knows(name: string, config: Frozen<BroadcastConfig>, drivers: ReadonlyMap<string, BroadcastDriverFactory>): boolean {
        const connection = config.connections[name]
        return connection !== undefined && (connection.driver in builtInBroadcastDrivers || drivers.has(connection.driver))
    }

    /**
     * Whether broadcasts go through the queue: not when the default connection is the built-in `null` one, which drops
     * them. Only then is the broadcast job registered, so an application that does not broadcast has no job to run.
     */
    static queues(config: Frozen<BroadcastConfig>, drivers: ReadonlyMap<string, BroadcastDriverFactory>): boolean {
        const connection = config.connections[config.connection]
        return !(connection?.driver === 'null' && !drivers.has('null'))
    }

    /** What is wrong with the default connection's settings, for the startup checks. */
    static problems(config: Frozen<BroadcastConfig>, drivers: ReadonlyMap<string, BroadcastDriverFactory>): string[] {
        const connection = config.connections[config.connection]
        if (connection === undefined || drivers.has(connection.driver)) return []
        if (connection.driver !== 'reverb' && connection.driver !== 'pusher') return []
        const settings = pusherSettings(config.connection, connection)
        return typeof settings === 'string' ? [settings] : []
    }

    /** The driver of a connection: BROADCAST_CONNECTION's when none is named. */
    connection(name: string = this.config.connection): BroadcastDriver {
        const made = this.#connections.get(name)
        if (made !== undefined) return made
        const config = this.config.connections[name]
        if (config === undefined) throw new UnknownBroadcastConnectionError(name, Object.keys(this.config.connections))
        const factory = this.#options.drivers.get(config.driver) ?? builtInBroadcastDrivers[config.driver]
        if (factory === undefined) {
            throw new BroadcastError(
                `The broadcast connection "${name}" uses the driver "${config.driver}", which does not exist. Use ${BroadcastManager.builtInDrivers.join(', ')}, or register one with app.broadcast().extend().`,
            )
        }
        const driver = factory({
            name,
            config,
            log: (message, values) => this.#options.log('info', message, values),
            now: () => Math.floor(this.#options.clock.now().epochMilliseconds / 1000),
        })
        this.#connections.set(name, driver)
        return driver
    }

    /** The current request's socket (`X-Socket-Id`), or null. */
    socket(): string | null {
        const header = requestSlot.get()?.header('x-socket-id') ?? null
        return header !== null && /^\d+\.\d+$/.test(header) ? header : null
    }

    /** Records broadcasts instead of queueing them, for the rest of the test. */
    fake(): BroadcastFake {
        this.#fake = new BroadcastFake()
        return this.#fake
    }

    async broadcast(
        event: { readonly name: string },
        options: AnyEventBroadcast,
        payload: unknown,
        socket: string | null,
        helper: string,
    ): Promise<void> {
        const channels = channelNames(options.on(payload), `The broadcast.on of the event "${event.name}"`)
        const data = shape(options.with === undefined ? (payload ?? {}) : options.with(payload), event.name, options.with !== undefined)
        await this.#send({ event, name: options.as ?? event.name, channels, data, socket, queue: options.queue ?? null }, helper)
    }

    /** Broadcasts without an event's definition: `broadcast.send(channel('announcements'), 'Released', { version })`. */
    async send(
        on: BroadcastChannel | readonly BroadcastChannel[],
        name: string,
        data: object = {},
        options: SendOptions = {},
        helper = 'broadcast.send()',
    ): Promise<void> {
        if (typeof name !== 'string' || name === '') {
            throw new BroadcastError(
                `${helper} takes the channels, the event's name on them and its data: broadcast.send(channel('orders'), 'OrderShipped', { id }).`,
            )
        }
        const channels = channelNames(on, helper)
        const socket = options.toOthers === true ? this.socket() : null
        await this.#send({ event: null, name, channels, data: shape(data, name, true), socket, queue: options.queue ?? null }, helper)
    }

    async #send(outgoing: Outgoing, helper: string): Promise<void> {
        const connection = this.config.connection
        const driver = this.connection(connection)
        if (driver.maxData !== undefined) {
            const size = Buffer.byteLength(JSON.stringify(outgoing.data))
            if (size > driver.maxData) throw new BroadcastTooLargeError(outgoing.name, connection, size, driver.maxData)
        }
        if (this.#fake !== null) {
            const fake = this.#fake
            const record = () =>
                fake.record({
                    event: (outgoing.event as never) ?? null,
                    name: outgoing.name,
                    channels: outgoing.channels,
                    data: outgoing.data,
                    socket: outgoing.socket,
                    connection,
                })
            const transaction = this.#transaction()
            if (transaction === null) record()
            else await transaction.afterCommit(record)
            return
        }
        if (outgoing.channels.length === 0 || driver instanceof NullBroadcastDriver) return
        const payload: BroadcastJobPayload = {
            connection,
            channels: outgoing.channels,
            event: outgoing.name,
            data: outgoing.data,
            socket: outgoing.socket,
        }
        await this.#options.jobs().prepare(broadcastJob, payload, helper)({
            delay: 0,
            queue: outgoing.queue ?? this.config.queue.name,
            connection: this.config.queue.connection,
            beforeCommit: false,
        })
    }

    /** Publishes a queued broadcast. A refusal that another attempt would get again fails the job for good. */
    async publish(payload: BroadcastJobPayload, job?: JobContext): Promise<void> {
        const driver = this.connection(payload.connection)
        try {
            if (driver.maxData !== undefined) {
                const size = Buffer.byteLength(JSON.stringify(payload.data))
                if (size > driver.maxData) throw new BroadcastTooLargeError(payload.event, payload.connection, size, driver.maxData)
            }
            const send = () =>
                driver.publish({ channels: payload.channels, event: payload.event, data: payload.data, socket: payload.socket })
            if (broadcastPublishChannel.hasSubscribers) {
                const event = { connection: payload.connection, event: payload.event, channels: payload.channels }
                await broadcastPublishChannel.tracePromise(send, event)
            } else await send()
        } catch (error) {
            const permanent = error instanceof BroadcastTooLargeError || (error instanceof BroadcastRejectedError && error.permanent)
            if (permanent && job !== undefined) {
                job.fail(error)
                return
            }
            throw error
        }
    }

    /**
     * Answers `POST /broadcasting/auth`: the signed-in user may subscribe to the private or presence channel when the
     * pattern its name matches says so. 403 for a guest, a name that cannot be a channel's, a channel no pattern matches,
     * and a refusal.
     */
    async authorize(request: HttpRequest<unknown>): Promise<HttpResponse<null>> {
        const { data } = await HttpRequest.parsedBody(request)
        const body = (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>
        const socketId = body.socket_id
        const name = body.channel_name
        if (typeof socketId !== 'string' || !/^\d+\.\d+$/.test(socketId))
            abort(400, 'socket_id is the socket the browser was given, such as 1234.5678.')
        if (typeof name !== 'string' || name === '') abort(400, 'channel_name is the channel to subscribe to, such as private-orders.1.')
        const user = currentUser()
        if (user === null) abort(403)
        const kind = name.startsWith('presence-')
            ? 'presence'
            : name.startsWith('private-') && !name.startsWith('private-encrypted-')
              ? 'private'
              : null
        // Checked before any pattern sees it: a parameter matches anything but a dot, and a name with a colon, quotes or
        // control characters would reach the callback and, signed, make the signature's text ambiguous.
        if (kind === null || !isChannelName(name)) abort(403)
        const base = name.slice(`${kind}-`.length)
        const match = this.channels.match(kind, base)
        if (match === null) {
            if (this.#options.environment === 'local') {
                this.#options.log(
                    'warning',
                    `No ${kind} channel pattern in routes/channels.ts matches "${base}", so the subscription to "${name}" was refused.`,
                    {
                        patterns: [...this.channels.patterns()],
                    },
                )
            }
            abort(403)
        }
        const result = await match.authorize(user as never, match.params)
        const driver = this.connection()
        if (kind === 'private') {
            if (result !== true) abort(403)
            return json(driver.authorize?.(socketId, name) ?? {})
        }
        if (result === false) abort(403)
        if (typeof result !== 'object' || result === null || Array.isArray(result)) {
            throw new BroadcastError(
                `The presence channel "${match.pattern}" in routes/channels.ts returned ${result === null ? 'null' : typeof result}. It returns the member's details, such as { id: user.id, name: user.name }, or false to refuse.`,
            )
        }
        const channelData = JSON.stringify({ user_id: userKey(user), user_info: result })
        return json(driver.authorize?.(socketId, name, channelData) ?? {})
    }

    /** The default connection when it is in a transaction in this unit of work, or null. */
    #transaction(): DatabaseConnection | null {
        if (currentScope() === undefined) return null
        let connection: DatabaseConnection
        try {
            connection = this.#options.database()
        } catch {
            return null
        }
        return connection.inTransaction() ? connection : null
    }
}

/** The channels' full names, each once, in order. */
function channelNames(on: unknown, where: string): string[] {
    const list = Array.isArray(on) ? on : [on]
    const names: string[] = []
    for (const item of list) {
        if (!isChannel(item)) {
            throw new BroadcastError(
                `${where} gave ${describe(item)}. It gives channels made by channel(), privateChannel() or presenceChannel(), one or a list.`,
            )
        }
        if (!names.includes(item.name)) names.push(item.name)
    }
    return names
}

/** The data subscribers receive, as JSON makes it: an object. */
function shape(value: unknown, event: string, fromWith: boolean): Record<string, unknown> {
    let encoded: unknown
    try {
        encoded = JSON.parse(JSON.stringify(value ?? {}))
    } catch (error) {
        throw new BroadcastError(`The data of the broadcast "${event}" cannot be sent as JSON: ${(error as Error).message}`)
    }
    if (typeof encoded !== 'object' || encoded === null || Array.isArray(encoded)) {
        throw new BroadcastError(
            fromWith
                ? `The data of the broadcast "${event}" is ${describe(encoded)}; subscribers receive an object, such as { orderId: 1 }.`
                : `The payload of the event "${event}" is ${describe(encoded)}, and subscribers receive an object: give broadcast a with function, such as with: (payload) => ({ value: payload }).`,
        )
    }
    return encoded as Record<string, unknown>
}

function describe(value: unknown): string {
    if (Array.isArray(value)) return 'a list'
    if (value === null) return 'null'
    if (typeof value === 'string') return `the string "${value.slice(0, 40)}"`
    return typeof value === 'object' ? 'an object' : typeof value
}

/** The signed-in user's key, which presence channels list members by. */
function userKey(user: unknown): unknown {
    const model = (user as { constructor?: unknown }).constructor
    if (isModel(model)) return (user as Record<string, unknown>)[model.primaryKey]
    return (user as { id?: unknown }).id ?? null
}
