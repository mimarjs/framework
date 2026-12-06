// Broadcast drivers: where a broadcast goes. `null` drops it, `log` writes it to the log, and `reverb` and `pusher` are
// one implementation of the Pusher HTTP API, differing only in their settings. A driver that speaks the Pusher
// protocol also signs subscriptions to private and presence channels.
import type { BroadcastConnectionConfig } from '../config/index.ts'
import { MimarError } from '../errors/index.ts'
import type { DurationInput } from '../support/index.ts'
import { PusherClient } from './pusher.ts'
import { type ChannelAuth, signChannel } from './signature.ts'

/** One broadcast, as a driver publishes it. */
export interface BroadcastMessage {
    /** The channels' full names: `private-orders.1`. */
    readonly channels: readonly string[]
    /** The event's name on the channels: `OrderShipped`. */
    readonly event: string
    /** What subscribers receive. */
    readonly data: Readonly<Record<string, unknown>>
    /** The socket left out (`{ toOthers: true }`), or null. */
    readonly socket: string | null
}

/** Where broadcasts go. Register your own with `app.broadcast().extend(name, factory)`. */
export interface BroadcastDriver {
    publish(message: BroadcastMessage): Promise<void>
    /** Signs a subscription to a private or presence channel. A driver without it answers the auth endpoint with `{}`. */
    authorize?(socketId: string, channel: string, channelData?: string): ChannelAuth
    /** The most bytes of JSON data one broadcast may carry, checked when it is dispatched. */
    readonly maxData?: number
}

/** What a driver's factory receives. */
export interface BroadcastDriverContext {
    /** The connection's name: `reverb`. */
    readonly name: string
    readonly config: Readonly<BroadcastConnectionConfig>
    /** Writes a line to the application's log. */
    readonly log: (message: string, values: Record<string, unknown>) => void
    /** Seconds since the epoch. */
    readonly now: () => number
}

export type BroadcastDriverFactory = (context: BroadcastDriverContext) => BroadcastDriver

/** `812 bytes`, `10 KB`, `12.3 KB`. */
export function formatBytes(size: number): string {
    return size < 1024 ? `${size} bytes` : `${(size / 1024).toFixed(1).replace(/\.0$/, '')} KB`
}

/** Thrown when a broadcast's data is larger than its connection takes. */
export class BroadcastTooLargeError extends MimarError {
    constructor(event: string, connection: string, size: number, limit: number) {
        super(
            'E_BROADCAST_TOO_LARGE',
            `The broadcast "${event}" carries ${formatBytes(size)} of data, and the connection "${connection}" takes at most ${formatBytes(limit)}. Broadcast less, such as the ids the page fetches the rest with.`,
        )
    }
}

/** Thrown when a connection's settings cannot work. */
export class BroadcastConfigError extends MimarError {
    constructor(message: string) {
        super('E_BROADCAST_CONFIG', message)
    }
}

/** Drops every broadcast: the default, until a connection is chosen. */
export class NullBroadcastDriver implements BroadcastDriver {
    async publish(): Promise<void> {}
}

/** Writes each broadcast to the log, for development. */
export class LogBroadcastDriver implements BroadcastDriver {
    readonly #log: BroadcastDriverContext['log']

    constructor(log: BroadcastDriverContext['log']) {
        this.#log = log
    }

    async publish(message: BroadcastMessage): Promise<void> {
        this.#log(`Broadcast "${message.event}" on ${message.channels.join(', ')}`, {
            event: message.event,
            channels: [...message.channels],
            data: message.data,
            ...(message.socket === null ? {} : { except: message.socket }),
        })
    }
}

/** The settings of a `reverb` or `pusher` connection. */
export interface PusherSettings {
    readonly appId: string
    readonly key: string
    readonly secret: string
    /** `https://api-mt1.pusher.com`, `http://localhost:8080`. */
    readonly url: string
    /** How long a request may take: `10 seconds`. */
    readonly timeout?: DurationInput
    /** The most bytes of data one broadcast carries. Default 10 KB, Pusher's limit. */
    readonly maxData?: number
}

/** Publishes through the Pusher HTTP API: Pusher Channels, Laravel Reverb, and any server that speaks it. */
export class PusherBroadcastDriver implements BroadcastDriver {
    readonly client: PusherClient
    readonly maxData: number
    readonly #secret: string

    constructor(settings: PusherSettings, now: () => number) {
        this.client = new PusherClient({ ...settings, now })
        this.maxData = settings.maxData ?? 10 * 1024
        this.#secret = settings.secret
    }

    async publish(message: BroadcastMessage): Promise<void> {
        await this.client.trigger(message.channels, message.event, JSON.stringify(message.data), { socketId: message.socket })
    }

    authorize(socketId: string, channel: string, channelData?: string): ChannelAuth {
        return signChannel(this.client.key, this.#secret, socketId, channel, channelData)
    }
}

const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : value == null ? null : String(value))

/** The settings of a `reverb` or `pusher` connection from its configuration, or what is missing. */
export function pusherSettings(name: string, config: Readonly<BroadcastConnectionConfig>): PusherSettings | string {
    const prefix = config.driver === 'reverb' ? 'REVERB' : 'PUSHER'
    const appId = text(config.appId)
    const key = text(config.key)
    const secret = text(config.secret)
    const missing = [
        ...(appId === null ? [`${prefix}_APP_ID`] : []),
        ...(key === null ? [`${prefix}_APP_KEY`] : []),
        ...(secret === null ? [`${prefix}_APP_SECRET`] : []),
    ]
    if (missing.length > 0) {
        return `The broadcast connection "${name}" needs ${missing.join(', ')}, the app's credentials on the ${config.driver === 'reverb' ? 'Reverb' : 'Pusher'} server.`
    }
    let url: string
    const host = text(config.host)
    const scheme = text(config.scheme) ?? 'https'
    const port = config.port == null ? null : Number(config.port)
    if (config.driver === 'pusher' && host === null) {
        url = `https://api-${text(config.cluster) ?? 'mt1'}.pusher.com`
    } else {
        if (host === null) return `The broadcast connection "${name}" needs ${prefix}_HOST, where the server is.`
        if (scheme !== 'http' && scheme !== 'https') return `${prefix}_SCHEME is "${scheme}"; use http or https.`
        if (port !== null && (!Number.isInteger(port) || port < 1 || port > 65535))
            return `${prefix}_PORT is "${config.port}", which is not a port.`
        url = `${scheme}://${host}${port === null ? '' : `:${port}`}`
    }
    try {
        new URL(url)
    } catch {
        return `The broadcast connection "${name}" points at "${url}", which is not a URL. Check ${prefix}_HOST.`
    }
    const maxData = config.maxData == null ? undefined : Number(config.maxData)
    return {
        appId: appId!,
        key: key!,
        secret: secret!,
        url,
        ...(typeof config.timeout === 'string' || typeof config.timeout === 'number' ? { timeout: config.timeout as DurationInput } : {}),
        ...(maxData === undefined ? {} : { maxData }),
    }
}

/** The built-in drivers, by name. */
export const builtInBroadcastDrivers: Readonly<Record<string, BroadcastDriverFactory>> = Object.freeze({
    null: () => new NullBroadcastDriver(),
    log: (context) => new LogBroadcastDriver(context.log),
    reverb: (context) => pusherDriver(context),
    pusher: (context) => pusherDriver(context),
})

function pusherDriver(context: BroadcastDriverContext): PusherBroadcastDriver {
    const settings = pusherSettings(context.name, context.config)
    if (typeof settings === 'string') throw new BroadcastConfigError(settings)
    return new PusherBroadcastDriver(settings, context.now)
}
