import { type AddressInput, type MailAddress } from './address.ts';
import type { Mail } from './mail.ts';
import type { BuiltMessage, MailAttachment } from './transport.ts';
/** A message the fake caught: what the transport would have received, plus its mailable and data. */
export declare class SentMail<D = unknown> {
    readonly mail: Mail<D>;
    readonly data: D;
    /** The transport it would have gone through. */
    readonly mailer: string;
    readonly message: BuiltMessage;
    constructor(mail: Mail<D>, data: D, mailer: string, message: BuiltMessage);
    get subject(): string;
    get html(): string;
    get text(): string;
    get to(): readonly MailAddress[];
    get cc(): readonly MailAddress[];
    get bcc(): readonly MailAddress[];
    get from(): MailAddress;
    /** The attachments and inline images, read as they would have been sent. */
    get attachments(): readonly MailAttachment[];
    /** Whether the message attaches a file of this name (and type), not counting inline images. */
    hasAttachment(filename: string, contentType?: string): boolean;
    /** Whether the message is addressed to `recipient` (an address, `{ address }` or a row with an email). */
    hasTo(recipient: AddressInput): boolean;
    hasCc(recipient: AddressInput): boolean;
    hasBcc(recipient: AddressInput): boolean;
    hasFrom(sender: AddressInput): boolean;
    hasReplyTo(recipient: AddressInput): boolean;
}
/** A message the fake caught on its way to the queue, and how long it would have waited. */
export declare class QueuedMail<D = unknown> extends SentMail<D> {
    /** The delay `later()` gave, in milliseconds; 0 for `queue()`. */
    readonly delay: number;
    constructor(mail: Mail<D>, data: D, mailer: string, message: BuiltMessage, delay: number);
}
/** Captures messages instead of sending or queuing them, for one application. */
export declare class MailFake {
    #private;
    /** The messages sent with `send()`, in order. */
    readonly messages: SentMail[];
    /** The messages queued with `queue()` or `later()`, in order. */
    readonly queuedMessages: QueuedMail[];
    constructor(nameOf: (mail: Mail<unknown>) => string);
    /** The messages of `mail` (that match `predicate`), in the order they were sent. */
    sent<D>(mail: Mail<D>, predicate?: (message: SentMail<D>) => boolean): SentMail<D>[];
    /** The queued messages of `mail` (that match `predicate`), in the order they were queued. */
    queued<D>(mail: Mail<D>, predicate?: (message: QueuedMail<D>) => boolean): QueuedMail<D>[];
    /** Fails unless `mail` was sent (with a message that matches `predicate`). */
    assertSent<D>(mail: Mail<D>, predicate?: (message: SentMail<D>) => boolean): void;
    /** Fails unless `mail` was sent exactly `count` times. */
    assertSentTimes<D>(mail: Mail<D>, count: number): void;
    /** Fails unless `mail` was queued (with a message that matches `predicate`). */
    assertQueued<D>(mail: Mail<D>, predicate?: (message: QueuedMail<D>) => boolean): void;
    /** Fails unless `mail` was queued exactly `count` times. */
    assertQueuedTimes<D>(mail: Mail<D>, count: number): void;
    /** Fails when `mail` was queued (with a message that matches `predicate`). */
    assertNotQueued<D>(mail: Mail<D>, predicate?: (message: QueuedMail<D>) => boolean): void;
    /** Fails when anything was queued. */
    assertNothingQueued(): void;
    /** Fails when anything was sent or queued. */
    assertNothingOutgoing(): void;
    /** Fails when `mail` was sent (with a message that matches `predicate`). */
    assertNotSent<D>(mail: Mail<D>, predicate?: (message: SentMail<D>) => boolean): void;
    /** Fails when anything was sent. */
    assertNothingSent(): void;
}
