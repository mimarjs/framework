import { type AnyEvent, type BroadcastChannel, type EventDefinition } from '../events/index.ts';
import type { PayloadArgs } from '../queue/index.ts';
import type { DurationInput } from '../support/index.ts';
/** A prop evaluated only when the response includes it. */
export type Lazy<T> = () => T | Promise<T>;
/** How a merge prop joins what the client already has. */
export interface MergeSettings {
    readonly mode: 'append' | 'prepend' | 'deep';
    /** Nested paths to append or prepend at instead of the prop itself: `data` for a paginator. */
    readonly at: readonly string[];
    /** Paths, from the prop, of the keys that identify an item, so a merged item replaces its older copy: `data.id`. */
    readonly matchOn: readonly string[];
}
/** Remembered by the client after it first arrives, and not sent again while it has it. */
export interface OnceSettings {
    /** The key the client remembers it under; the prop's path by default. */
    readonly key: string | null;
    /** How long the client keeps it; for the rest of the visit when null. */
    readonly ttl: DurationInput | null;
    /** Sent even when the client has it. */
    readonly fresh: boolean;
}
export interface MergeOptions {
    /**
     * Nested paths to merge at instead of the prop itself: `'data'` for a paginator. A map gives each path the key that
     * identifies its items: `{ data: 'id', tags: 'slug' }`.
     */
    at?: string | readonly string[] | Readonly<Record<string, string>>;
    /**
     * The key that identifies an item, so a merged item replaces its older copy instead of being added twice: `'id'`.
     * It is the key of the items at each `at` path, or of the prop's own items without one; for a deep merge, a path in
     * the prop: `'data.id'`.
     */
    matchOn?: string | readonly string[];
}
export interface OnceOptions {
    /** The key the client remembers it under, to share it between pages; the prop's path by default. */
    key?: string;
    /** How long the client keeps it: `'1 hour'`. For the rest of the visit by default. */
    ttl?: DurationInput;
    /** Send it even when the client has it. */
    fresh?: boolean;
}
/** What the client needs to load the next and previous pages of an infinite-scroll list. */
export interface ScrollMetadata {
    /** The query parameter that carries the page: `page`, or `cursor` for a cursor paginator. */
    readonly pageName: string;
    readonly previousPage: number | string | null;
    readonly nextPage: number | string | null;
    readonly currentPage: number | string | null;
}
export interface ScrollOptions<T> {
    /** The key of the items inside the value. Default `data`, where paginators keep them. */
    wrapper?: string;
    /** Keys, from the items, that identify an item, so a reloaded item replaces its older copy: `'id'`. */
    matchOn?: string | readonly string[];
    /** The page metadata, for a value that is not one of Mimar's paginators. */
    metadata?: (value: T) => ScrollMetadata;
}
declare const brand: unique symbol;
/**
 * The base of every prop kind. `T` is the value the page receives; `Absent` is true for the kinds a page's first render
 * can be without (optional and deferred props), which `PageProps` in mimarjs/client makes optional.
 */
