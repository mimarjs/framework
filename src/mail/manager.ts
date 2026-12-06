// Sending: `mail.to(user).cc(manager).send(OrderShipped.with(data))` checks the addresses, renders the message, reads
// its files and hands it to the mailer (MAIL_MAILER, or `mail.mailer(name)`). `queue()` and `later()` send it from a
// worker instead: each mailable the application registered has a job that carries its data and the checked addresses.
// MAIL_ALWAYS_TO redirects everything to one address. `mail.fake()` catches messages instead, for the test's application.
import { randomUUID } from 'node:crypto'
import diagnostics from 'node:diagnostics_channel'
import type { MailConfig, MailerConfig } from '../config/index.ts'
import { MimarError } from '../errors/index.ts'
import { type AnyJob, defineJob } from '../queue/index.ts'
import { currentApplication, refuseOutsideStep } from '../scope/index.ts'
import { type Clock, type DurationInput, type Frozen, formatList } from '../support/index.ts'
import { milliseconds } from '../time/index.ts'
import { checkAddress, checkRecipients, type MailAddress, type Recipients } from './address.ts'
import { type Attachment, readAttachment } from './attachment.ts'
import { FailoverTransport } from './failover.ts'
import { MailFake, QueuedMail, SentMail } from './fake.ts'
import { isMailable, type Mail, type Mailable, oneLine, type RenderedMail, renderMail, renderParts } from './mail.ts'
import { addressSpec } from './mime.ts'
import { ResendTransport } from './resend.ts'
import { SesTransport } from './ses.ts'
import { SmtpTransport } from './smtp.ts'
import {
    ArrayTransport,
    type BuiltMessage,
    LogTransport,
    type MailTransport,
    MailTransportError,
    type MailTransportFactory,
} from './transport.ts'

/** What the `mimar:mail.send` channel publishes for each message a transport sends. */
export interface MailSendEvent {
    readonly mailer: string
    readonly message: BuiltMessage
}

/** Traces every send: subscribe with `diagnostics.tracingChannel('mimar:mail.send')`. */
export const mailSendChannel = diagnostics.tracingChannel<MailSendEvent>('mimar:mail.send')

/** What a send returns: the provider's id when it gives one, and the message as it went. */
export interface SentMessage {
    readonly id: string | null
    readonly message: BuiltMessage
}

/** The recipients of a message, as `mail.to()`, `cc()` and `bcc()` collected them. */
export interface MailEnvelope {
    readonly to: readonly Recipients[]
    readonly cc: readonly Recipients[]
    readonly bcc: readonly Recipients[]
}

/** What a queued mailable's job carries: the mailer, the checked addresses and the mailable's data. */
interface QueuedMailPayload {
    readonly mailer: string | null
    readonly to: readonly MailAddress[]
    readonly cc: readonly MailAddress[]
    readonly bcc: readonly MailAddress[]
    readonly data?: unknown
}

export interface MailManagerOptions {
    readonly config: Frozen<MailConfig>
    /** Transports registered with `app.mail().extend()`. */
    readonly drivers: ReadonlyMap<string, MailTransportFactory>
    /** Writes the log transport's line. */
    readonly log: (message: string, values: Record<string, unknown>) => void
    /** The application's clock, for each message's date and for `later()`. */
    readonly clock: Clock
    /** The application's folder: relative attachment paths start there, and nodemailer is found from there. */
    readonly basePath: string
}

/** The built-in transports. */
const builtIn: readonly string[] = Object.freeze(['log', 'array', 'smtp', 'resend', 'ses', 'failover'])

/** A mailer's settings: its entry in `mailers`, or `{ transport: name }` for a transport named directly. */
function mailerOptions(config: Frozen<MailConfig>, name: string): Frozen<MailerConfig> {
    return config.mailers[name] ?? Object.freeze({ transport: name })
}

