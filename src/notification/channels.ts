// Channels deliver what a notification's function returned: the built-in `mail` channel sends the mailable to the
// recipient's address, `database` stores a row, and `broadcast` sends the data to the recipient's browsers. A provider
// adds a channel with `app.notification().extend()`.
import { BroadcastManager } from '../broadcast/index.ts'
import { MimarError } from '../errors/index.ts'
import { type BroadcastChannel, channelNamed, isChannel, privateChannel } from '../events/index.ts'
import { isMail, MailManager, type Recipients } from '../mail/index.ts'
import { currentApplication } from '../scope/index.ts'
import { encodePlainData, NotPlainDataError } from '../support/index.ts'
import { now } from '../time/index.ts'
import { DatabaseNotification, modelOf, recipientKey } from './database.ts'
import { type AnyNotification, isOnDemand } from './notification.ts'

/** One delivery: a notification to one recipient through one channel. */
export interface NotificationDelivery {
    /** Shared by the recipient's channels for one `notify()`: a ULID, and the id of the stored row. */
    readonly id: string
    readonly channel: string
    readonly notification: AnyNotification
    /** The notification's name as stored rows give it (`type`): its `name`, else its export's name; null for neither. */
    readonly type: string | null
    readonly data: unknown
}

/** A channel: delivers `message`, what the notification's function for the channel returned, to `recipient`. */
export interface NotificationChannel {
    send(recipient: unknown, message: unknown, delivery: NotificationDelivery): Promise<void>
}

/** Builds a channel: `app.notification().extend('sms', (context) => new SmsChannel(…))`. */
export type NotificationChannelFactory = (context: { readonly name: string }) => NotificationChannel

/** Thrown when a channel cannot deliver what it was given. */
export class NotificationChannelError extends MimarError {
    constructor(message: string) {
        super('E_NOTIFICATION_CHANNEL', message)
    }
}

/** Sends the mailable to the recipient's `email`, or to the `mail` route of `notify.route()`. */
export const mailChannel: NotificationChannel = Object.freeze({
    async send(recipient: unknown, message: unknown, delivery: NotificationDelivery): Promise<void> {
        if (typeof message !== 'object' || message === null || !isMail((message as { mail?: unknown }).mail)) {
            throw new NotificationChannelError(
                `The mail function of ${delivery.type ?? 'the notification'} returns a mailable with its data, such as InvoicePaidMail.with(data).`,
            )
        }
        let to: Recipients | undefined
        if (isOnDemand(recipient)) to = recipient.routes.mail
        else if (typeof recipient === 'object' && recipient !== null && typeof (recipient as { email?: unknown }).email === 'string') {
            to = recipient as Recipients
        }
        if (to === undefined) {
            throw new NotificationChannelError("The mail channel sends to the recipient's email, and this recipient has none.")
        }
        const mailable = message as Parameters<MailManager['send']>[2]
        await currentApplication('notify()')
            .resolve(MailManager)
            .send(null, { to: [to], cc: [], bcc: [] }, mailable)
    },
})

/** Stores a row in the notifications table for the recipient, a model's row. */
export const databaseChannel: NotificationChannel = Object.freeze({
    async send(recipient: unknown, message: unknown, delivery: NotificationDelivery): Promise<void> {
        const { table, key } = recipientKey(recipient, 'The database channel')
        if (delivery.type === null) {
            throw new NotificationChannelError(
                "The database channel stores the notification under its name, and this one has none: it was not found in app/notifications/. Give it one: defineNotification({ name: 'invoices.paid', … }).",
            )
        }
        if (typeof message !== 'object' || message === null || Array.isArray(message)) {
            throw new NotificationChannelError(
                `The database function of ${delivery.type} returns an object of plain data, such as { invoiceId: data.invoiceId }.`,
            )
        }
        try {
            encodePlainData(message)
        } catch (error) {
            if (!(error instanceof NotPlainDataError)) throw error
            const where = error.path === '' ? 'it' : `\`${error.path}\``
            throw new NotificationChannelError(
                `The database function of ${delivery.type} returns data that is not plain: ${where} is ${error.found}. Rows hold JSON values.`,
            )
        }
        await DatabaseNotification.create({
            id: delivery.id,
            type: delivery.type,
            notifiableType: table,
            notifiableId: String(key),
            data: message as Readonly<Record<string, unknown>>,
            readAt: null,
            createdAt: now(),
        })
    },
})

