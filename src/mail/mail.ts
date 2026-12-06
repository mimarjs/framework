// Mailables: `defineMail({ subject, view })` describes a message once; `.with(data)` makes one to send. The view is an
// `html` template, so mail is escaped like any page; the plain-text part is the mailable's `text`, or derived from the
// HTML.
import { MimarError } from '../errors/index.ts'
import type { DurationInput } from '../support/index.ts'
import { type Html, isHtml } from '../view/index.ts'
import type { AddressInput, Recipients } from './address.ts'
import { type Attachment, type Embedded, embedder, type MailViewContext } from './attachment.ts'
import { isHeaderName, reservedHeaders } from './mime.ts'
import { htmlToText } from './text.ts'

/** What `defineMail` takes. `D` is the data `.with(data)` must give, from the view's parameter. */
export interface MailDefinition<D> {
    /** Names the mailable for messages and queued mail, so a moved or renamed file keeps its identity. */
    readonly name?: string
    readonly subject: string | ((data: D) => string)
    /**
     * The HTML part: `(data) => mailLayout(html`…`)`. The second argument embeds images:
     * `(data, { embed }) => html`<img src="${embed.path('resources/images/logo.png')}" alt="">``.
     */
    readonly view: (data: D, message: MailViewContext) => Html
    /** The plain-text part. Without it, the text is derived from the HTML. */
    readonly text?: (data: D) => string
    /** Files to attach: `(data) => [attach.storage(`invoices/${data.invoiceId}.pdf`)]`. Read when the message is built. */
    readonly attachments?: (data: D) => readonly Attachment[]
    /** The sender, instead of MAIL_FROM_ADDRESS and MAIL_FROM_NAME. */
    readonly from?: AddressInput
    readonly replyTo?: Recipients
    /** Extra headers, for transports that send them. */
    readonly headers?: Readonly<Record<string, string>>
    /** Tags and metadata, for transports that support them (Resend, SES). */
    readonly tags?: readonly string[]
    readonly metadata?: Readonly<Record<string, string>>
    /** Queued mail: the queue and connection it goes to (default MAIL_QUEUE and MAIL_QUEUE_CONNECTION, else the queue's). */
    readonly queue?: string
    readonly connection?: string
    /** Queued mail: attempts in all (default 1), and the wait before each retry. */
    readonly tries?: number
    readonly backoff?: DurationInput | readonly DurationInput[]
}

declare const mailData: unique symbol

/** The arguments of `.with()`: the data, or nothing for a mailable whose view takes none. */
export type MailData<D> = unknown extends D ? [data?: D] : [data: D]

/** A mailable, as `defineMail` returns it. */
export interface Mail<D> {
    readonly name: string | null
    readonly definition: MailDefinition<D>
    /** A message with its data, to send: `mail.to(user).send(OrderShipped.with({ orderId }))`. */
    with(...data: MailData<D>): Mailable<D>
    /** Type only: the data the mailable takes. */
    readonly [mailData]?: D
}

/** A mailable with its data: what `send` takes. */
export interface Mailable<D> {
    readonly mail: Mail<D>
    readonly data: D
}

/** A rendered message: the subject and both parts. */
export interface RenderedMail {
    readonly subject: string
    readonly html: string
    readonly text: string
}

/** A rendered message and the images its view embedded. */
export interface RenderedParts extends RenderedMail {
    readonly embedded: readonly Embedded[]
}

class MailImpl<D> implements Mail<D> {
    readonly name: string | null
    readonly definition: MailDefinition<D>

    constructor(definition: MailDefinition<D>) {
        this.name = definition.name ?? null
        this.definition = Object.freeze({ ...definition })
        Object.freeze(this)
    }

    with(...data: MailData<D>): Mailable<D> {
        return Object.freeze({ mail: this, data: data[0] as D })
    }
}

/**
 * Describes a message: `export const OrderShipped = defineMail({ subject: (data) => `Order #${data.orderId} has
 * shipped`, view: (data: { orderId: number }) => mailLayout(html`…`) })`. Mailables live in app/mail/.
 */
