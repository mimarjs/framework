// What an event broadcasts: the channels it goes out on (made by channel(), privateChannel() and presenceChannel()),
// the data and the name subscribers receive, and the key the application's broadcaster is registered under. The
// broadcast module sends; the events module only knows where to hand a dispatched event, as Laravel's dispatcher knows
// the broadcasting contracts.
import { MimarError } from '../errors/index.ts'

const channelBrand = Symbol.for('mimar.broadcast.channel')

/** Who may subscribe: anyone (`public`), the users `routes/channels.ts` lets in (`private`), and who is there (`presence`). */
export type ChannelKind = 'public' | 'private' | 'presence'

/** A channel an event goes out on: `privateChannel(`orders.${orderId}`)`. */
export interface BroadcastChannel {
    readonly [channelBrand]: true
    readonly kind: ChannelKind
    /** The name subscribers and the WebSocket server use, with its prefix: `orders`, `private-orders.1`, `presence-rooms.7`. */
    readonly name: string
    toString(): string
}

/**
 * Thrown when a channel's name cannot work. `reason` says why: `characters` and `length` are about the name's own text,
 * which often holds a value from the request; `name`, `prefix` and `encrypted` are about how the code names the channel.
 */
export class InvalidChannelError extends MimarError {
    readonly reason: 'name' | 'prefix' | 'characters' | 'length' | 'encrypted'

    constructor(message: string, reason: InvalidChannelError['reason'] = 'name') {
        super('E_INVALID_CHANNEL', message)
        this.reason = reason
    }
}

const prefixes: Readonly<Record<ChannelKind, string>> = { public: '', private: 'private-', presence: 'presence-' }
const helpers: Readonly<Record<ChannelKind, string>> = { public: 'channel', private: 'privateChannel', presence: 'presenceChannel' }

/** The longest channel name, prefix included, that Pusher accepts. */
export const maxChannelName = 164

/** The characters a channel's name has, prefix included. */
const channelCharacters = /^[A-Za-z0-9_\-=@,.;]+$/

/**
 * Whether `name`, prefix included, can name a channel: letters, digits and `_ - = @ , . ;`, at most 164 characters. The
 * auth endpoint and the WebSocket server refuse any other name, so none carries a colon into the signed text of a
 * subscription, or into the WebSocket server's Redis keys.
 */
export function isChannelName(name: string): boolean {
    return name.length <= maxChannelName && channelCharacters.test(name)
}

function makeChannel(kind: ChannelKind, name: unknown): BroadcastChannel {
    const helper = helpers[kind]
    if (typeof name !== 'string' || name === '') {
        throw new InvalidChannelError(
            `${helper}() takes the channel's name, such as ${helper}('orders.1'). It was given ${describe(name)}.`,
        )
    }
    for (const [other, prefix] of Object.entries(prefixes) as [ChannelKind, string][]) {
        if (prefix !== '' && name.startsWith(prefix)) {
            const rest = name.slice(prefix.length)
            throw new InvalidChannelError(
                `${helper}('${name}'): the prefix comes from the helper. Write ${helpers[other]}('${rest}') for the channel "${name}".`,
                'prefix',
            )
        }
    }
    if (!channelCharacters.test(name)) {
        throw new InvalidChannelError(
            `${helper}('${name}'): a channel's name has letters, digits and the characters _ - = @ , . ; only, so subscribers can name it.`,
            'characters',
        )
    }
    const full = `${prefixes[kind]}${name}`
    if (full.length > maxChannelName) {
        throw new InvalidChannelError(
            `${helper}(): the channel "${full.slice(0, 40)}…" is ${full.length} characters long, and a channel's name is at most ${maxChannelName}, prefix included.`,
            'length',
        )
    }
    return Object.freeze({
        [channelBrand]: true as const,
        kind,
        name: full,
        toString: () => full,
    })
}

