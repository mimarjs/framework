// Sending: `mail.to(user).cc(manager).send(OrderShipped.with(data))` checks the addresses, renders the message and
// hands it to the transport (MAIL_MAILER, or `mail.mailer(name)`). MAIL_ALWAYS_TO redirects everything to one address.
// `mail.fake()` catches messages instead, for the test's application.
import diagnostics from 'node:diagnostics_channel'
import type { MailConfig } from '../config/index.ts'
import { MimarError } from '../errors/index.ts'
import { currentApplication } from '../scope/index.ts'
import { type Frozen, formatList } from '../support/index.ts'
import { checkAddress, checkRecipients, type MailAddress, type Recipients } from './address.ts'
import { MailFake, SentMail } from './fake.ts'
import { type Mail, type Mailable, oneLine, type RenderedMail, renderMail } from './mail.ts'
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

export interface MailManagerOptions {
    readonly config: Frozen<MailConfig>
    /** Transports registered with `app.mail().extend()`. */
    readonly drivers: ReadonlyMap<string, MailTransportFactory>
    /** Writes the log transport's line. */
    readonly log: (message: string, values: Record<string, unknown>) => void
}

/** The built-in transports. */
const builtIn: readonly string[] = Object.freeze(['log', 'array'])

/** The application's mail: its transports, the mailables discovery found, and the fake. */
export class MailManager {
    readonly config: Frozen<MailConfig>
    readonly #drivers: ReadonlyMap<string, MailTransportFactory>
    readonly #log: (message: string, values: Record<string, unknown>) => void
    readonly #transports = new Map<string, MailTransport>()
    readonly #names = new Map<object, string>()
    #fake: MailFake | null = null

    constructor(options: MailManagerOptions) {
        this.config = options.config
        this.#drivers = options.drivers
        this.#log = options.log
    }

    /** Whether a transport of this name exists. */
    static knows(name: string, drivers: ReadonlyMap<string, MailTransportFactory>): boolean {
        return builtIn.includes(name) || drivers.has(name)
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

    /** The transport named `name` (by default MAIL_MAILER), built on first use. */
    transport(name: 'array'): ArrayTransport
    transport(name: 'log'): LogTransport
    transport(name?: string): MailTransport
    transport(name: string = this.config.mailer): MailTransport {
        let transport = this.#transports.get(name)
        if (transport !== undefined) return transport
        if (name === 'log') transport = new LogTransport(this.#log)
        else if (name === 'array') transport = new ArrayTransport()
        else {
            const factory = this.#drivers.get(name)
            if (factory === undefined) {
                throw new MimarError(
                    'E_UNKNOWN_MAILER',
                    `There is no mail transport named "${name}". The transports are: ${formatList([...builtIn, ...this.#drivers.keys()])}.`,
                )
            }
            transport = factory({ name, config: this.config })
        }
        this.#transports.set(name, transport)
        return transport
    }

    /** Catches messages instead of sending them, for this application. */
    fake(): MailFake {
        this.#fake = new MailFake((mail) => this.nameOf(mail))
        return this.#fake
    }

    /** Builds and sends one message. Addresses are checked before anything else happens. */
    async send<D>(
        mailer: string | null,
        envelope: { readonly to: readonly Recipients[]; readonly cc: readonly Recipients[]; readonly bcc: readonly Recipients[] },
        mailable: Mailable<D>,
    ): Promise<SentMessage> {
        const to = envelope.to.flatMap((item) => checkRecipients(item))
        const cc = envelope.cc.flatMap((item) => checkRecipients(item))
        const bcc = envelope.bcc.flatMap((item) => checkRecipients(item))
        if (to.length + cc.length + bcc.length === 0) {
            throw new MimarError('E_NO_RECIPIENTS', 'The message has no recipients. Give them with mail.to(user).')
        }
        const name = mailer ?? this.config.mailer
        const rendered: RenderedMail = renderMail(mailable)
        const { definition } = mailable.mail
        const message: BuiltMessage = Object.freeze({
            mailable: mailable.mail.name,
            from: checkAddress(definition.from ?? this.config.from, definition.from === undefined ? 'MAIL_FROM_ADDRESS' : 'The sender'),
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
        })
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

    /**
     * Sends now, and resolves once the transport accepted the message. Throws InvalidAddressError before anything is
     * sent, and MailTransportError when the transport fails.
     */
    send<D>(mailable: Mailable<D>): Promise<SentMessage> {
        return manager('mail.send()').send(this.#mailer, { to: this.#to, cc: this.#cc, bcc: this.#bcc }, mailable)
    }
}

function manager(helper: string): MailManager {
    return currentApplication(helper).resolve(MailManager)
}

/** Sends mail: `await mail.to(user).send(OrderShipped.with({ orderId }))`. */
export const mail = Object.freeze({
    /** Starts a message to one recipient or a list: an address, `{ address, name }`, or a row with an email. */
    to: (recipients: Recipients): PendingMail => new PendingMail(null, [recipients]),
    /** Sends through another transport than MAIL_MAILER: `mail.mailer('array').to(user).send(…)`. */
    mailer: (name: string): { to(recipients: Recipients): PendingMail } => ({
        to: (recipients: Recipients) => new PendingMail(name, [recipients]),
    }),
    /** The subject and both parts, without sending: for previews and tests. */
    render: <D>(mailable: Mailable<D>): RenderedMail => renderMail(mailable),
    /** In tests: catch messages instead of sending them. */
    fake: (): MailFake => manager('mail.fake()').fake(),
})
