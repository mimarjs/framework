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