export function defineMail<D = unknown>(definition: MailDefinition<D>): Mail<D> {
    if (typeof definition !== 'object' || definition === null) {
        throw new MimarError(
            'E_INVALID_MAIL',
            'defineMail() takes the mailable: defineMail({ subject, view: (data) => mailLayout(html`…`) }).',
        )
    }
    if (typeof definition.view !== 'function') {
        throw new MimarError('E_INVALID_MAIL', 'defineMail() needs a view: a function from the data to html`…`.')
    }
    if (typeof definition.subject !== 'string' && typeof definition.subject !== 'function') {
        throw new MimarError('E_INVALID_MAIL', 'defineMail() needs a subject: a string, or a function from the data to one.')
    }
    if (definition.name !== undefined && (typeof definition.name !== 'string' || definition.name.trim() === '')) {
        throw new MimarError('E_INVALID_MAIL', 'defineMail(): name is the text that identifies the mailable, such as "order-shipped".')
    }
    if (definition.attachments !== undefined && typeof definition.attachments !== 'function') {
        throw new MimarError(
            'E_INVALID_MAIL',
            'defineMail(): attachments is a function from the data to a list: (data) => [attach.path(…)].',
        )
    }
    for (const name of Object.keys(definition.headers ?? {})) {
        if (!isHeaderName(name)) {
            throw new MimarError('E_INVALID_MAIL', `defineMail(): ${JSON.stringify(name)} is not a header name.`)
        }
        if (reservedHeaders.includes(name.toLowerCase())) {
            throw new MimarError(
                'E_INVALID_MAIL',
                `defineMail(): the header ${name} is the message's own. Set addresses with mail.to(), cc() and bcc(), the sender with from and replyTo, and the subject with subject.`,
            )
        }
    }
    if (definition.tries !== undefined && (!Number.isInteger(definition.tries) || definition.tries < 1)) {
        throw new MimarError('E_INVALID_MAIL', 'defineMail(): tries is the number of attempts in all, 1 or more.')
    }
    return new MailImpl(definition)
}

export function isMail(value: unknown): value is Mail<unknown> {
    return value instanceof MailImpl
}

export function isMailable(value: unknown): value is Mailable<unknown> {
    return typeof value === 'object' && value !== null && isMail((value as Mailable<unknown>).mail)
}

/** Header values stay on one line, so data cannot add a header of its own. */
export function oneLine(text: string): string {
    return text.replace(/[\r\n]+/g, ' ').trim()
}

/** The subject and both parts of a message, without sending it: for previews and tests. */
export function renderMail<D>(mailable: Mailable<D>): RenderedMail {
    const { subject, html, text } = renderParts(mailable)
    return Object.freeze({ subject, html, text })
}

/** The subject, both parts and the embedded images of a message. */
export function renderParts<D>(mailable: Mailable<D>): RenderedParts {
    if (!isMailable(mailable)) {
        throw new MimarError('E_NOT_A_MAILABLE', 'Mail takes a mailable with its data: OrderShipped.with({ orderId }).')
    }
    const { definition } = mailable.mail
    const data = mailable.data as D
    const subject = typeof definition.subject === 'function' ? definition.subject(data) : definition.subject
    if (typeof subject !== 'string') throw new MimarError('E_INVALID_MAIL', "A mailable's subject function returned no text.")
    const images = embedder()
    const view: unknown = definition.view(data, images.context)
    if (!isHtml(view)) {
        throw new MimarError('E_INVALID_MAIL', "A mailable's view returns markup made with html`…` (from mimarjs/view), not a string.")
    }
    const markup = view.toString()
    const text = definition.text === undefined ? htmlToText(markup) : definition.text(data)
    if (typeof text !== 'string') throw new MimarError('E_INVALID_MAIL', "A mailable's text function returned no text.")
    return Object.freeze({ subject: oneLine(subject), html: markup, text, embedded: Object.freeze([...images.embedded]) })
}
