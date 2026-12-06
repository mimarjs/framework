import { type AnyNotification, type Notification, type NotificationRoutes } from './notification.ts';
/** A notification the fake caught: who it was for, its data, and the channels `via` chose. */
export declare class SentNotification<R = unknown, D = unknown> {
    readonly notification: Notification<R, D>;
    readonly recipient: R;
    readonly data: D;
    readonly channels: readonly string[];
    /** Whether it would have been delivered on a queue worker. */
    readonly queued: boolean;
    constructor(notification: Notification<R, D>, recipient: R, data: D, channels: readonly string[], queued: boolean);
}
/** Whether two recipients are the same: the same object, or rows of one model with one key. */
export declare function sameRecipient(a: unknown, b: unknown): boolean;
/** A recipient in a sentence: `User 7`, `mail: billing@customer.example`. */
export declare function describeRecipient(recipient: unknown): string;
/** Catches notifications instead of delivering them, for one application. */
export declare class NotificationFake {
    #private;
    /** Every notification caught, in order: one entry per recipient. */
    readonly notifications: SentNotification[];
    constructor(nameOf: (notification: AnyNotification) => string);
    /** The notifications of `notification` (to `recipient`, when given), in the order they were sent. */
    sent<R, D>(notification: Notification<R, D>, recipient?: R): SentNotification<R, D>[];
    /**
     * Fails unless `notification` was sent to each recipient (and, for each, a notification matches `predicate`, which
     * sees the data, the channels `via` chose and the recipient).
     */
    assertSentTo<R, D>(recipients: NoInfer<R> | readonly NoInfer<R>[], notification: Notification<R, D>, predicate?: (data: D, channels: readonly string[], recipient: R) => boolean): void;
    /** Fails when `notification` was sent to any of the recipients (with a notification that matches `predicate`). */
    assertNotSentTo<R, D>(recipients: NoInfer<R> | readonly NoInfer<R>[], notification: Notification<R, D>, predicate?: (data: D, channels: readonly string[], recipient: R) => boolean): void;
    /** Fails unless `notification` was sent to `recipient` exactly `count` times. */
    assertSentToTimes<R, D>(recipient: NoInfer<R>, notification: Notification<R, D>, count: number): void;
    /** Fails unless `notification` was sent exactly `count` times, one per recipient, whoever they were. */
    assertSentTimes<R, D>(notification: Notification<R, D>, count: number): void;
    /** Fails unless `notification` was sent with `notify.route()` (to routes that, with its data, match `predicate`). */
    assertSentOnDemand<R, D>(notification: Notification<R, D>, predicate?: (data: D, channels: readonly string[], routes: NotificationRoutes) => boolean): void;
    /** Fails when anything was sent to `recipient`. */
    assertNothingSentTo(recipient: unknown): void;
    /** Fails unless exactly `count` notifications were sent, one per recipient. */
    assertCount(count: number): void;
    /** Fails when anything was sent. */
    assertNothingSent(): void;
}
