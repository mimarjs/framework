import { MimarError } from '../errors/index.ts';
import { type AnyNotification } from './notification.ts';
/** One delivery: a notification to one recipient through one channel. */
export interface NotificationDelivery {
    /** Shared by the recipient's channels for one `notify()`: a ULID, and the id of the stored row. */
    readonly id: string;
    readonly channel: string;
    readonly notification: AnyNotification;
    /** The notification's name as stored rows give it (`type`): its `name`, else its export's name; null for neither. */
    readonly type: string | null;
    readonly data: unknown;
}
/** A channel: delivers `message`, what the notification's function for the channel returned, to `recipient`. */
export interface NotificationChannel {
    send(recipient: unknown, message: unknown, delivery: NotificationDelivery): Promise<void>;
}
/** Builds a channel: `app.notification().extend('sms', (context) => new SmsChannel(…))`. */
export type NotificationChannelFactory = (context: {
    readonly name: string;
}) => NotificationChannel;
/** Thrown when a channel cannot deliver what it was given. */
export declare class NotificationChannelError extends MimarError {
    constructor(message: string);
}
/** Sends the mailable to the recipient's `email`, or to the `mail` route of `notify.route()`. */
export declare const mailChannel: NotificationChannel;
/** Stores a row in the notifications table for the recipient, a model's row. */
export declare const databaseChannel: NotificationChannel;
/**
 * The name notifications are broadcast under, as Laravel broadcasts them, so Echo's `.notification(callback)` and
 * `useEchoNotification()` receive them.
 */
export declare const broadcastNotificationEvent = "Illuminate\\Notifications\\Events\\BroadcastNotificationCreated";
/**
 * Broadcasts the data, with the notification's `id` and `type`, on the recipient's private channel (`users.1` for the
 * user 1). The broadcast is queued as any other, once the transaction commits.
 */
export declare const broadcastChannel: NotificationChannel;
