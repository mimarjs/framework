// Channels deliver what a notification's function returned: the built-in `mail` channel sends the mailable to the
// recipient's address, and `database` stores a row. A provider adds a channel with `app.notification().extend()`.
import { MimarError } from '../errors/index.ts'
import { isMail, MailManager, type Recipients } from '../mail/index.ts'
import { currentApplication } from '../scope/index.ts'
import { encodePlainData, NotPlainDataError } from '../support/index.ts'
import { now } from '../time/index.ts'
import { DatabaseNotification, recipientKey } from './database.ts'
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