/** The mailers a failover mailer lists, or null when its `mailers` is not a list of names. */
function failoverList(options: Frozen<MailerConfig>): readonly string[] | null {
    const list = options.mailers
    return Array.isArray(list) && list.length > 0 && list.every((item) => typeof item === 'string' && item !== '') ? list : null
}

/** The application's mail: its transports, the mailables discovery found, the jobs of queued mail, and the fake. */
export class MailManager {
    readonly config: Frozen<MailConfig>
    readonly #drivers: ReadonlyMap<string, MailTransportFactory>
    readonly #log: (message: string, values: Record<string, unknown>) => void
    readonly #clock: Clock
    readonly #basePath: string
    readonly #transports = new Map<string, MailTransport>()
    readonly #names = new Map<object, string>()
    readonly #jobs = new Map<object, AnyJob>()
    #fake: MailFake | null = null

    constructor(options: MailManagerOptions) {
        this.config = options.config
        this.#drivers = options.drivers
        this.#log = options.log
        this.#clock = options.clock
        this.#basePath = options.basePath
    }

    /** Whether a mailer of this name exists: an entry of `mailers`, or a transport named directly. */
    static knows(name: string, config: Frozen<MailConfig>, drivers: ReadonlyMap<string, MailTransportFactory>): boolean {
        const transport = mailerOptions(config, name).transport
        return builtIn.includes(transport) || drivers.has(transport)
    }

    /** What is wrong with a mailer's settings (and those of the mailers it fails over to), for the startup checks. */
    static problems(
        name: string,
        config: Frozen<MailConfig>,
        drivers: ReadonlyMap<string, MailTransportFactory>,
        basePath: string,
    ): string[] {
        const options = mailerOptions(config, name)
        if (drivers.has(options.transport)) return []
        switch (options.transport) {
            case 'smtp':
                return [SmtpTransport.problem(name, options, basePath)].filter((problem) => problem !== null)
            case 'resend':
                return [ResendTransport.problem(name, options)].filter((problem) => problem !== null)
            case 'ses':
                return [SesTransport.problem(name, options)].filter((problem) => problem !== null)
            case 'failover': {
                const list = failoverList(options)
                if (list === null) {
                    return [
                        `The ${name} mailer fails over to no mailers. Set MAIL_FAILOVER to a list such as smtp,log, or mailers in its settings.`,
                    ]
                }
                return list.flatMap((member) => {
                    if (!MailManager.knows(member, config, drivers))
                        return [`The ${name} mailer fails over to "${member}", which is not a mailer.`]
                    if (mailerOptions(config, member).transport === 'failover') {
                        return [`The ${name} mailer fails over to ${member}, which is a failover mailer too. List the mailers themselves.`]
                    }
                    return MailManager.problems(member, config, drivers, basePath)
                })
            }
            default:
                return []
        }
    }

