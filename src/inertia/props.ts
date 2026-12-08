// The prop kinds a page can hold besides plain values and functions. Each is an immutable value: a method such as
// `.merge()` or `.once()` returns a new one. The resolver in resolve.ts reads them.
import { config } from '../config/index.ts'
import { HttpError, MimarError } from '../errors/index.ts'
import {
    type AnyEvent,
    type BroadcastChannel,
    broadcastOf,
    type EventDefinition,
    InvalidChannelError,
    isChannel,
    isEvent,
} from '../events/index.ts'
import type { PayloadArgs } from '../queue/index.ts'
import { currentScope } from '../scope/index.ts'
import type { DurationInput } from '../support/index.ts'
import { milliseconds } from '../time/index.ts'

/** A prop evaluated only when the response includes it. */
export type Lazy<T> = () => T | Promise<T>

/** How a merge prop joins what the client already has. */
export interface MergeSettings {
    readonly mode: 'append' | 'prepend' | 'deep'
    /** Nested paths to append or prepend at instead of the prop itself: `data` for a paginator. */
    readonly at: readonly string[]
    /** Paths, from the prop, of the keys that identify an item, so a merged item replaces its older copy: `data.id`. */
    readonly matchOn: readonly string[]
}

/** Remembered by the client after it first arrives, and not sent again while it has it. */
export interface OnceSettings {
    /** The key the client remembers it under; the prop's path by default. */
    readonly key: string | null
    /** How long the client keeps it; for the rest of the visit when null. */
    readonly ttl: DurationInput | null
    /** Sent even when the client has it. */
    readonly fresh: boolean
}

export interface MergeOptions {
    /**
     * Nested paths to merge at instead of the prop itself: `'data'` for a paginator. A map gives each path the key that
     * identifies its items: `{ data: 'id', tags: 'slug' }`.
     */
    at?: string | readonly string[] | Readonly<Record<string, string>>
    /**
     * The key that identifies an item, so a merged item replaces its older copy instead of being added twice: `'id'`.
     * It is the key of the items at each `at` path, or of the prop's own items without one; for a deep merge, a path in
     * the prop: `'data.id'`.
     */
    matchOn?: string | readonly string[]
}

export interface OnceOptions {
    /** The key the client remembers it under, to share it between pages; the prop's path by default. */
    key?: string
    /** How long the client keeps it: `'1 hour'`. For the rest of the visit by default. */
    ttl?: DurationInput
    /** Send it even when the client has it. */
    fresh?: boolean
}

/** What the client needs to load the next and previous pages of an infinite-scroll list. */
export interface ScrollMetadata {
    /** The query parameter that carries the page: `page`, or `cursor` for a cursor paginator. */
    readonly pageName: string
    readonly previousPage: number | string | null
    readonly nextPage: number | string | null
    readonly currentPage: number | string | null
}

export interface ScrollOptions<T> {
    /** The key of the items inside the value. Default `data`, where paginators keep them. */
    wrapper?: string
    /** Keys, from the items, that identify an item, so a reloaded item replaces its older copy: `'id'`. */
    matchOn?: string | readonly string[]
    /** The page metadata, for a value that is not one of Mimar's paginators. */
    metadata?: (value: T) => ScrollMetadata
}

const brand = Symbol('mimar.inertia.prop')

/**
 * The base of every prop kind. `T` is the value the page receives; `Absent` is true for the kinds a page's first render
 * can be without (optional and deferred props), which `PageProps` in mimarjs/client makes optional.
 */
export abstract class InertiaProp<T, Absent extends boolean = false> {
    /** Type only: what the page receives, and whether it can be absent. */
    declare readonly [brand]: { readonly value: T; readonly absent: Absent }
}

/** Sent with every response, even a partial reload that leaves it out. */
export class AlwaysProp<T> extends InertiaProp<T> {
    readonly value: T | Lazy<T>

    constructor(value: T | Lazy<T>) {
        super()
        this.value = value
    }
}

/** Sent only when a partial reload asks for it by name. */
export class OptionalProp<T> extends InertiaProp<T, true> {
    readonly load: Lazy<T>
    readonly onceSettings: OnceSettings | null

    constructor(load: Lazy<T>, onceSettings: OnceSettings | null = null) {
        super()
        this.load = load
        this.onceSettings = onceSettings
    }

    /** Remembered by the client once it has it. */
    once(options: OnceOptions = {}): OptionalProp<T> {
        return new OptionalProp(this.load, onceSettings(options))
    }
}

/** Left out of the first response and fetched by the client right after, with the other props of its group. */
export class DeferProp<T> extends InertiaProp<T, true> {
    readonly load: Lazy<T>
    readonly group: string
    /** When loading it fails, the page goes on without it and the error is reported. */
    readonly rescue: boolean
    readonly mergeSettings: MergeSettings | null
    readonly onceSettings: OnceSettings | null

    constructor(
        load: Lazy<T>,
        options: { group: string; rescue: boolean },
        mergeSettings: MergeSettings | null = null,
        onceSettings: OnceSettings | null = null,
    ) {
        super()
        this.load = load
        this.group = options.group
        this.rescue = options.rescue
        this.mergeSettings = mergeSettings
        this.onceSettings = onceSettings
    }

