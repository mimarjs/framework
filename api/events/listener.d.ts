import type { DurationInput } from '../support/index.ts';
import { type EventDefinition } from './event.ts';
declare const listenerBrand: unique symbol;
export interface ListenerOptions {
    /**
     * Runs the listener on a worker, as a job: `true` for the connection's queue, or a queue's name. Its payload is
     * then stored, so the event's payload must be plain data (as every event's is).
     */
    readonly queue?: true | string;
    /** The queue connection of a queued listener. Default: QUEUE_CONNECTION. */
    readonly connection?: string;
    /** A queued listener's attempts in all. Default 1. */
    readonly tries?: number;
    /** A queued listener's wait before each retry. */
    readonly backoff?: DurationInput | readonly DurationInput[];
    /** How long a queued listener's attempt may run. Default 60s. */
    readonly timeout?: DurationInput;
    /** Gives a queued listener up this long after the event, whatever `tries` says. */
    readonly retryUntil?: DurationInput;
    /**
     * Runs the listener when the event is dispatched, inside the transaction if there is one, instead of after it
     * commits. A queued listener is then queued at once.
     */
    readonly atDispatch?: boolean;
    /**
     * Names a queued listener's job, `listener:<event>:<name>`. Needed for one added with `app.add()`; one found in
     * app/listeners/ is named by its file and export.
     */
    readonly name?: string;
}
/** A listener: `listen(OrderPlaced, async ({ orderId }) => { … })`. */
export interface Listener<P = unknown> {
    readonly [listenerBrand]: true;
    readonly event: EventDefinition<P>;
    readonly handle: (payload: P) => unknown;
    readonly options: ListenerOptions;
    /** Whether it runs on a worker. */
    readonly queued: boolean;
}
export type AnyListener = Listener<any>;
export declare function isListener(value: unknown): value is AnyListener;
/**
 * Listens to an event. Export the listener from a file of app/listeners/, where it is found:
 * `export const sendReceipt = listen(OrderPlaced, async ({ orderId }) => { … })`. With `{ queue: true }` (or a
 * queue's name, and `tries`, `backoff`, `timeout`) it runs on a worker.
 */
export declare function listen<P>(event: EventDefinition<P>, handle: (payload: P) => unknown, options?: ListenerOptions): Listener<P>;
export {};
