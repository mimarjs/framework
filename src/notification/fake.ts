// `notify.fake()`: notifications are recorded with their recipients and channels instead of delivered, for the rest
// of the test, with assertions that name what was sent.
import assert from 'node:assert/strict'
import { modelOf } from './database.ts'
import { type AnyNotification, isOnDemand, type Notification, type NotificationRoutes, type OnDemand } from './notification.ts'

/** A notification the fake caught: who it was for, its data, and the channels `via` chose. */
export class SentNotification<R = unknown, D = unknown> {
    readonly notification: Notification<R, D>
    readonly recipient: R
    readonly data: D
    readonly channels: readonly string[]
    /** Whether it would have been delivered on a queue worker. */
    readonly queued: boolean

    constructor(notification: Notification<R, D>, recipient: R, data: D, channels: readonly string[], queued: boolean) {
        this.notification = notification
        this.recipient = recipient
        this.data = data
        this.channels = channels
        this.queued = queued
        Object.freeze(this)
    }
}

/** Whether two recipients are the same: the same object, or rows of one model with one key. */
export function sameRecipient(a: unknown, b: unknown): boolean {
    if (a === b) return true
    const model = modelOf(a)
    if (model === null || modelOf(b) !== model) return false
    const key = model.primaryKey
    return (a as Record<string, unknown>)[key] === (b as Record<string, unknown>)[key]
}

/** A recipient in a sentence: `User 7`, `mail: billing@customer.example`. */
export function describeRecipient(recipient: unknown): string {
    if (isOnDemand(recipient)) {
        return Object.entries(recipient.routes)
            .map(([channel, route]) => `${channel}: ${typeof route === 'string' ? route : JSON.stringify(route)}`)
            .join(', ')
    }
    const model = modelOf(recipient)
    if (model !== null) return `${model.name} ${String((recipient as Record<string, unknown>)[model.primaryKey])}`
    const email = (recipient as { email?: unknown } | null)?.email
    return typeof email === 'string' ? email : 'the recipient'
}

const times = (count: number) => (count === 1 ? 'once' : `${count} times`)
const list = <T>(value: T | readonly T[]): readonly T[] => (Array.isArray(value) ? (value as readonly T[]) : [value as T])

/** Catches notifications instead of delivering them, for one application. */
export class NotificationFake {
    /** Every notification caught, in order: one entry per recipient. */
    readonly notifications: SentNotification[] = []
    readonly #nameOf: (notification: AnyNotification) => string

    constructor(nameOf: (notification: AnyNotification) => string) {
        this.#nameOf = nameOf
    }

    /** The notifications of `notification` (to `recipient`, when given), in the order they were sent. */
    sent<R, D>(notification: Notification<R, D>, recipient?: R): SentNotification<R, D>[] {
        return (this.notifications as SentNotification<R, D>[]).filter(
            (entry) => entry.notification === notification && (recipient === undefined || sameRecipient(entry.recipient, recipient)),
        )
    }