function describe(value: unknown): string {
    if (typeof value === 'string') return 'an empty string'
    return value === null ? 'null' : typeof value
}

/** A public channel, which anyone may subscribe to: `channel('announcements')`. */
export function channel(name: string): BroadcastChannel {
    return makeChannel('public', name)
}

/** A private channel, which a user subscribes to when `routes/channels.ts` lets them: `privateChannel('orders.1')`. */
export function privateChannel(name: string): BroadcastChannel {
    return makeChannel('private', name)
}

/** A presence channel: private, and its subscribers see who else is there. `presenceChannel('rooms.7')`. */
export function presenceChannel(name: string): BroadcastChannel {
    return makeChannel('presence', name)
}

export function isChannel(value: unknown): value is BroadcastChannel {
    return typeof value === 'object' && value !== null && (value as Record<symbol, unknown>)[channelBrand] === true
}

/** The channel a full name means: `private-orders.1` is `privateChannel('orders.1')`. Throws for a name that cannot be one. */
export function channelNamed(name: string): BroadcastChannel {
    if (name.startsWith('private-encrypted-')) {
        throw new InvalidChannelError(
            `The channel "${name}" is an encrypted channel, which this version does not broadcast on.`,
            'encrypted',
        )
    }
    if (name.startsWith('private-')) return makeChannel('private', name.slice('private-'.length))
    if (name.startsWith('presence-')) return makeChannel('presence', name.slice('presence-'.length))
    return makeChannel('public', name)
}

/**
 * Where and how an event is broadcast: `defineEvent<{ orderId: number }>('orders.shipped', { broadcast: { on: (payload) =>
 * privateChannel(`orders.${payload.orderId}`) } })`. Without `with`, subscribers receive the whole payload, so a payload
 * that is not an object needs one.
 */
export type EventBroadcast<P> = EventBroadcastBase<P> & BroadcastWith<P>

export interface EventBroadcastBase<P> {
    /** The channel or channels the event goes out on. */
    on(payload: P): BroadcastChannel | readonly BroadcastChannel[]
    /**
     * The event's name on the channel. Default: the event's name. Echo listens for it with a leading dot, which keeps
     * Echo from prefixing it: `useEcho(channel, '.OrderShipped', …)`.
     */
    readonly as?: string
    /** The queue the broadcast goes on. Default: BROADCAST_QUEUE, else the queue connection's own. */
    readonly queue?: string
}

type BroadcastWith<P> = [P] extends [object | void | null | undefined]
    ? [P] extends [readonly unknown[]]
        ? { with(payload: P): object }
        : { with?(payload: P): object }
    : { with(payload: P): object }

/** What an event's definition may say besides its name. */
export interface EventOptions<P> {
    /** Broadcast the event to browsers each time it is dispatched (see `mimarjs/broadcast`). */
    readonly broadcast?: EventBroadcast<P>
}

/** What `dispatch` may say besides the payload. */
export interface DispatchOptions {
    /**
     * Leave out the browser tab that made the request (its `X-Socket-Id` header, which Echo sends), as the change it
     * broadcasts is already on its screen. For an event that broadcasts.
     */
    readonly toOthers?: boolean
}

/** The broadcast options of any event, as the broadcaster reads them. */
export interface AnyEventBroadcast {
    on(payload: unknown): BroadcastChannel | readonly BroadcastChannel[]
    with?(payload: unknown): object
    readonly as?: string
    readonly queue?: string
}

/** What broadcasts events: the application's broadcast manager, registered under this key. */
export abstract class EventBroadcaster {
    /** The socket of the current request (its `X-Socket-Id` header), for `{ toOthers: true }`; null outside a request. */
    abstract socket(): string | null
    /** Broadcasts a dispatched event: queues it (after the transaction commits), or records it when faked. */
    abstract broadcast(
        event: { readonly name: string },
        options: AnyEventBroadcast,
        payload: unknown,
        socket: string | null,
        helper: string,
    ): Promise<void>
}
