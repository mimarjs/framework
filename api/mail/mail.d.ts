import { type Html } from '../view/index.ts';
import type { AddressInput, Recipients } from './address.ts';
/** What `defineMail` takes. `D` is the data `.with(data)` must give, from the view's parameter. */
export interface MailDefinition<D> {
    /** Names the mailable for messages and queued mail, so a moved or renamed file keeps its identity. */
    readonly name?: string;
    readonly subject: string | ((data: D) => string);
    /** The HTML part: `(data) => mailLayout(html`…`)`. */
    readonly view: (data: D) => Html;
    /** The plain-text part. Without it, the text is derived from the HTML. */
    readonly text?: (data: D) => string;
    /** The sender, instead of MAIL_FROM_ADDRESS and MAIL_FROM_NAME. */
    readonly from?: AddressInput;
    readonly replyTo?: Recipients;
    /** Extra headers, for transports that send them. */
    readonly headers?: Readonly<Record<string, string>>;
    /** Tags and metadata, for transports that support them (Resend, SES). */
    readonly tags?: readonly string[];
    readonly metadata?: Readonly<Record<string, string>>;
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
export {};