export declare abstract class InertiaProp<T, Absent extends boolean = false> {
    /** Type only: what the page receives, and whether it can be absent. */
    readonly [brand]: {
        readonly value: T;
        readonly absent: Absent;
    };
}
/** Sent with every response, even a partial reload that leaves it out. */
export declare class AlwaysProp<T> extends InertiaProp<T> {
    readonly value: T | Lazy<T>;
    constructor(value: T | Lazy<T>);
}
/** Sent only when a partial reload asks for it by name. */
export declare class OptionalProp<T> extends InertiaProp<T, true> {
    readonly load: Lazy<T>;
    readonly onceSettings: OnceSettings | null;
    constructor(load: Lazy<T>, onceSettings?: OnceSettings | null);
    /** Remembered by the client once it has it. */
    once(options?: OnceOptions): OptionalProp<T>;
}
/** Left out of the first response and fetched by the client right after, with the other props of its group. */
export declare class DeferProp<T> extends InertiaProp<T, true> {
    #private;
    readonly load: Lazy<T>;
    readonly group: string;
    /** When loading it fails, the page goes on without it and the error is reported. */
    readonly rescue: boolean;
    readonly mergeSettings: MergeSettings | null;
    readonly onceSettings: OnceSettings | null;
    constructor(load: Lazy<T>, options: {
        group: string;
        rescue: boolean;
    }, mergeSettings?: MergeSettings | null, onceSettings?: OnceSettings | null);
    /** Appended to what the client has when it arrives. */
    merge(options?: MergeOptions): DeferProp<T>;
    /** Put before what the client has when it arrives. */
    prepend(options?: MergeOptions): DeferProp<T>;
    /** Merged deeply into what the client has when it arrives. */
    deepMerge(options?: Pick<MergeOptions, 'matchOn'>): DeferProp<T>;
    /** Remembered by the client once it has it. */
    once(options?: OnceOptions): DeferProp<T>;
}
/** Merged into what the client already has instead of replacing it. */
export declare class MergeProp<T> extends InertiaProp<T> {
    readonly value: T | Lazy<T>;
    readonly mergeSettings: MergeSettings;
    readonly onceSettings: OnceSettings | null;
    constructor(value: T | Lazy<T>, settings: MergeSettings, onceSettings?: OnceSettings | null);
    /** Remembered by the client once it has it. */
    once(options?: OnceOptions): MergeProp<T>;
}
/** Sent once and remembered by the client. */
export declare class OnceProp<T> extends InertiaProp<T> {
    readonly load: Lazy<T>;
    readonly onceSettings: OnceSettings;
    constructor(load: Lazy<T>, settings: OnceSettings);
}
/**
 * A page of a list for `<InfiniteScroll>`: its items are appended (or prepended) as the visitor scrolls. `Deferred` is
 * true once `.defer()` leaves it out of the first render.
 */
export declare class ScrollProp<T, Deferred extends boolean = false> extends InertiaProp<T, Deferred> {
    readonly value: T | Lazy<T>;
    readonly wrapper: string;
    readonly matchOn: readonly string[];
    readonly metadata: ((value: T) => ScrollMetadata) | null;
    /** The deferred group, when the first page is loaded after the page itself. */
    readonly deferGroup: string | null;
    constructor(value: T | Lazy<T>, options: ScrollOptions<T>, deferGroup?: string | null);
    /** Loads the first page after the page itself, with the deferred props of `group`. */
    defer(group?: string): ScrollProp<T, true>;
}
/** A channel a live prop listens on: its name without the prefix, and its kind, as the Inertia client takes them. */
export interface LiveChannel {
    readonly name: string;
    readonly type: 'public' | 'private' | 'presence';
}
/** A channel, and the events on it that refresh a live prop. */
export interface LiveListener {
    readonly channel: LiveChannel;
    readonly events: readonly string[];
}
/**
 * A prop the client refreshes, with a partial reload, whenever one of its events is broadcast:
 * `inertia.live(() => order.status).on(OrderShipped, { orderId: order.id })`.
 */
export declare class LiveProp<T> extends InertiaProp<T> {
    readonly value: T | Lazy<T>;
    readonly listeners: readonly LiveListener[];
    /** The least time between two refreshes, in milliseconds; null leaves it to the client. */
    readonly throttleMilliseconds: number | null;
    constructor(value: T | Lazy<T>, listeners?: readonly LiveListener[], throttleMilliseconds?: number | null);
    /**
     * Refreshes the prop when the event is broadcast: on the channels its `broadcast.on` gives for this payload, under
     * the name it is broadcast as (`.on(OrderShipped, { orderId })`). With channels instead of a payload, on those
     * channels; an event may also be named as it is broadcast, with its channels: `.on('orders.shipped', channel('orders'))`.
     */
    on<P>(event: EventDefinition<P>, ...payload: PayloadArgs<P>): LiveProp<T>;
    on(event: AnyEvent | string, channels: BroadcastChannel | readonly BroadcastChannel[]): LiveProp<T>;
    /** Refreshes it at most once per `duration` (`'2 seconds'`), however many of its events arrive. */
    throttle(duration: DurationInput): LiveProp<T>;
}
export declare function mergeSettings(mode: MergeSettings['mode'], options: MergeOptions): MergeSettings;
export declare function onceSettings(options: OnceOptions): OnceSettings;
export {};
