// Notifications: `defineNotification({ via, mail, database, broadcast })` describes one message that goes out through
// several channels, chosen per recipient by `via`; `.with(data)` makes one to send with `notify(user, …)`. Each channel
// the notification uses has a function from the recipient and the data to what that channel delivers.
import { MimarError } from '../errors/index.ts'
import { type BroadcastChannel, isChannel } from '../events/index.ts'
import type { Mailable, Recipients } from '../mail/index.ts'
import type { DurationInput } from '../support/index.ts'

const notificationBrand = Symbol.for('mimar.notification')
const onDemandBrand = Symbol.for('mimar.notification.onDemand')

/**
 * The channels a notification can deliver through, by name, with what its function for that channel returns. A
 * provider that registers a channel adds it here, so notifications can use it:
 * `declare module 'mimarjs/notification' { interface NotificationChannels { sms: { text: string } } }`.
 */
export interface NotificationChannels {
    /** A mailable with its data, sent to the recipient's `email` (or the `mail` route). */
    // biome-ignore lint/suspicious/noExplicitAny: a mailable of any data
    mail: Mailable<any>
    /** The row's data, stored as JSON in the notifications table: plain data. */
    database: Readonly<Record<string, unknown>>
    /** The data browsers receive on the recipient's private channel, with the notification's `id` and `type`. */
    broadcast: Readonly<Record<string, unknown>>
}

/** A channel's name: `mail`, `database`, `broadcast`, or one a provider added to `NotificationChannels`. */
export type ChannelName = keyof NotificationChannels & string

/** What a notification's function for channel `C` takes and returns. */
export type ChannelFunction<C extends ChannelName, R, D> = (
    recipient: R,
    data: D,
) => NotificationChannels[C] | Promise<NotificationChannels[C]>

/** Where `notify.route()` sends: `{ mail: 'billing@customer.example' }`, one entry per channel. */
export interface NotificationRoutes {
    /** Who the mail goes to: an address, `{ address, name }`, or a list. */
    readonly mail?: Recipients
    /** The channels the broadcast goes out on: `privateChannel('orders.1')`, its full name `'private-orders.1'`, or a list. */
    readonly broadcast?: BroadcastChannel | string | readonly (BroadcastChannel | string)[]
    readonly [channel: string]: unknown
}

/** A recipient that is not a model, made by `notify.route()`: the channel functions receive it. */
export interface OnDemand {
    readonly [onDemandBrand]: true
    readonly routes: NotificationRoutes
}

/** Makes the recipient `notify.route()` delivers to. */
export function onDemand(routes: NotificationRoutes): OnDemand {
    if (typeof routes !== 'object' || routes === null || Array.isArray(routes) || Object.keys(routes).length === 0) {
        throw new MimarError(
            'E_INVALID_NOTIFICATION',
            "notify.route() takes where to send, by channel: notify.route({ mail: 'billing@customer.example' }, InvoicePaid.with(data)).",
        )
    }
    const copy: Record<string, unknown> = { ...routes }
    // Channels are kept by their full names, so a queued delivery carries plain data.
    if (copy.broadcast !== undefined) copy.broadcast = broadcastRoute(copy.broadcast)
    return Object.freeze({ [onDemandBrand]: true as const, routes: Object.freeze(copy) as NotificationRoutes })
}

function broadcastRoute(route: unknown): readonly string[] {
    const list = Array.isArray(route) ? route : [route]
    if (list.length === 0 || !list.every((item) => isChannel(item) || (typeof item === 'string' && item !== ''))) {
        throw new MimarError(
            'E_INVALID_NOTIFICATION',
            "notify.route() takes the broadcast's channels: { broadcast: privateChannel('orders.1') }, or a list of them.",
        )
    }
    return Object.freeze(list.map((item: BroadcastChannel | string) => (typeof item === 'string' ? item : item.name)))
}

/** Whether a recipient came from `notify.route()`: `isOnDemand(recipient) ? recipient.routes.mail : recipient.email`. */
export function isOnDemand(value: unknown): value is OnDemand {
    return typeof value === 'object' && value !== null && (value as Record<symbol, unknown>)[onDemandBrand] === true
}

/** How a notification is queued and named, besides its channels. */
export interface NotificationOptions {
    /**
     * Names the notification: the `type` of its stored rows, and its identity for queued deliveries, so a moved or
     * renamed file keeps it. Default: the export's name, such as `InvoicePaid`.
     */
    readonly name?: string
    /**
     * Delivers on a queue worker: each recipient and channel is its own job, retried alone. `true` uses the
     * connection's default queue; a string names the queue.
     */
    readonly queue?: boolean | string
    /** The queue connection queued deliveries go to (default QUEUE_CONNECTION). */
    readonly connection?: string
    /** Queued deliveries: attempts in all (default 1), and the wait before each retry. */
    readonly tries?: number
    readonly backoff?: DurationInput | readonly DurationInput[]
}

/** The channel functions a notification may have, one per channel. */
export type ChannelFunctions<R, D> = { readonly [C in ChannelName]?: ChannelFunction<C, R, D> }

