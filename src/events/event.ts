// Events: a name and a payload type, made by `defineEvent`, found in app/events/ and dispatched from the definition:
// `await OrderPlaced.dispatch({ orderId })`. The application's event manager, registered under `EventDispatcher`,
// runs the listeners; a definition only knows how to find it.
import { MimarError } from '../errors/index.ts'
import type { PayloadArgs } from '../queue/index.ts'
import { currentApplication } from '../scope/index.ts'
import { encodePlainData, NotPlainDataError } from '../support/index.ts'
import type { AnyEventBroadcast, DispatchOptions, EventBroadcast, EventOptions } from './broadcast.ts'

const eventBrand = Symbol.for('mimar.event')

/** An event: `defineEvent<{ orderId: number }>('orders.placed')`, or a model's (`Post.created`). */
export interface EventDefinition<P = void> {
    readonly [eventBrand]: true
    /** The event's identity, as messages, `about` and queued listeners' job names give it. */
    readonly name: string
    /** The model whose write dispatches it, for `Post.created`, `Post.updated` and `Post.deleted`; otherwise null. */
    readonly model: object | null
    /** Where the event is broadcast to browsers, or null when it is not. */
    readonly broadcast: EventBroadcast<P> | null
    /**
     * Runs the event's listeners, in their order; the first error stops the rest and is thrown here. Inside a database
     * transaction they run once it commits, and not at all if it rolls back. Queued listeners are dispatched as jobs. An
     * event that broadcasts is queued for broadcasting first.
     */
    dispatch(...args: [...PayloadArgs<P>, options?: DispatchOptions]): Promise<void>
    /** Dispatches the event after the response is sent (or the command or job finishes); a failure is reported. */
    dispatchLater(...args: [...PayloadArgs<P>, options?: DispatchOptions]): void
    /** Carries the payload's type; never set. */
    readonly payloadType?: P
}

// biome-ignore lint/suspicious/noExplicitAny: an event of any payload, where the payload's type does not matter
export type AnyEvent = EventDefinition<any>

/** The payload an event carries: `EventPayload<typeof OrderPlaced>`. */
export type EventPayload<E> = E extends EventDefinition<infer P> ? P : never

/** What runs events: the application's event manager, registered under this key. */
export abstract class EventDispatcher {
    /** Whether dispatching the event would do anything: it has listeners, or the fake catches it. */
    abstract listening(event: AnyEvent): boolean
    abstract dispatch(event: AnyEvent, payload: unknown, helper: string, options?: DispatchOptions): Promise<void>
    abstract dispatchLater(event: AnyEvent, payload: unknown, helper: string, options?: DispatchOptions): void
}

/** Thrown when an event or a listener cannot work, where it is defined. */
export class InvalidEventError extends MimarError {
    constructor(message: string) {
        super('E_INVALID_EVENT', message)
    }
}

/** Thrown at dispatch when an event's payload is not plain data, naming where. */
export class EventPayloadError extends MimarError {
    constructor(event: string, problem: NotPlainDataError) {
        const where = problem.path === '' ? 'The payload' : `\`${problem.path}\``
        const intro = `The payload of the event "${event}" is not plain data: ${where} is ${problem.found}.`
        const why = 'Event payloads must be plain data, since a queued listener receives them on a worker.'
        let advice = 'Use JSON values and Temporal values.'
        if (problem.model !== null) {
            const holder = problem.path === '' ? `${problem.model.charAt(0).toLowerCase()}${problem.model.slice(1)}` : problem.path
            advice = `Pass \`${holder}.id\` and load the model in the listener.`
        } else if (problem.found === 'a function') {
            advice = 'A function cannot travel to a worker: do the work in a listener.'
        }
        super('E_EVENT_PAYLOAD', `${intro} ${why} ${advice}`)
    }
}

/** Encodes a payload, or throws EventPayloadError naming where it is not plain data. */
export function checkEventPayload(event: string, payload: unknown): void {
    try {
        encodePlainData(payload)
    } catch (error) {
        if (error instanceof NotPlainDataError) throw new EventPayloadError(event, error)
        throw error
    }
}