    /** Records where discovery found a mailable, for messages: `OrderShipped`. */
    discovered<D>(mail: Mail<D>, exportName: string): void {
        if (!this.#names.has(mail)) this.#names.set(mail, exportName)
    }

    /** How messages name a mailable: its `name`, else the export discovery found, else its subject. */
    nameOf<D>(mail: Mail<D>): string {
        const subject = mail.definition.subject
        return mail.name ?? this.#names.get(mail) ?? (typeof subject === 'string' ? `the mailable "${subject}"` : 'the mailable')
    }

    /** The transport of the mailer `name` (by default MAIL_MAILER), built on first use. */
    transport(name: 'array'): ArrayTransport
    transport(name: 'log'): LogTransport
    transport(name?: string): MailTransport
    transport(name: string = this.config.mailer): MailTransport {
        let transport = this.#transports.get(name)
        if (transport !== undefined) return transport
        const options = mailerOptions(this.config, name)
        const factory = this.#drivers.get(options.transport)
        if (factory !== undefined) transport = factory({ name, config: this.config, options })
        else if (options.transport === 'log') transport = new LogTransport(this.#log)
        else if (options.transport === 'array') transport = new ArrayTransport()
        else if (options.transport === 'smtp') transport = SmtpTransport.fromConfig(name, options, this.#basePath)
        else if (options.transport === 'resend') transport = ResendTransport.fromConfig(name, options)
        else if (options.transport === 'ses') transport = SesTransport.fromConfig(name, options)
        else if (options.transport === 'failover') {
            const list = failoverList(options)
            const nested = list?.find((member) => mailerOptions(this.config, member).transport === 'failover')
            if (list === null || nested !== undefined) {
                throw new MimarError(
                    'E_MAIL_CONFIG',
                    list === null
                        ? `The ${name} mailer fails over to no mailers. Set MAIL_FAILOVER to a list such as smtp,log, or mailers in its settings.`
                        : `The ${name} mailer fails over to ${nested}, which is a failover mailer too. List the mailers themselves.`,
                )
            }
            transport = new FailoverTransport(list.map((member) => ({ name: member, transport: () => this.transport(member) })))
        } else {
            const names = [...new Set([...Object.keys(this.config.mailers), ...this.#drivers.keys()])]
            throw new MimarError('E_UNKNOWN_MAILER', `There is no mailer named "${name}". The mailers are: ${formatList(names)}.`)
        }
        this.#transports.set(name, transport)
        return transport
    }

    /** Catches messages instead of sending or queuing them, for this application. */
    fake(): MailFake {
        this.#fake = new MailFake((mail) => this.nameOf(mail))
        return this.#fake
    }

    /**
     * The job that sends a queued mailable, made once per mailable as `mail:<identity>`: its `name`, or the file and
     * export discovery found it in. It goes where the mailable says, else MAIL_QUEUE_CONNECTION and MAIL_QUEUE.
     */
    queueable<D>(mail: Mail<D>, identity: string): AnyJob | null {
        if (this.#jobs.has(mail)) return null
        const { definition } = mail
        const queue = definition.queue ?? this.config.queue.name
        const connection = definition.connection ?? this.config.queue.connection
        const job = defineJob({
            name: `mail:${identity}`,
            ...(queue === null ? {} : { queue }),
            ...(connection === null ? {} : { connection }),
            ...(definition.tries === undefined ? {} : { tries: definition.tries }),
            ...(definition.backoff === undefined ? {} : { backoff: definition.backoff }),
            handle: async (payload: QueuedMailPayload) => {
                const mailable = (mail as Mail<unknown>).with(payload.data)
                await this.send(payload.mailer, { to: [payload.to], cc: [payload.cc], bcc: [payload.bcc] }, mailable)
            },
        })
        this.#jobs.set(mail, job)
        return job
    }

    #recipients(envelope: MailEnvelope): { to: MailAddress[]; cc: MailAddress[]; bcc: MailAddress[] } {
        const to = envelope.to.flatMap((item) => checkRecipients(item))
        const cc = envelope.cc.flatMap((item) => checkRecipients(item))
        const bcc = envelope.bcc.flatMap((item) => checkRecipients(item))
        if (to.length + cc.length + bcc.length === 0) {
            throw new MimarError('E_NO_RECIPIENTS', 'The message has no recipients. Give them with mail.to(user).')
        }
        return { to, cc, bcc }
    }

    /** Checks the addresses, renders the message and reads its files. */
    async #build<D>(envelope: MailEnvelope, mailable: Mailable<D>): Promise<BuiltMessage> {
        const { to, cc, bcc } = this.#recipients(envelope)
        const rendered = renderParts(mailable)
        const { definition } = mailable.mail
        const data = mailable.data as D
        const from = checkAddress(definition.from ?? this.config.from, definition.from === undefined ? 'MAIL_FROM_ADDRESS' : 'The sender')
        const listed: unknown = definition.attachments === undefined ? [] : definition.attachments(data)
        if (!Array.isArray(listed) || !listed.every((item) => typeof item === 'object' && item !== null && 'source' in item)) {
            throw new MimarError(
                'E_INVALID_MAIL',
                "A mailable's attachments function returns a list of attach.path(), attach.storage(), attach.data() or attach.url().",
            )
        }
        const attachments = await Promise.all([
            ...(listed as Attachment[]).map((attachment) => readAttachment(attachment, this.#basePath, null)),
            ...rendered.embedded.map((image) => readAttachment(image.attachment, this.#basePath, image.contentId)),
        ])
        return Object.freeze({
            id: `${randomUUID()}@${addressSpec(from.address).split('@').pop()}`,
            date: this.#clock.now(),
            mailable: mailable.mail.name,
            from,
            replyTo: definition.replyTo === undefined ? [] : checkRecipients(definition.replyTo, 'The reply-to address'),
            to,
            cc,
            bcc,
            subject: rendered.subject,
            html: rendered.html,
            text: rendered.text,
            headers: Object.freeze(
                Object.fromEntries(Object.entries(definition.headers ?? {}).map(([key, value]) => [oneLine(key), oneLine(value)])),
            ),
            tags: Object.freeze([...(definition.tags ?? [])]),
            metadata: Object.freeze({ ...definition.metadata }),
            attachments: Object.freeze(attachments),
        })
    }

    /** Builds and sends one message. Addresses are checked before anything else happens. */
    async send<D>(mailer: string | null, envelope: MailEnvelope, mailable: Mailable<D>): Promise<SentMessage> {
        refuseOutsideStep('sent mail')
        const name = mailer ?? this.config.mailer
        const message = await this.#build(envelope, mailable)
        if (this.#fake !== null) {
            this.#fake.messages.push(new SentMail(mailable.mail as Mail<unknown>, mailable.data, name, message))
            return { id: null, message }
        }
        const delivered = this.config.alwaysTo === null ? message : redirect(message, checkAddress(this.config.alwaysTo, 'MAIL_ALWAYS_TO'))
        const transport = this.transport(name)
        const deliver = async () => {
            try {
                return await transport.send(delivered)
            } catch (error) {
                throw new MailTransportError(name, error)
            }
        }
        const result = mailSendChannel.hasSubscribers
            ? await mailSendChannel.tracePromise(deliver, { mailer: name, message: delivered })
            : await deliver()
        return { id: result.id ?? null, message: delivered }
    }

    /**
     * Queues one message, sent by a worker no sooner than `delay` from now (or at that instant). Addresses are checked
     * now; the message is built on the worker. Inside a database transaction it is queued once the transaction commits.
     */
    async queue<D>(
        mailer: string | null,
        envelope: MailEnvelope,
        mailable: Mailable<D>,
        delay: DurationInput | Temporal.Instant | null,
    ): Promise<string | null> {
        refuseOutsideStep('queued mail')
        if (!isMailable(mailable)) {
            throw new MimarError('E_NOT_A_MAILABLE', 'Mail takes a mailable with its data: OrderShipped.with({ orderId }).')
        }
        const { to, cc, bcc } = this.#recipients(envelope)
        const wait =
            delay === null
                ? 0
                : delay instanceof Temporal.Instant
                  ? Math.max(0, delay.epochMilliseconds - this.#clock.now().epochMilliseconds)
                  : milliseconds(delay)
        if (this.#fake !== null) {
            const message = await this.#build(envelope, mailable)
            this.#fake.queuedMessages.push(
                new QueuedMail(mailable.mail as Mail<unknown>, mailable.data, mailer ?? this.config.mailer, message, wait),
            )
            return null
        }
        const job = this.#jobs.get(mailable.mail)
        if (job === undefined) {
            throw new MimarError(
                'E_MAIL_NOT_QUEUEABLE',
                `${this.nameOf(mailable.mail)} cannot be queued: the application has not registered it. Export it from a file of app/mail/, or give it a name and add it with app.add(): defineMail({ name: 'order-shipped', … }).`,
            )
        }
        const payload: QueuedMailPayload = { mailer, to, cc, bcc, ...(mailable.data === undefined ? {} : { data: mailable.data }) }
        const dispatch = job.dispatch(payload)
        if (wait > 0) dispatch.delay(Temporal.Duration.from({ milliseconds: wait }))
        return await dispatch
    }

    /** Closes the transports that hold connections (smtp's pool). */
    async close(): Promise<void> {
        const transports = [...this.#transports.values()]
        this.#transports.clear()
        await Promise.all(transports.map((transport) => transport.close?.()))
    }
}

/** MAIL_ALWAYS_TO: the message goes to that address alone. */
function redirect(message: BuiltMessage, to: MailAddress): BuiltMessage {
    return Object.freeze({ ...message, to: [to], cc: [], bcc: [] })
}

/** A message being addressed: `mail.to(user).cc(manager).send(…)`. Each call returns a new one. */
export class PendingMail {
    readonly #mailer: string | null
    readonly #to: readonly Recipients[]
    readonly #cc: readonly Recipients[]
    readonly #bcc: readonly Recipients[]

    constructor(mailer: string | null, to: readonly Recipients[] = [], cc: readonly Recipients[] = [], bcc: readonly Recipients[] = []) {
        this.#mailer = mailer
        this.#to = to
        this.#cc = cc
        this.#bcc = bcc
    }

    to(recipients: Recipients): PendingMail {
        return new PendingMail(this.#mailer, [...this.#to, recipients], this.#cc, this.#bcc)
    }
    cc(recipients: Recipients): PendingMail {
        return new PendingMail(this.#mailer, this.#to, [...this.#cc, recipients], this.#bcc)
    }
    bcc(recipients: Recipients): PendingMail {
        return new PendingMail(this.#mailer, this.#to, this.#cc, [...this.#bcc, recipients])
    }

    #envelope(): MailEnvelope {
        return { to: this.#to, cc: this.#cc, bcc: this.#bcc }
    }

    /**
     * Sends now, and resolves once the transport accepted the message. Throws InvalidAddressError before anything is
     * sent, and MailTransportError when the transport fails.
     */
    send<D>(mailable: Mailable<D>): Promise<SentMessage> {
        return manager('mail.send()').send(this.#mailer, this.#envelope(), mailable)
    }

    /**
     * Queues the message for a worker to send, with the mailable's retries, and gives the job's id. Its data must be
     * plain data, as a job's payload is. Inside a database transaction it is queued once the transaction commits.
     */
    queue<D>(mailable: Mailable<D>): Promise<string | null> {
        return manager('mail.queue()').queue(this.#mailer, this.#envelope(), mailable, null)
    }

    /** Queues the message to be sent no sooner than `delay` from now (`'10 minutes'`), or at an instant. */
    later<D>(delay: DurationInput | Temporal.Instant, mailable: Mailable<D>): Promise<string | null> {
        return manager('mail.later()').queue(this.#mailer, this.#envelope(), mailable, delay)
    }
}

function manager(helper: string): MailManager {
    return currentApplication(helper).resolve(MailManager)
}

/** Sends mail: `await mail.to(user).send(OrderShipped.with({ orderId }))`. */
export const mail = Object.freeze({
    /** Starts a message to one recipient or a list: an address, `{ address, name }`, or a row with an email. */
    to: (recipients: Recipients): PendingMail => new PendingMail(null, [recipients]),
    /** Sends through another mailer than MAIL_MAILER: `mail.mailer('ses').to(user).send(…)`. */
    mailer: (name: string): { to(recipients: Recipients): PendingMail } => ({
        to: (recipients: Recipients) => new PendingMail(name, [recipients]),
    }),
    /** The subject and both parts, without sending: for previews and tests. */
    render: <D>(mailable: Mailable<D>): RenderedMail => renderMail(mailable),
    /** In tests: catch messages instead of sending or queuing them. */
    fake: (): MailFake => manager('mail.fake()').fake(),
})