/** What `defineNotification` takes: the channels `via` chooses, and a function for each. */
export type NotificationDefinition<R, D, C extends ChannelName> = NotificationOptions &
    ChannelFunctions<R, D> & {
        /** The channels for a recipient, in the order they deliver: `(user) => user.wantsEmail ? ['mail', 'database'] : ['database']`. */
        readonly via: readonly C[] | ((recipient: R) => readonly C[])
    }

/** The arguments of `.with()`: the data, or nothing for a notification whose functions take none. */
export type NotificationData<D> = unknown extends D ? [data?: D] : [data: D]

/** A notification, as `defineNotification` returns it. */
export interface Notification<R, D> {
    readonly name: string | null
    // biome-ignore lint/suspicious/noExplicitAny: the definition's types are kept by the interface's parameters
    readonly definition: NotificationDefinition<any, any, ChannelName>
    /** One to send, with its data: `notify(user, InvoicePaid.with({ invoiceId }))`. */
    with(...data: NotificationData<D>): NotificationMessage<R, D>
    /** Type only: who it goes to and the data it takes; never set. */
    readonly types?: { readonly recipient: (recipient: R) => void; readonly data: D }
}

/** A notification with its data: what `notify` takes. */
export interface NotificationMessage<R, D> {
    readonly notification: Notification<R, D>
    readonly data: D
    /** Type only: who it can go to; never set. */
    readonly types?: { readonly recipient: (recipient: R) => void }
}

// biome-ignore lint/suspicious/noExplicitAny: a notification of any recipient and data
export type AnyNotification = Notification<any, any>

class NotificationImpl<R, D> implements Notification<R, D> {
    readonly [notificationBrand] = true
    readonly name: string | null
    // biome-ignore lint/suspicious/noExplicitAny: see Notification
    readonly definition: NotificationDefinition<any, any, ChannelName>

    // biome-ignore lint/suspicious/noExplicitAny: see Notification
    constructor(definition: NotificationDefinition<any, any, ChannelName>) {
        this.name = definition.name ?? null
        this.definition = Object.freeze({ ...definition })
        Object.freeze(this)
    }

    with(...data: NotificationData<D>): NotificationMessage<R, D> {
        return Object.freeze({ notification: this, data: data[0] as D })
    }
}

function invalid(message: string): never {
    throw new MimarError('E_INVALID_NOTIFICATION', `defineNotification(): ${message}`)
}

/**
 * Describes a notification. Notifications live in app/notifications/:
 * `export const InvoicePaid = defineNotification({ via: (user: User) => ['mail', 'database'], mail: (user, data: { invoiceId: number }) => InvoicePaidMail.with(data), database: (user, data) => data })`.
 * `via` may name only channels the notification has a function for.
 */
export function defineNotification<R, D = unknown, C extends ChannelName = never>(
    // The Record says each channel `via` names has its function; NoInfer keeps it out of inferring the data's type.
    definition: NotificationDefinition<R, D, C> & Record<NoInfer<C>, unknown>,
): Notification<R, D> {
    if (typeof definition !== 'object' || definition === null) {
        invalid("it takes the notification: defineNotification({ via: ['mail'], mail: (user, data) => Mailable.with(data) }).")
    }
    const via: unknown = definition.via
    if (typeof via !== 'function' && !(Array.isArray(via) && via.every((channel) => typeof channel === 'string'))) {
        invalid("via is the channels to deliver through, such as ['mail', 'database'], or a function from the recipient to them.")
    }
    if (Array.isArray(via)) {
        for (const channel of via as string[]) {
            if (typeof (definition as Record<string, unknown>)[channel] !== 'function') {
                invalid(`via names the channel "${channel}", but there is no ${channel} function: ${channel}: (recipient, data) => …`)
            }
        }
    }
    if (definition.name !== undefined && (typeof definition.name !== 'string' || !/^[A-Za-z0-9][\w.:-]*$/.test(definition.name))) {
        invalid('name identifies the notification, such as "invoices.paid": letters, digits, ".", ":", "-" and "_".')
    }
    const queue: unknown = definition.queue
    if (queue !== undefined && typeof queue !== 'boolean' && (typeof queue !== 'string' || queue === '')) {
        invalid('queue is true, or the name of the queue its deliveries wait on.')
    }
    if (definition.tries !== undefined && (!Number.isInteger(definition.tries) || definition.tries < 1)) {
        invalid('tries is the number of attempts in all, 1 or more.')
    }
    for (const key of ['mail', 'database', 'broadcast'] as const) {
        if (definition[key] !== undefined && typeof definition[key] !== 'function') {
            invalid(`${key} is a function from the recipient and the data to what the channel delivers.`)
        }
    }
    return new NotificationImpl<R, D>(definition as unknown as NotificationDefinition<R, D, ChannelName>)
}

export function isNotification(value: unknown): value is AnyNotification {
    return typeof value === 'object' && value !== null && (value as Record<symbol, unknown>)[notificationBrand] === true
}

export function isNotificationMessage(value: unknown): value is NotificationMessage<unknown, unknown> {
    return typeof value === 'object' && value !== null && isNotification((value as { notification?: unknown }).notification)
}

/** Whether a notification's deliveries are queued. */
export function isQueued(notification: AnyNotification): boolean {
    const queue = notification.definition.queue
    return queue === true || typeof queue === 'string'
}