/**
 * The name notifications are broadcast under, as Laravel broadcasts them, so Echo's `.notification(callback)` and
 * `useEchoNotification()` receive them.
 */
export const broadcastNotificationEvent = 'Illuminate\\Notifications\\Events\\BroadcastNotificationCreated'

/** A model row that names its own channel for broadcast notifications, as Laravel's notifiables do. */
interface NamesItsChannel {
    receivesBroadcastNotificationsOn(): unknown
}

/**
 * The channels a recipient's broadcast notifications go out on: the private channel of its row, `users.1` for the user
 * 1, or the one its `receivesBroadcastNotificationsOn()` returns; for `notify.route()`, the `broadcast` route.
 */
function broadcastChannelsOf(recipient: unknown, type: string): BroadcastChannel[] {
    if (isOnDemand(recipient)) return (recipient.routes.broadcast as readonly string[]).map((name) => channelNamed(name))
    if (typeof (recipient as Partial<NamesItsChannel> | null)?.receivesBroadcastNotificationsOn === 'function') {
        const named = (recipient as NamesItsChannel).receivesBroadcastNotificationsOn()
        const list = Array.isArray(named) ? named : [named]
        if (list.length > 0 && list.every((item) => isChannel(item) || (typeof item === 'string' && item !== ''))) {
            return list.map((item: BroadcastChannel | string) => (typeof item === 'string' ? privateChannel(item) : item))
        }
        const model = modelOf(recipient)
        throw new NotificationChannelError(
            `The receivesBroadcastNotificationsOn() of ${model?.name ?? 'the recipient'} returns the name of its private channel, such as users.1, or channels. It returned ${describeValue(named)}, so ${type} cannot be broadcast.`,
        )
    }
    if (modelOf(recipient) === null) {
        throw new NotificationChannelError(
            "The broadcast channel sends to a model row's private channel, such as users.1 for the user 1, and this recipient is not a model's row.",
        )
    }
    const { table, key } = recipientKey(recipient, 'The broadcast channel')
    return [privateChannel(`${table}.${key}`)]
}

function describeValue(value: unknown): string {
    if (Array.isArray(value)) return value.length === 0 ? 'an empty list' : 'a list of something else'
    if (value === null || value === undefined) return String(value)
    return typeof value === 'string' ? 'an empty string' : typeof value
}

/**
 * Broadcasts the data, with the notification's `id` and `type`, on the recipient's private channel (`users.1` for the
 * user 1). The broadcast is queued as any other, once the transaction commits.
 */
export const broadcastChannel: NotificationChannel = Object.freeze({
    async send(recipient: unknown, message: unknown, delivery: NotificationDelivery): Promise<void> {
        if (delivery.type === null) {
            throw new NotificationChannelError(
                "The broadcast channel sends the notification with its name, and this one has none: it was not found in app/notifications/. Give it one: defineNotification({ name: 'invoices.paid', … }).",
            )
        }
        if (typeof message !== 'object' || message === null || Array.isArray(message)) {
            throw new NotificationChannelError(
                `The broadcast function of ${delivery.type} returns an object of plain data, such as { invoiceId: data.invoiceId }.`,
            )
        }
        const channels = broadcastChannelsOf(recipient, delivery.type)
        await currentApplication('notify()')
            .resolve(BroadcastManager)
            .send(channels, broadcastNotificationEvent, { ...message, id: delivery.id, type: delivery.type }, {}, 'notify()')
    },
})
