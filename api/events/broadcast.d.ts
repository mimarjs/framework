import { MimarError } from '../errors/index.ts';
declare const channelBrand: unique symbol;
/** Who may subscribe: anyone (`public`), the users `routes/channels.ts` lets in (`private`), and who is there (`presence`). */
export type ChannelKind = 'public' | 'private' | 'presence';
/** A channel an event goes out on: `privateChannel(`orders.${orderId}`)`. */
export interface BroadcastChannel {
    readonly [channelBrand]: true;
    readonly kind: ChannelKind;
    /** The name subscribers and the WebSocket server use, with its prefix: `orders`, `private-orders.1`, `presence-rooms.7`. */
    readonly name: string;
    toString(): string;
}
/**
 * Thrown when a channel's name cannot work. `reason` says why: `characters` and `length` are about the name's own text,
 * which often holds a value from the request; `name`, `prefix` and `encrypted` are about how the code names the channel.
 */
export declare class InvalidChannelError extends MimarError {
    readonly reason: 'name' | 'prefix' | 'characters' | 'length' | 'encrypted';
    constructor(message: string, reason?: InvalidChannelError['reason']);
}
/** The longest channel name, prefix included, that Pusher accepts. */
export declare const maxChannelName = 164;
/**
 * Whether `name`, prefix included, can name a channel: letters, digits and `_ - = @ , . ;`, at most 164 characters. The
 * auth endpoint and the WebSocket server refuse any other name, so none carries a colon into the signed text of a
 * subscription, or into the WebSocket server's Redis keys.
 */
export declare function isChannelName(name: string): boolean;
/** A public channel, which anyone may subscribe to: `channel('announcements')`. */
export declare function channel(name: string): BroadcastChannel;
/** A private channel, which a user subscribes to when `routes/channels.ts` lets them: `privateChannel('orders.1')`. */
export declare function privateChannel(name: string): BroadcastChannel;
/** A presence channel: private, and its subscribers see who else is there. `presenceChannel('rooms.7')`. */
export declare function presenceChannel(name: string): BroadcastChannel;
export declare function isChannel(value: unknown): value is BroadcastChannel;
/** The channel a full name means: `private-orders.1` is `privateChannel('orders.1')`. Throws for a name that cannot be one. */
export declare function channelNamed(name: string): BroadcastChannel;
/**
 * Where and how an event is broadcast: `defineEvent<{ orderId: number }>('orders.shipped', { broadcast: { on: (payload) =>
 * privateChannel(`orders.${payload.orderId}`) } })`. Without `with`, subscribers receive the whole payload, so a payload
 * that is not an object needs one.
 */
export type EventBroadcast<P> = EventBroadcastBase<P> & BroadcastWith<P>;
export interface EventBroadcastBase<P> {
    /** The channel or channels the event goes out on. */
    on(payload: P): BroadcastChannel | readonly BroadcastChannel[];
    /**
     * The event's name on the channel. Default: the event's name. Echo listens for it with a leading dot, which keeps
     * Echo from prefixing it: `useEcho(channel, '.OrderShipped', …)`.
     */
    readonly as?: string;
    /** The queue the broadcast goes on. Default: BROADCAST_QUEUE, else the queue connection's own. */
    readonly queue?: string;
}
type BroadcastWith<P> = [P] extends [object | void | null | undefined] ? [P] extends [readonly unknown[]] ? {
    with(payload: P): object;
} : {
    with?(payload: P): object;
} : {
    with(payload: P): object;
};
/** What an event's definition may say besides its name. */
export interface EventOptions<P> {
    /** Broadcast the event to browsers each time it is dispatched (see `mimarjs/broadcast`). */
    readonly broadcast?: EventBroadcast<P>;
}
/** What `dispatch` may say besides the payload. */
export interface DispatchOptions {
    /**
     * Leave out the browser tab that made the request (its `X-Socket-Id` header, which Echo sends), as the change it
     * broadcasts is already on its screen. For an event that broadcasts.
     */
    readonly toOthers?: boolean;
}
/** The broadcast options of any event, as the broadcaster reads them. */
export interface AnyEventBroadcast {
    on(payload: unknown): BroadcastChannel | readonly BroadcastChannel[];
    with?(payload: unknown): object;
    readonly as?: string;
    readonly queue?: string;
}
/** What broadcasts events: the application's broadcast manager, registered under this key. */
export declare abstract class EventBroadcaster {
    /** The socket of the current request (its `X-Socket-Id` header), for `{ toOthers: true }`; null outside a request. */
    abstract socket(): string | null;
    /** Broadcasts a dispatched event: queues it (after the transaction commits), or records it when faked. */
    abstract broadcast(event: {
        readonly name: string;
    }, options: AnyEventBroadcast, payload: unknown, socket: string | null, helper: string): Promise<void>;
}
export {};