    #summary(): string {
        if (this.notifications.length === 0) return 'Nothing was sent.'
        const lines = this.notifications.map(
            (entry) =>
                `${this.#nameOf(entry.notification as AnyNotification)} to ${describeRecipient(entry.recipient)} (${entry.channels.join(', ')})`,
        )
        return `Sent: ${lines.join('; ')}.`
    }

    /**
     * Fails unless `notification` was sent to each recipient (and, for each, a notification matches `predicate`, which
     * sees the data, the channels `via` chose and the recipient).
     */
    assertSentTo<R, D>(
        recipients: NoInfer<R> | readonly NoInfer<R>[],
        notification: Notification<R, D>,
        predicate?: (data: D, channels: readonly string[], recipient: R) => boolean,
    ): void {
        const name = this.#nameOf(notification as AnyNotification)
        for (const recipient of list(recipients)) {
            const found = this.sent(notification, recipient)
            if (found.some((entry) => predicate === undefined || predicate(entry.data, entry.channels, entry.recipient))) continue
            assert.fail(
                found.length > 0
                    ? `${name} was sent to ${describeRecipient(recipient)} ${times(found.length)}, but none matched the check. ${this.#summary()}`
                    : `Expected ${name} to be sent to ${describeRecipient(recipient)}, but it was not. ${this.#summary()}`,
            )
        }
    }

    /** Fails when `notification` was sent to any of the recipients (with a notification that matches `predicate`). */
    assertNotSentTo<R, D>(
        recipients: NoInfer<R> | readonly NoInfer<R>[],
        notification: Notification<R, D>,
        predicate?: (data: D, channels: readonly string[], recipient: R) => boolean,
    ): void {
        for (const recipient of list(recipients)) {
            const found = this.sent(notification, recipient).filter(
                (entry) => predicate === undefined || predicate(entry.data, entry.channels, entry.recipient),
            )
            if (found.length > 0) {
                assert.fail(
                    `Expected ${this.#nameOf(notification as AnyNotification)} not to be sent to ${describeRecipient(recipient)}, but it was sent through ${found[0]!.channels.join(', ')}.`,
                )
            }
        }
    }

    /** Fails unless `notification` was sent to `recipient` exactly `count` times. */
    assertSentToTimes<R, D>(recipient: NoInfer<R>, notification: Notification<R, D>, count: number): void {
        const sent = this.sent(notification, recipient).length
        if (sent !== count) {
            assert.fail(
                `Expected ${this.#nameOf(notification as AnyNotification)} to be sent to ${describeRecipient(recipient)} ${times(count)}, but it was sent ${times(sent)}.`,
            )
        }
    }

    /** Fails unless `notification` was sent exactly `count` times, one per recipient, whoever they were. */
    assertSentTimes<R, D>(notification: Notification<R, D>, count: number): void {
        const sent = this.sent(notification).length
        if (sent !== count) {
            assert.fail(
                `Expected ${this.#nameOf(notification as AnyNotification)} to be sent ${times(count)}, but it was sent ${times(sent)}.`,
            )
        }
    }

    /** Fails unless `notification` was sent with `notify.route()` (to routes that, with its data, match `predicate`). */
    assertSentOnDemand<R, D>(
        notification: Notification<R, D>,
        predicate?: (data: D, channels: readonly string[], routes: NotificationRoutes) => boolean,
    ): void {
        const found = this.sent(notification).filter((entry) => isOnDemand(entry.recipient))
        if (found.some((entry) => predicate === undefined || predicate(entry.data, entry.channels, (entry.recipient as OnDemand).routes))) {
            return
        }
        const name = this.#nameOf(notification as AnyNotification)
        assert.fail(
            found.length > 0
                ? `${name} was sent to routes ${times(found.length)}, but none matched the check. ${this.#summary()}`
                : `Expected ${name} to be sent with notify.route(), but it was not. ${this.#summary()}`,
        )
    }

    /** Fails when anything was sent to `recipient`. */
    assertNothingSentTo(recipient: unknown): void {
        const found = this.notifications.filter((entry) => sameRecipient(entry.recipient, recipient))
        if (found.length > 0) {
            assert.fail(
                `Expected nothing to be sent to ${describeRecipient(recipient)}, but ${this.#nameOf(found[0]!.notification as AnyNotification)} was.`,
            )
        }
    }

    /** Fails unless exactly `count` notifications were sent, one per recipient. */
    assertCount(count: number): void {
        if (this.notifications.length !== count) {
            assert.fail(`Expected ${count} notifications to be sent, but ${this.notifications.length} were. ${this.#summary()}`)
        }
    }

    /** Fails when anything was sent. */
    assertNothingSent(): void {
        if (this.notifications.length > 0) assert.fail(`Expected no notifications to be sent. ${this.#summary()}`)
    }
}