    #with(mergeSettings: MergeSettings | null, once: OnceSettings | null): DeferProp<T> {
        return new DeferProp(this.load, { group: this.group, rescue: this.rescue }, mergeSettings, once)
    }

    /** Appended to what the client has when it arrives. */
    merge(options: MergeOptions = {}): DeferProp<T> {
        return this.#with(mergeSettings('append', options), this.onceSettings)
    }

    /** Put before what the client has when it arrives. */
    prepend(options: MergeOptions = {}): DeferProp<T> {
        return this.#with(mergeSettings('prepend', options), this.onceSettings)
    }

    /** Merged deeply into what the client has when it arrives. */
    deepMerge(options: Pick<MergeOptions, 'matchOn'> = {}): DeferProp<T> {
        return this.#with(mergeSettings('deep', options), this.onceSettings)
    }

    /** Remembered by the client once it has it. */
    once(options: OnceOptions = {}): DeferProp<T> {
        return this.#with(this.mergeSettings, onceSettings(options))
    }
}

/** Merged into what the client already has instead of replacing it. */
export class MergeProp<T> extends InertiaProp<T> {
    readonly value: T | Lazy<T>
    readonly mergeSettings: MergeSettings
    readonly onceSettings: OnceSettings | null

    constructor(value: T | Lazy<T>, settings: MergeSettings, onceSettings: OnceSettings | null = null) {
        super()
        this.value = value
        this.mergeSettings = settings
        this.onceSettings = onceSettings
    }

    /** Remembered by the client once it has it. */
    once(options: OnceOptions = {}): MergeProp<T> {
        return new MergeProp(this.value, this.mergeSettings, onceSettings(options))
    }
}

/** Sent once and remembered by the client. */
export class OnceProp<T> extends InertiaProp<T> {
    readonly load: Lazy<T>
    readonly onceSettings: OnceSettings

    constructor(load: Lazy<T>, settings: OnceSettings) {
        super()
        this.load = load
        this.onceSettings = settings
    }
}

/**
 * A page of a list for `<InfiniteScroll>`: its items are appended (or prepended) as the visitor scrolls. `Deferred` is
 * true once `.defer()` leaves it out of the first render.
 */
export class ScrollProp<T, Deferred extends boolean = false> extends InertiaProp<T, Deferred> {
    readonly value: T | Lazy<T>
    readonly wrapper: string
    readonly matchOn: readonly string[]
    readonly metadata: ((value: T) => ScrollMetadata) | null
    /** The deferred group, when the first page is loaded after the page itself. */
    readonly deferGroup: string | null

    constructor(value: T | Lazy<T>, options: ScrollOptions<T>, deferGroup: string | null = null) {
        super()
        this.value = value
        this.wrapper = options.wrapper ?? 'data'
        this.matchOn = list(options.matchOn)
        this.metadata = options.metadata ?? null
        this.deferGroup = deferGroup
    }

    /** Loads the first page after the page itself, with the deferred props of `group`. */
    defer(group = 'default'): ScrollProp<T, true> {
        return new ScrollProp<T, true>(
            this.value,
            { wrapper: this.wrapper, matchOn: this.matchOn, ...(this.metadata === null ? {} : { metadata: this.metadata }) },
            group,
        )
    }
}

/** A channel a live prop listens on: its name without the prefix, and its kind, as the Inertia client takes them. */
export interface LiveChannel {
    readonly name: string
    readonly type: 'public' | 'private' | 'presence'
}

/** A channel, and the events on it that refresh a live prop. */
export interface LiveListener {
    readonly channel: LiveChannel
    readonly events: readonly string[]
}

/**
 * The channels an event's `broadcast.on` gives. During a request, a name its own text cannot make (a value from the
 * request with a space or a colon in it, or too long) answers 404, as a route parameter that matches nothing does;
 * every other mistake in naming a channel is the code's, and fails as it is. The 404 is not reported, so with APP_DEBUG
 * its message says why, for a name the code itself spoils; otherwise it is a plain 404, as its message is shown.
 */
function channelsFor(event: string, on: () => unknown): unknown {
    try {
        return on()
    } catch (error) {
        if (
            error instanceof InvalidChannelError &&
            (error.reason === 'characters' || error.reason === 'length') &&
            currentScope()?.kind === 'request'
        ) {
            const why = config().app.debug
                ? `The live prop's event "${event}" has no channel for this request, so it answers 404 (said because APP_DEBUG is true): ${error.message}`
                : undefined
            const missing = new HttpError(404, why)
            missing.cause = error
            throw missing
        }
        throw error
    }
}

function invalidLive(message: string): never {
    throw new MimarError('E_INVALID_LIVE_PROP', message)
}

const prefixes = { public: '', private: 'private-', presence: 'presence-' } as const

/** The channels in `value` when it is a channel or a list of them; null otherwise. */
function channelsIn(value: unknown): readonly BroadcastChannel[] | null {
    if (isChannel(value)) return [value]
    if (Array.isArray(value) && value.length > 0 && value.every((item) => isChannel(item))) return value as BroadcastChannel[]
    return null
}

