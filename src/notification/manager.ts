// Sending: `notify(user, InvoicePaid.with(data))` asks `via` for each recipient's channels and delivers through each,
// in order. A channel that fails does not stop the others; the failures are thrown together once every delivery was
// tried. A queued notification is one job per recipient and channel, carrying the recipient's table and key, never the
// row itself, so each delivery retries alone and the worker reads the row as it is then.
import diagnostics from 'node:diagnostics_channel'
import { MimarError } from '../errors/index.ts'
import type { RuntimeModel } from '../model/index.ts'
import { type AnyJob, defineJob, JobPayloadError } from '../queue/index.ts'
import { currentApplication } from '../scope/index.ts'
import { ulid } from '../str/index.ts'
import { encodePlainData, NotPlainDataError } from '../support/index.ts'
import { broadcastChannel, databaseChannel, mailChannel, type NotificationChannel, type NotificationChannelFactory } from './channels.ts'
import { modelOf, recipientKey } from './database.ts'
import { describeRecipient, NotificationFake, SentNotification } from './fake.ts'
import {
    type AnyNotification,
    isNotificationMessage,
    isOnDemand,
    isQueued,
    type NotificationMessage,
    type NotificationRoutes,
    type OnDemand,
    onDemand,
} from './notification.ts'

/** Traces each delivery: subscribe with `diagnostics.tracingChannel('mimar:notification.send')`. */
export interface NotificationSendEvent {
    /** The notification's name, as `type` gives it, or null. */
    readonly notification: string | null
    readonly channel: string
    readonly recipient: unknown
    readonly id: string
}

export const notificationSendChannel = diagnostics.tracingChannel<NotificationSendEvent>('mimar:notification.send')

/** One delivery that failed: the recipient, the channel and the error. */
export interface NotificationFailure {
    readonly recipient: unknown
    readonly channel: string
    readonly error: unknown
}

/** Thrown once every delivery was tried, when some failed. The others were delivered. */
export class NotificationError extends MimarError {
    readonly failures: readonly NotificationFailure[]

    constructor(name: string, failures: readonly NotificationFailure[], deliveries: number) {
        const lines = failures.map(
            (failure) =>
                `${failure.channel} to ${describeRecipient(failure.recipient)}: ${failure.error instanceof Error ? failure.error.message : String(failure.error)}`,
        )
        super('E_NOTIFICATION_FAILED', `${failures.length} of ${deliveries} deliveries of ${name} failed. ${lines.join('; ')}`, {
            cause:
                failures.length === 1
                    ? failures[0]!.error
                    : new AggregateError(
                          failures.map((failure) => failure.error),
                          'Each failed delivery',
                      ),
        })
        this.failures = failures
    }
}

/** What a queued delivery's job carries: who, by table and key or routes, never the row. */
export interface QueuedNotificationPayload {
    readonly id: string
    readonly channel: string
    readonly recipient: { readonly model: string; readonly key: string | number } | { readonly routes: NotificationRoutes }
    readonly data?: unknown
}

export interface NotificationManagerOptions {
    /** Channels registered with `app.notification().extend()`, by name. */
    readonly channels: ReadonlyMap<string, NotificationChannelFactory>
    /** The application's models, to read a queued delivery's recipient by its table. */
    readonly models: () => readonly RuntimeModel[]
    /** The application's clock, for ids. */
    readonly clock: { now(): Temporal.Instant }
}

const builtIn: Readonly<Record<string, NotificationChannel>> = Object.freeze({
    mail: mailChannel,
    database: databaseChannel,
    broadcast: broadcastChannel,
})

/** A recipient and the channels it gets, worked out before anything is delivered. */
interface Planned {
    readonly recipient: unknown
    readonly channels: readonly string[]
}

/** The application's notifications: the ones discovery found, their jobs, the channels and the fake. */
export class NotificationManager {
    readonly #options: NotificationManagerOptions
    readonly #names = new Map<AnyNotification, string>()
    readonly #jobs = new Map<AnyNotification, AnyJob>()
    readonly #channels = new Map<string, NotificationChannel>()
    #fake: NotificationFake | null = null

    constructor(options: NotificationManagerOptions) {
        this.#options = options
    }

