// Transports: what carries a built message. `log` (the default) writes it to the log and sends nothing; `array` keeps
// it in memory (the default in tests). Others are registered by name with `app.mail().extend(name, factory)`.
import type { MailConfig } from '../config/index.ts'
import { MimarError } from '../errors/index.ts'
import type { Frozen } from '../support/index.ts'
import { formatAddress, type MailAddress } from './address.ts'

/** A message ready for a transport: checked addresses, the subject, both parts. */
export interface BuiltMessage {
    /** The mailable's name, when it has one. */
    readonly mailable: string | null
    readonly from: MailAddress
    readonly replyTo: readonly MailAddress[]
    readonly to: readonly MailAddress[]
    readonly cc: readonly MailAddress[]
    readonly bcc: readonly MailAddress[]
    readonly subject: string
    readonly html: string
    readonly text: string
    readonly headers: Readonly<Record<string, string>>
    readonly tags: readonly string[]
    readonly metadata: Readonly<Record<string, string>>
}

/** Carries messages: `send` resolves once the message is accepted, with the provider's id when it gives one. */
export interface MailTransport {
    send(message: BuiltMessage): Promise<{ id?: string }>
}

/** What a transport factory receives. */
export interface MailTransportContext {
    /** The name the transport is registered under. */
    readonly name: string
    readonly config: Frozen<MailConfig>
}

/** Builds a transport: `app.mail().extend('postmark', (context) => new PostmarkTransport(…))`. */
export type MailTransportFactory = (context: MailTransportContext) => MailTransport

/** Thrown by `send` when the transport could not deliver. The cause is the transport's own error. */
export class MailTransportError extends MimarError {
    readonly mailer: string

    constructor(mailer: string, cause: unknown) {
        super(
            'E_MAIL_TRANSPORT',
            `The ${mailer} mail transport could not send the message: ${cause instanceof Error ? cause.message : String(cause)}`,
            { cause },
        )
        this.mailer = mailer
    }
}

/** Writes each message's recipients, subject and plain text to the log. Nothing leaves the machine. */
export class LogTransport implements MailTransport {
    readonly #write: (message: string, values: Record<string, unknown>) => void

    constructor(write: (message: string, values: Record<string, unknown>) => void) {
        this.#write = write
    }

    async send(message: BuiltMessage): Promise<{ id?: string }> {
        this.#write(`Mail "${message.subject}" to ${message.to.map(formatAddress).join(', ')}`, {
            from: formatAddress(message.from),
            to: message.to.map(formatAddress),
            ...(message.cc.length > 0 ? { cc: message.cc.map(formatAddress) } : {}),
            ...(message.bcc.length > 0 ? { bcc: message.bcc.map(formatAddress) } : {}),
            subject: message.subject,
            text: message.text,
        })
        return {}
    }
}

/** Keeps every message in memory, in order: `app.resolve(MailManager).transport('array').messages`. */
export class ArrayTransport implements MailTransport {
    readonly messages: BuiltMessage[] = []

    async send(message: BuiltMessage): Promise<{ id?: string }> {
        this.messages.push(message)
        return { id: String(this.messages.length) }
    }

    /** Forgets the messages kept so far. */
    flush(): void {
        this.messages.length = 0
    }
}