export function isEvent(value: unknown): value is AnyEvent {
    return typeof value === 'object' && value !== null && (value as Record<symbol, unknown>)[eventBrand] === true
}

function dispatcher(helper: string): EventDispatcher {
    return currentApplication(helper).resolve(EventDispatcher)
}

/** Makes an event; the model events are made by the model, with `model` set. */
export function makeEvent<P>(name: string, model: object | null, broadcast: EventBroadcast<P> | null = null): EventDefinition<P> {
    const event: EventDefinition<P> = Object.freeze({
        [eventBrand]: true as const,
        name,
        model,
        broadcast,
        async dispatch(...args: [...PayloadArgs<P>, options?: DispatchOptions]): Promise<void> {
            const helper = `${name}.dispatch()`
            return dispatcher(helper).dispatch(event, args[0] ?? null, helper, dispatchOptions(args[1], helper))
        },
        dispatchLater(...args: [...PayloadArgs<P>, options?: DispatchOptions]): void {
            const helper = `${name}.dispatchLater()`
            dispatcher(helper).dispatchLater(event, args[0] ?? null, helper, dispatchOptions(args[1], helper))
        },
    })
    return event
}

function dispatchOptions(options: unknown, helper: string): DispatchOptions {
    if (options === undefined) return {}
    if (typeof options !== 'object' || options === null || Object.keys(options).some((key) => key !== 'toOthers')) {
        throw new InvalidEventError(`${helper} takes the payload, then options such as { toOthers: true }.`)
    }
    return options as DispatchOptions
}

/** An event's broadcast options as the broadcaster reads them, or null. */
export function broadcastOf(event: AnyEvent): AnyEventBroadcast | null {
    return event.broadcast as AnyEventBroadcast | null
}

function checkBroadcast(name: string, broadcast: unknown): void {
    const problem = (message: string) => {
        throw new InvalidEventError(`defineEvent('${name}'): ${message}`)
    }
    if (typeof broadcast !== 'object' || broadcast === null) {
        problem("broadcast is an object, such as { on: (payload) => privateChannel('orders.' + payload.orderId) }.")
    }
    const { on, with: shape, as, queue, ...rest } = broadcast as Record<string, unknown>
    const unknown = Object.keys(rest)
    if (unknown.length > 0) problem(`broadcast takes on, with, as and queue, not ${unknown.join(', ')}.`)
    if (typeof on !== 'function')
        problem("broadcast.on is a function from the payload to the channels: (payload) => privateChannel('orders.' + payload.orderId).")
    if (shape !== undefined && typeof shape !== 'function')
        problem('broadcast.with is a function from the payload to the data subscribers receive.')
    if (as !== undefined && (typeof as !== 'string' || as === ''))
        problem("broadcast.as is the event's name on the channel, such as 'OrderShipped'.")
    if (queue !== undefined && (typeof queue !== 'string' || queue === ''))
        problem("broadcast.queue is the name of a queue, such as 'broadcasts'.")
}

/**
 * Defines an event: a name and the payload's type. Export it from a file of app/events/, where it is found:
 * `export const OrderPlaced = defineEvent<{ orderId: number }>('orders.placed')`. An event without a payload is
 * `defineEvent('cache.cleared')`, dispatched with none. With `broadcast`, each dispatch also goes out to browsers.
 */
export function defineEvent<P = void>(name: string, options: EventOptions<P> = {}): EventDefinition<P> {
    if (typeof name !== 'string' || !/^[A-Za-z0-9][\w.:-]*$/.test(name)) {
        throw new InvalidEventError(
            `defineEvent() takes the event's name, such as defineEvent<{ orderId: number }>('orders.placed'): letters, digits, ".", ":", "-" and "_". It was given ${typeof name === 'string' ? `"${name}"` : typeof name}.`,
        )
    }
    if (typeof options !== 'object' || options === null || Object.keys(options).some((key) => key !== 'broadcast')) {
        throw new InvalidEventError(`defineEvent('${name}') takes options such as { broadcast: { on: (payload) => channel('orders') } }.`)
    }
    if (options.broadcast !== undefined) checkBroadcast(name, options.broadcast)
    return makeEvent<P>(name, null, options.broadcast ?? null)
}
