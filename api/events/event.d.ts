import { MimarError } from '../errors/index.ts';
import type { PayloadArgs } from '../queue/index.ts';
import { NotPlainDataError } from '../support/index.ts';
import type { AnyEventBroadcast, DispatchOptions, EventBroadcast, EventOptions } from './broadcast.ts';
declare const eventBrand: unique symbol;
/** An event: `defineEvent<{ orderId: number }>('orders.placed')`, or a model's (`Post.created`). */
export interface EventDefinition<P = void> {
    readonly [eventBrand]: true;
    /** The event's identity, as messages, `about` and queued listeners' job names give it. */
    readonly name: string;
    /** The model whose write dispatches it, for `Post.created`, `Post.updated` and `Post.deleted`; otherwise null. */
    readonly model: object | null;
    /** Where the event is broadcast to browsers, or null when it is not. */
    readonly broadcast: EventBroadcast<P> | null;
    /**
     * Runs the event's listeners, in their order; the first error stops the rest and is thrown here. Inside a database
     * transaction they run once it commits, and not at all if it rolls back. Queued listeners are dispatched as jobs. An
     * event that broadcasts is queued for broadcasting first.
     */
    dispatch(...args: [...PayloadArgs<P>, options?: DispatchOptions]): Promise<void>;
    /** Dispatches the event after the response is sent (or the command or job finishes); a failure is reported. */
    dispatchLater(...args: [...PayloadArgs<P>, options?: DispatchOptions]): void;
    /** Carries the payload's type; never set. */
    readonly payloadType?: P;
}
export type AnyEvent = EventDefinition<any>;
/** The payload an event carries: `EventPayload<typeof OrderPlaced>`. */
export type EventPayload<E> = E extends EventDefinition<infer P> ? P : never;
/** What runs events: the application's event manager, registered under this key. */
export declare abstract class EventDispatcher {
    /** Whether dispatching the event would do anything: it has listeners, or the fake catches it. */
    abstract listening(event: AnyEvent): boolean;
    abstract dispatch(event: AnyEvent, payload: unknown, helper: string, options?: DispatchOptions): Promise<void>;
    abstract dispatchLater(event: AnyEvent, payload: unknown, helper: string, options?: DispatchOptions): void;
}
/** Thrown when an event or a listener cannot work, where it is defined. */
export declare class InvalidEventError extends MimarError {
    constructor(message: string);
}
/** Thrown at dispatch when an event's payload is not plain data, naming where. */
export declare class EventPayloadError extends MimarError {
    constructor(event: string, problem: NotPlainDataError);
}
/** Encodes a payload, or throws EventPayloadError naming where it is not plain data. */
export declare function checkEventPayload(event: string, payload: unknown): void;
export declare function isEvent(value: unknown): value is AnyEvent;
/** Makes an event; the model events are made by the model, with `model` set. */
export declare function makeEvent<P>(name: string, model: object | null, broadcast?: EventBroadcast<P> | null): EventDefinition<P>;
/** An event's broadcast options as the broadcaster reads them, or null. */
export declare function broadcastOf(event: AnyEvent): AnyEventBroadcast | null;
/**
 * Defines an event: a name and the payload's type. Export it from a file of app/events/, where it is found:
 * `export const OrderPlaced = defineEvent<{ orderId: number }>('orders.placed')`. An event without a payload is
 * `defineEvent('cache.cleared')`, dispatched with none. With `broadcast`, each dispatch also goes out to browsers.
 */
export declare function defineEvent<P = void>(name: string, options?: EventOptions<P>): EventDefinition<P>;
export {};
