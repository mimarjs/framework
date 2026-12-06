import type { DurationInput } from '../support/index.ts';
import { type Html } from '../view/index.ts';
import type { AddressInput, Recipients } from './address.ts';
import { type Attachment, type Embedded, type MailViewContext } from './attachment.ts';
/** What `defineMail` takes. `D` is the data `.with(data)` must give, from the view's parameter. */
export interface MailDefinition<D> {
    /** Names the mailable for messages and queued mail, so a moved or renamed file keeps its identity. */
    readonly name?: string;
    readonly subject: string | ((data: D) => string);
    /**
     * The HTML part: `(data) => mailLayout(html`…`)`. The second argument embeds images:
     * `(data, { embed }) => html`<img src="${embed.path('resources/images/logo.png')}" alt="">``.
     */
    readonly view: (data: D, message: MailViewContext) => Html;
    /** The plain-text part. Without it, the text is derived from the HTML. */
    readonly text?: (data: D) => string;
    /** Files to attach: `(data) => [attach.storage(`invoices/${data.invoiceId}.pdf`)]`. Read when the message is built. */
    readonly attachments?: (data: D) => readonly Attachment[];
    /** The sender, instead of MAIL_FROM_ADDRESS and MAIL_FROM_NAME. */
    readonly from?: AddressInput;
    readonly replyTo?: Recipients;
    /** Extra headers, for transports that send them. */
    readonly headers?: Readonly<Record<string, string>>;
    /** Tags and metadata, for transports that support them (Resend, SES). */
    readonly tags?: readonly string[];
    readonly metadata?: Readonly<Record<string, string>>;
    /** Queued mail: the queue and connection it goes to (default MAIL_QUEUE and MAIL_QUEUE_CONNECTION, else the queue's). */
    readonly queue?: string;
    readonly connection?: string;
    /** Queued mail: attempts in all (default 1), and the wait before each retry. */
    readonly tries?: number;
    readonly backoff?: DurationInput | readonly DurationInput[];
}
declare const mailData: unique symbol;
/** The arguments of `.with()`: the data, or nothing for a mailable whose view takes none. */
export type MailData<D> = unknown extends D ? [data?: D] : [data: D];
/** A mailable, as `defineMail` returns it. */
export interface Mail<D> {
    readonly name: string | null;
    readonly definition: MailDefinition<D>;
    /** A message with its data, to send: `mail.to(user).send(OrderShipped.with({ orderId }))`. */
    with(...data: MailData<D>): Mailable<D>;
    /** Type only: the data the mailable takes. */
    readonly [mailData]?: D;
}
/** A mailable with its data: what `send` takes. */
export interface Mailable<D> {
    readonly mail: Mail<D>;
    readonly data: D;
}
/** A rendered message: the subject and both parts. */
export interface RenderedMail {
    readonly subject: string;
    readonly html: string;
    readonly text: string;
}
/** A rendered message and the images its view embedded. */
export interface RenderedParts extends RenderedMail {
    readonly embedded: readonly Embedded[];
}
/**
 * Describes a message: `export const OrderShipped = defineMail({ subject: (data) => `Order #${data.orderId} has
 * shipped`, view: (data: { orderId: number }) => mailLayout(html`…`) })`. Mailables live in app/mail/.
 */
export declare function defineMail<D = unknown>(definition: MailDefinition<D>): Mail<D>;
export declare function isMail(value: unknown): value is Mail<unknown>;
export declare function isMailable(value: unknown): value is Mailable<unknown>;
/** Header values stay on one line, so data cannot add a header of its own. */
export declare function oneLine(text: string): string;
/** The subject and both parts of a message, without sending it: for previews and tests. */
export declare function renderMail<D>(mailable: Mailable<D>): RenderedMail;
/** The subject, both parts and the embedded images of a message. */
export declare function renderParts<D>(mailable: Mailable<D>): RenderedParts;
export {};
