import diagnostics from 'node:diagnostics_channel';
import { MimarError } from '../errors/index.ts';
import type { RuntimeModel } from '../model/index.ts';
import { type AnyJob } from '../queue/index.ts';
import { type NotificationChannel, type NotificationChannelFactory } from './channels.ts';
import { NotificationFake } from './fake.ts';
import { type AnyNotification, type NotificationMessage, type NotificationRoutes, type OnDemand } from './notification.ts';
/** Traces each delivery: subscribe with `diagnostics.tracingChannel('mimar:notification.send')`. */
export interface NotificationSendEvent {
    /** The notification's name, as `type` gives it, or null. */
    readonly notification: string | null;
    readonly channel: string;
    readonly recipient: unknown;
    readonly id: string;
}
export declare const notificationSendChannel: diagnostics.TracingChannel<NotificationSendEvent, NotificationSendEvent>;
/** One delivery that failed: the recipient, the channel and the error. */
export interface NotificationFailure {
    readonly recipient: unknown;
    readonly channel: string;
    readonly error: unknown;
}
/** Thrown once every delivery was tried, when some failed. The others were delivered. */
export declare class NotificationError extends MimarError {
    readonly failures: readonly NotificationFailure[];
    constructor(name: string, failures: readonly NotificationFailure[], deliveries: number);
}
/** What a queued delivery's job carries: who, by table and key or routes, never the row. */
export interface QueuedNotificationPayload {
    readonly id: string;
    readonly channel: string;
    readonly recipient: {
        readonly model: string;
        readonly key: string | number;
    } | {
        readonly routes: NotificationRoutes;
    };
    readonly data?: unknown;
}
export interface NotificationManagerOptions {
    /** Channels registered with `app.notification().extend()`, by name. */
    readonly channels: ReadonlyMap<string, NotificationChannelFactory>;
    /** The application's models, to read a queued delivery's recipient by its table. */
    readonly models: () => readonly RuntimeModel[];
    /** The application's clock, for ids. */
    readonly clock: {
        now(): Temporal.Instant;
    };
}
/** The application's notifications: the ones discovery found, their jobs, the channels and the fake. */
export declare class NotificationManager {
    #private;
    constructor(options: NotificationManagerOptions);
    /** Records where discovery found a notification: its export's name names it when it has no `name`. */
    discovered(notification: AnyNotification, exportName: string): void;
    /** The name stored rows give it (`type`): its `name`, else its export's name; null for neither. */
    typeOf(notification: AnyNotification): string | null;
    /** How messages name a notification. */
    nameOf(notification: AnyNotification): string;
    /** The channel of this name: one a provider registered, else a built-in one. */
    channel(name: string): NotificationChannel;
    /**
     * The job that delivers a queued notification, made once per notification as `notification:<identity>`: its
     * `name`, or the file and export discovery found it in. Null for one that is not queued.
     */
    queueable(notification: AnyNotification, identity: string): AnyJob | null;
    fake(): NotificationFake;
    /** Sends one notification to each recipient. See the module comment for the order and the failures. */
    send(recipients: readonly unknown[], message: NotificationMessage<unknown, unknown>): Promise<void>;
}
/** Sends notifications: `await notify(user, InvoicePaid.with({ invoiceId }))`. */
export interface Notify {
    /**
     * Sends to one recipient or each of a list, through the channels `via` chooses for each. Without `queue`, every
     * delivery is tried before this resolves, and the failures are thrown together as NotificationError.
     */
    <R, D>(recipients: NoInfer<R> | readonly NoInfer<R>[], message: NotificationMessage<R, D>): Promise<void>;
    /**
     * Sends to someone who is not a model, through each channel given a route:
     * `notify.route({ mail: 'billing@customer.example' }, InvoicePaid.with(data))`. The notification's functions
     * receive an `OnDemand` recipient, so it declares one: `(recipient: User | OnDemand) => …`.
     */
    route<D>(routes: NotificationRoutes, message: NotificationMessage<OnDemand, D>): Promise<void>;
    /** In tests: record notifications instead of delivering them. */
    fake(): NotificationFake;
}
export declare const notify: Notify;
