// Listeners: `listen(OrderPlaced, handler, options?)`, found in app/listeners/. An inline listener runs where the event
// is dispatched; a queued one (`{ queue: true }`) is dispatched as a job and runs on a worker.
import type { DurationInput } from '../support/index.ts'
import { type AnyEvent, type EventDefinition, InvalidEventError, isEvent } from './event.ts'

const listenerBrand = Symbol.for('mimar.listener')

export interface ListenerOptions {
    /**
     * Runs the listener on a worker, as a job: `true` for the connection's queue, or a queue's name. Its payload is
     * then stored, so the event's payload must be plain data (as every event's is).
     */
    readonly queue?: true | string
    /** The queue connection of a queued listener. Default: QUEUE_CONNECTION. */
    readonly connection?: string
    /** A queued listener's attempts in all. Default 1. */
    readonly tries?: number
    /** A queued listener's wait before each retry. */
    readonly backoff?: DurationInput | readonly DurationInput[]
    /** How long a queued listener's attempt may run. Default 60s. */
    readonly timeout?: DurationInput
    /** Gives a queued listener up this long after the event, whatever `tries` says. */
    readonly retryUntil?: DurationInput
    /**
     * Runs the listener when the event is dispatched, inside the transaction if there is one, instead of after it
     * commits. A queued listener is then queued at once.
     */
    readonly atDispatch?: boolean
    /**
     * Names a queued listener's job, `listener:<event>:<name>`. Needed for one added with `app.add()`; one found in
     * app/listeners/ is named by its file and export.
     */
    readonly name?: string
}

/** A listener: `listen(OrderPlaced, async ({ orderId }) => { … })`. */
export interface Listener<P = unknown> {
    readonly [listenerBrand]: true
    readonly event: EventDefinition<P>
    readonly handle: (payload: P) => unknown
    readonly options: ListenerOptions
    /** Whether it runs on a worker. */
    readonly queued: boolean
}

// biome-ignore lint/suspicious/noExplicitAny: a listener of any event
export type AnyListener = Listener<any>

export function isListener(value: unknown): value is AnyListener {
    return typeof value === 'object' && value !== null && (value as Record<symbol, unknown>)[listenerBrand] === true
}

const queueOnly = ['connection', 'tries', 'backoff', 'timeout', 'retryUntil', 'name'] as const

/**
 * Listens to an event. Export the listener from a file of app/listeners/, where it is found:
 * `export const sendReceipt = listen(OrderPlaced, async ({ orderId }) => { … })`. With `{ queue: true }` (or a
 * queue's name, and `tries`, `backoff`, `timeout`) it runs on a worker.
 */
export function listen<P>(event: EventDefinition<P>, handle: (payload: P) => unknown, options: ListenerOptions = {}): Listener<P> {
    if (!isEvent(event)) {
        throw new InvalidEventError(
            'listen() takes an event first, made by defineEvent() (or a model event, such as Post.created): listen(OrderPlaced, async (payload) => { … }).',
        )
    }
    if (typeof handle !== 'function') {
        throw new InvalidEventError(
            `listen(${event.name}, …) takes the function to run second: listen(${event.name}, async (payload) => { … }).`,
        )
    }
    const queued = options.queue === true || (typeof options.queue === 'string' && options.queue !== '')
    if (!queued) {
        const given = queueOnly.filter((key) => options[key] !== undefined)
        if (given.length > 0) {
            throw new InvalidEventError(
                `A listener of "${event.name}" sets ${given.join(', ')}, which only a queued listener uses. Add queue: true to run it on a worker, or remove ${given.length === 1 ? 'it' : 'them'}.`,
            )
        }
    }
    if (queued && (event as AnyEvent).model !== null) {
        throw new InvalidEventError(
            `A listener of the model event "${event.name}" cannot be queued: its payload holds the model, which a worker cannot receive. Listen inline, and dispatch a job with the model's id from the listener.`,
        )
    }
    return Object.freeze({ [listenerBrand]: true as const, event, handle, options: Object.freeze({ ...options }), queued })
}