/**
 * A prop the client refreshes, with a partial reload, whenever one of its events is broadcast:
 * `inertia.live(() => order.status).on(OrderShipped, { orderId: order.id })`.
 */
export class LiveProp<T> extends InertiaProp<T> {
    readonly value: T | Lazy<T>
    readonly listeners: readonly LiveListener[]
    /** The least time between two refreshes, in milliseconds; null leaves it to the client. */
    readonly throttleMilliseconds: number | null

    constructor(value: T | Lazy<T>, listeners: readonly LiveListener[] = [], throttleMilliseconds: number | null = null) {
        super()
        this.value = value
        this.listeners = listeners
        this.throttleMilliseconds = throttleMilliseconds
    }

    /**
     * Refreshes the prop when the event is broadcast: on the channels its `broadcast.on` gives for this payload, under
     * the name it is broadcast as (`.on(OrderShipped, { orderId })`). With channels instead of a payload, on those
     * channels; an event may also be named as it is broadcast, with its channels: `.on('orders.shipped', channel('orders'))`.
     */
    on<P>(event: EventDefinition<P>, ...payload: PayloadArgs<P>): LiveProp<T>
    on(event: AnyEvent | string, channels: BroadcastChannel | readonly BroadcastChannel[]): LiveProp<T>
    on(event: AnyEvent | string, ...rest: unknown[]): LiveProp<T> {
        const given = rest[0]
        const explicit = channelsIn(given)
        let name: string
        let channels: readonly BroadcastChannel[]
        if (typeof event === 'string' && event !== '') {
            if (explicit === null) {
                invalidLive(
                    `inertia.live().on('${event}') names the event as it is broadcast, so the channels come with it: .on('${event}', privateChannel('orders.1')).`,
                )
            }
            name = event
            channels = explicit
        } else if (isEvent(event)) {
            const broadcast = broadcastOf(event)
            name = broadcast?.as ?? event.name
            if (explicit !== null) channels = explicit
            else if (broadcast === null) {
                invalidLive(
                    `inertia.live().on(): the event "${event.name}" is not broadcast, so a live prop cannot hear it. Give it broadcast options, or name the channels: .on(event, privateChannel('orders.1')).`,
                )
            } else {
                channels = channelsIn(channelsFor(event.name, () => broadcast.on(given))) ?? []
                if (channels.length === 0) {
                    invalidLive(
                        `inertia.live().on(): the event "${event.name}" is broadcast on no channel for this payload, so a live prop cannot hear it. Name the channels: .on(event, privateChannel('orders.1')).`,
                    )
                }
            }
        } else {
            invalidLive(
                "inertia.live().on() takes an event and its payload, .on(OrderShipped, { orderId }), or the name an event is broadcast as with its channels: .on('orders.shipped', privateChannel('orders.1')).",
            )
        }
        const listeners = [...this.listeners]
        for (const channel of channels) {
            const type = channel.kind
            const live: LiveChannel = { name: channel.name.slice(prefixes[type].length), type }
            const at = listeners.findIndex((listener) => listener.channel.type === type && listener.channel.name === live.name)
            if (at === -1) listeners.push(Object.freeze({ channel: Object.freeze(live), events: Object.freeze([name]) }))
            else if (!listeners[at]!.events.includes(name)) {
                listeners[at] = Object.freeze({ channel: listeners[at]!.channel, events: Object.freeze([...listeners[at]!.events, name]) })
            }
        }
        return new LiveProp(this.value, Object.freeze(listeners), this.throttleMilliseconds)
    }

    /** Refreshes it at most once per `duration` (`'2 seconds'`), however many of its events arrive. */
    throttle(duration: DurationInput): LiveProp<T> {
        return new LiveProp(this.value, this.listeners, milliseconds(duration))
    }
}

function list(value: string | readonly string[] | undefined): readonly string[] {
    return Object.freeze(value === undefined ? [] : typeof value === 'string' ? [value] : [...value])
}

export function mergeSettings(mode: MergeSettings['mode'], options: MergeOptions): MergeSettings {
    const keys = list(options.matchOn)
    const given = mode === 'deep' ? undefined : options.at
    if (given === undefined) return Object.freeze({ mode, at: Object.freeze([]), matchOn: keys })
    const paths: [string, readonly string[]][] =
        typeof given === 'string' || Array.isArray(given)
            ? list(given as string | readonly string[]).map((path) => [path, keys])
            : Object.entries(given as Readonly<Record<string, string>>).map(([path, key]) => [path, [key, ...keys]])
    return Object.freeze({
        mode,
        at: Object.freeze(paths.map(([path]) => path)),
        matchOn: Object.freeze(paths.flatMap(([path, matches]) => [...new Set(matches)].map((key) => `${path}.${key}`))),
    })
}

export function onceSettings(options: OnceOptions): OnceSettings {
    return Object.freeze({ key: options.key ?? null, ttl: options.ttl ?? null, fresh: options.fresh ?? false })
}
