import { type BroadcastChannel } from '../events/index.ts';
import type { Mailable, Recipients } from '../mail/index.ts';
import type { DurationInput } from '../support/index.ts';
declare const onDemandBrand: unique symbol;
/**
 * The channels a notification can deliver through, by name, with what its function for that channel returns. A
 * provider that registers a channel adds it here, so notifications can use it:
 * `declare module 'mimarjs/notification' { interface NotificationChannels { sms: { text: string } } }`.
 */
export interface NotificationChannels {
    /** A mailable with its data, sent to the recipient's `email` (or the `mail` route). */
    mail: Mailable<any>;
    /** The row's data, stored as JSON in the notifications table: plain data. */
    database: Readonly<Record<string, unknown>>;
    /** The data browsers receive on the recipient's private channel, with the notification's `id` and `type`. */
    broadcast: Readonly<Record<string, unknown>>;
}
/** A channel's name: `mail`, `database`, `broadcast`, or one a provider added to `NotificationChannels`. */
export type ChannelName = keyof NotificationChannels & string;
/** What a notification's function for channel `C` takes and returns. */
export type ChannelFunction<C extends ChannelName, R, D> = (recipient: R, data: D) => NotificationChannels[C] | Promise<NotificationChannels[C]>;
/** Where `notify.route()` sends: `{ mail: 'billing@customer.example' }`, one entry per channel. */
export interface NotificationRoutes {
    /** Who the mail goes to: an address, `{ address, name }`, or a list. */
    readonly mail?: Recipients;
    /** The channels the broadcast goes out on: `privateChannel('orders.1')`, its full name `'private-orders.1'`, or a list. */
    readonly broadcast?: BroadcastChannel | string | readonly (BroadcastChannel | string)[];
    readonly [channel: string]: unknown;
}
/** A recipient that is not a model, made by `notify.route()`: the channel functions receive it. */
export interface OnDemand {
    readonly [onDemandBrand]: true;
    readonly routes: NotificationRoutes;
}
/** Makes the recipient `notify.route()` delivers to. */
export declare function onDemand(routes: NotificationRoutes): OnDemand;
/** Whether a recipient came from `notify.route()`: `isOnDemand(recipient) ? recipient.routes.mail : recipient.email`. */
export declare function isOnDemand(value: unknown): value is OnDemand;
/** How a notification is queued and named, besides its channels. */
export interface NotificationOptions {
    /**
     * Names the notification: the `type` of its stored rows, and its identity for queued deliveries, so a moved or
     * renamed file keeps it. Default: the export's name, such as `InvoicePaid`.
     */
    readonly name?: string;
    /**
     * Delivers on a queue worker: each recipient and channel is its own job, retried alone. `true` uses the
     * connection's default queue; a string names the queue.
     */
    readonly queue?: boolean | string;
    /** The queue connection queued deliveries go to (default QUEUE_CONNECTION). */
    readonly connection?: string;
    /** Queued deliveries: attempts in all (default 1), and the wait before each retry. */
    readonly tries?: number;
    readonly backoff?: DurationInput | readonly DurationInput[];
}
/** The channel functions a notification may have, one per channel. */
export type ChannelFunctions<R, D> = {
    readonly [C in ChannelName]?: ChannelFunction<C, R, D>;
};
/** What `defineNotification` takes: the channels `via` chooses, and a function for each. */
export type NotificationDefinition<R, D, C extends ChannelName> = NotificationOptions & ChannelFunctions<R, D> & {
    /** The channels for a recipient, in the order they deliver: `(user) => user.wantsEmail ? ['mail', 'database'] : ['database']`. */
    readonly via: readonly C[] | ((recipient: R) => readonly C[]);
};
/** The arguments of `.with()`: the data, or nothing for a notification whose functions take none. */
export type NotificationData<D> = unknown extends D ? [data?: D] : [data: D];
/** A notification, as `defineNotification` returns it. */
export interface Notification<R, D> {
    readonly name: string | null;
    readonly definition: NotificationDefinition<any, any, ChannelName>;
    /** One to send, with its data: `notify(user, InvoicePaid.with({ invoiceId }))`. */
    with(...data: NotificationData<D>): NotificationMessage<R, D>;
    /** Type only: who it goes to and the data it takes; never set. */
    readonly types?: {
        readonly recipient: (recipient: R) => void;
        readonly data: D;
    };
}
/** A notification with its data: what `notify` takes. */
export interface NotificationMessage<R, D> {
    readonly notification: Notification<R, D>;
    readonly data: D;
    /** Type only: who it can go to; never set. */
    readonly types?: {
        readonly recipient: (recipient: R) => void;
    };
}
export type AnyNotification = Notification<any, any>;
/**
 * Describes a notification. Notifications live in app/notifications/:
 * `export const InvoicePaid = defineNotification({ via: (user: User) => ['mail', 'database'], mail: (user, data: { invoiceId: number }) => InvoicePaidMail.with(data), database: (user, data) => data })`.
 * `via` may name only channels the notification has a function for.
 */
export declare function defineNotification<R, D = unknown, C extends ChannelName = never>(definition: NotificationDefinition<R, D, C> & Record<NoInfer<C>, unknown>): Notification<R, D>;
export declare function isNotification(value: unknown): value is AnyNotification;
export declare function isNotificationMessage(value: unknown): value is NotificationMessage<unknown, unknown>;
/** Whether a notification's deliveries are queued. */
export declare function isQueued(notification: AnyNotification): boolean;
export {};