    /** Records where discovery found a notification: its export's name names it when it has no `name`. */
    discovered(notification: AnyNotification, exportName: string): void {
        if (!this.#names.has(notification)) this.#names.set(notification, exportName)
    }

    /** The name stored rows give it (`type`): its `name`, else its export's name; null for neither. */
    typeOf(notification: AnyNotification): string | null {
        return notification.name ?? this.#names.get(notification) ?? null
    }

    /** How messages name a notification. */
    nameOf(notification: AnyNotification): string {
        return this.typeOf(notification) ?? 'the notification'
    }

    /** The channel of this name: one a provider registered, else a built-in one. */
    channel(name: string): NotificationChannel {
        let channel = this.#channels.get(name)
        if (channel !== undefined) return channel
        const factory = this.#options.channels.get(name)
        channel = factory === undefined ? builtIn[name] : factory({ name })
        if (channel === undefined) {
            const names = [...new Set([...Object.keys(builtIn), ...this.#options.channels.keys()])]
            throw new MimarError(
                'E_UNKNOWN_CHANNEL',
                `There is no notification channel named "${name}". The channels are: ${names.join(', ')}. Register one in a provider: app.notification().extend('${name}', () => channel).`,
            )
        }
        this.#channels.set(name, channel)
        return channel
    }

    /**
     * The job that delivers a queued notification, made once per notification as `notification:<identity>`: its
     * `name`, or the file and export discovery found it in. Null for one that is not queued.
     */
    queueable(notification: AnyNotification, identity: string): AnyJob | null {
        if (!isQueued(notification) || this.#jobs.has(notification)) return null
        const { definition } = notification
        const job = defineJob({
            name: `notification:${identity}`,
            ...(typeof definition.queue === 'string' ? { queue: definition.queue } : {}),
            ...(definition.connection === undefined ? {} : { connection: definition.connection }),
            ...(definition.tries === undefined ? {} : { tries: definition.tries }),
            ...(definition.backoff === undefined ? {} : { backoff: definition.backoff }),
            handle: async (payload: QueuedNotificationPayload) => {
                const recipient = await this.#restore(payload.recipient)
                // A row deleted since: nobody to deliver to.
                if (recipient === null) return
                await this.#deliver(notification, recipient, payload.channel, payload.data, payload.id)
            },
        })
        this.#jobs.set(notification, job)
        return job
    }

    fake(): NotificationFake {
        this.#fake = new NotificationFake((notification) => this.nameOf(notification))
        return this.#fake
    }

    /** The channels for a recipient, checked: each has a function on the notification and is a known channel. */
    #plan(notification: AnyNotification, recipient: unknown): Planned {
        const name = this.nameOf(notification)
        const definition = notification.definition as unknown as Record<string, unknown> & { via: unknown }
        let channels: unknown
        if (isOnDemand(recipient)) {
            channels = Object.keys(recipient.routes)
            for (const channel of channels as string[]) {
                if (channel === 'database') {
                    throw new MimarError(
                        'E_INVALID_NOTIFICATION',
                        "notify.route() cannot use the database channel: stored notifications belong to a model's row.",
                    )
                }
            }
        } else {
            channels =
                typeof definition.via === 'function' ? (definition.via as (recipient: unknown) => unknown)(recipient) : definition.via
            if (!Array.isArray(channels) || !channels.every((channel) => typeof channel === 'string')) {
                throw new MimarError(
                    'E_INVALID_NOTIFICATION',
                    `The via function of ${name} returns a list of channels, such as ['mail', 'database'].`,
                )
            }
        }
        const unique = [...new Set(channels as string[])]
        for (const channel of unique) {
            if (typeof definition[channel] !== 'function') {
                throw new MimarError(
                    'E_INVALID_NOTIFICATION',
                    isOnDemand(recipient)
                        ? `${name} has no ${channel} function, so notify.route() cannot send it through ${channel}.`
                        : `The via function of ${name} chose the channel "${channel}", but ${name} has no ${channel} function.`,
                )
            }
            this.channel(channel)
        }
        return { recipient, channels: unique }
    }

    /** Delivers one notification to one recipient through one channel, traced. */
    async #deliver(notification: AnyNotification, recipient: unknown, channel: string, data: unknown, id: string): Promise<void> {
        const make = (notification.definition as unknown as Record<string, (recipient: unknown, data: unknown) => unknown>)[channel]!
        const type = this.typeOf(notification)
        const deliver = async () => {
            const message = await make(recipient, data)
            await this.channel(channel).send(recipient, message, { id, channel, notification, type, data })
        }
        if (notificationSendChannel.hasSubscribers) {
            await notificationSendChannel.tracePromise(deliver, { notification: type, channel, recipient, id })
        } else {
            await deliver()
        }
    }

    /** What a queued delivery carries to find its recipient again. */
    #reference(notification: AnyNotification, recipient: unknown): QueuedNotificationPayload['recipient'] {
        if (isOnDemand(recipient)) return { routes: recipient.routes }
        if (modelOf(recipient) === null) {
            throw new MimarError(
                'E_NOT_NOTIFIABLE',
                `${this.nameOf(notification)} is queued, so its recipients are models' rows (sent by their key) or notify.route(). This recipient is neither.`,
            )
        }
        const { model, table, key } = recipientKey(recipient, `notify() with ${this.nameOf(notification)}`)
        if (!this.#options.models().includes(model)) {
            throw new MimarError(
                'E_NOT_NOTIFIABLE',
                `${this.nameOf(notification)} is queued, and the worker finds its recipients by their model, but ${model.name} is not registered. Put it in app/models/, or add it with app.add().`,
            )
        }
        return { model: table, key }
    }

    /** Reads a queued delivery's recipient: the row as it is now (null when it was deleted), or the routes. */
    async #restore(reference: QueuedNotificationPayload['recipient']): Promise<unknown> {
        if ('routes' in reference) return onDemand(reference.routes)
        const model = this.#options.models().find((each) => each.table === reference.model)
        if (model === undefined) {
            throw new MimarError(
                'E_NOT_NOTIFIABLE',
                `A queued notification is for a row of "${reference.model}", but no registered model has that table.`,
            )
        }
        return (model as unknown as { find(key: unknown): Promise<object | null> }).find(reference.key)
    }

    /** Sends one notification to each recipient. See the module comment for the order and the failures. */
    async send(recipients: readonly unknown[], message: NotificationMessage<unknown, unknown>): Promise<void> {
        if (!isNotificationMessage(message)) {
            throw new MimarError(
                'E_NOT_A_NOTIFICATION',
                'notify() takes a notification with its data: notify(user, InvoicePaid.with({ invoiceId })).',
            )
        }
        const { notification, data } = message
        const plans = recipients.map((recipient) => this.#plan(notification, recipient)).filter((plan) => plan.channels.length > 0)
        const queued = isQueued(notification)
        const name = this.nameOf(notification)

        if (this.#fake !== null) {
            for (const plan of plans) {
                if (queued) {
                    const payload = { recipient: this.#reference(notification, plan.recipient), data }
                    try {
                        encodePlainData(payload)
                    } catch (error) {
                        if (error instanceof NotPlainDataError) throw new JobPayloadError(`notification:${name}`, error)
                        throw error
                    }
                }
                this.#fake.notifications.push(new SentNotification(notification, plan.recipient, data, plan.channels, queued))
            }
            return
        }

        if (queued) {
            const job = this.#jobs.get(notification)
            if (job === undefined) {
                throw new MimarError(
                    'E_NOTIFICATION_NOT_QUEUEABLE',
                    `${name} cannot be queued: the application has not registered it. Export it from a file of app/notifications/, or give it a name and add it with app.add(): defineNotification({ name: 'invoices.paid', … }).`,
                )
            }
            const dispatches = plans.flatMap((plan) => {
                const recipient = this.#reference(notification, plan.recipient)
                const id = this.#id()
                return plan.channels.map((channel) => ({ id, channel, recipient, ...(data === undefined ? {} : { data }) }))
            })
            for (const payload of dispatches) await job.dispatch(payload)
            return
        }

        const failures: NotificationFailure[] = []
        let deliveries = 0
        for (const plan of plans) {
            const id = this.#id()
            for (const channel of plan.channels) {
                deliveries += 1
                try {
                    await this.#deliver(notification, plan.recipient, channel, data, id)
                } catch (error) {
                    failures.push({ recipient: plan.recipient, channel, error })
                }
            }
        }
        if (failures.length > 0) throw new NotificationError(name, failures, deliveries)
    }

    #id(): string {
        return ulid(this.#options.clock.now().epochMilliseconds)
    }
}

function manager(helper: string): NotificationManager {
    return currentApplication(helper).resolve(NotificationManager)
}

/** Sends notifications: `await notify(user, InvoicePaid.with({ invoiceId }))`. */
export interface Notify {
    /**
     * Sends to one recipient or each of a list, through the channels `via` chooses for each. Without `queue`, every
     * delivery is tried before this resolves, and the failures are thrown together as NotificationError.
     */
    <R, D>(recipients: NoInfer<R> | readonly NoInfer<R>[], message: NotificationMessage<R, D>): Promise<void>
    /**
     * Sends to someone who is not a model, through each channel given a route:
     * `notify.route({ mail: 'billing@customer.example' }, InvoicePaid.with(data))`. The notification's functions
     * receive an `OnDemand` recipient, so it declares one: `(recipient: User | OnDemand) => …`.
     */
    route<D>(routes: NotificationRoutes, message: NotificationMessage<OnDemand, D>): Promise<void>
    /** In tests: record notifications instead of delivering them. */
    fake(): NotificationFake
}

export const notify: Notify = Object.freeze(
    Object.assign(
        async <R, D>(recipients: R | readonly R[], message: NotificationMessage<R, D>): Promise<void> =>
            manager('notify()').send(
                Array.isArray(recipients) ? recipients : [recipients],
                message as NotificationMessage<unknown, unknown>,
            ),
        {
            route: async <D>(routes: NotificationRoutes, message: NotificationMessage<OnDemand, D>): Promise<void> =>
                manager('notify.route()').send([onDemand(routes)], message as NotificationMessage<unknown, unknown>),
            fake: (): NotificationFake => manager('notify.fake()').fake(),
        },
    ),
)
