import { MimarError } from '../errors/index.ts';
import type { MailAddress } from './address.ts';
import type { BuiltMessage } from './transport.ts';
/** Thrown when a header or a file's type cannot be written safely. Nothing has been sent. */
export declare class MailHeaderError extends MimarError {
    constructor(message: string);
}
/** Headers a mailable cannot set: the message's own addresses, subject, dates and structure. */
export declare const reservedHeaders: readonly string[];
/** A header name: printable ASCII without a colon or a space (RFC 5322 field-name). */
export declare function isHeaderName(name: string): boolean;
/** A type such as `application/pdf`, optionally with a charset: anything else could write a header. */
export declare function isContentType(type: string): boolean;
/** An address with its domain in ASCII (`ada@xn--mnchen-3ya.de`). A local part beyond ASCII stays UTF-8 (SMTPUTF8). */
export declare function addressSpec(address: string): string;
/** `Ada Lovelace <ada@example.com>`, safe for a header. */
export declare function mailbox(address: MailAddress): string;
/**
 * The message as RFC 5322 bytes: `From`, `To`, `Cc` and the rest, never `Bcc` (the envelope carries those recipients).
 * The structure is the smallest that holds the parts: text/plain alone, multipart/alternative with the HTML part,
 * multipart/related around the HTML and its inline images, multipart/mixed around everything and the attachments.
 */
export declare function composeMime(message: BuiltMessage): Uint8Array;
