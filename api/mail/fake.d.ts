import { type AddressInput, type MailAddress } from './address.ts';
import type { Mail } from './mail.ts';
import type { BuiltMessage } from './transport.ts';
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
    /** Whether the message is addressed to `recipient` (an address, `{ address }` or a row with an email). */
    hasTo(recipient: AddressInput): boolean;
    hasCc(recipient: AddressInput): boolean;
    hasBcc(recipient: AddressInput): boolean;
    hasFrom(sender: AddressInput): boolean;
    hasReplyTo(recipient: AddressInput): boolean;
}
/** Captures messages instead of sending them, for one application. */
export declare class MailFake {
    #private;
    readonly messages: SentMail[];
    constructor(nameOf: (mail: Mail<unknown>) => string);
    /** The messages of `mail` (that match `predicate`), in the order they were sent. */
    sent<D>(mail: Mail<D>, predicate?: (message: SentMail<D>) => boolean): SentMail<D>[];
    /** Fails unless `mail` was sent (with a message that matches `predicate`). */
    assertSent<D>(mail: Mail<D>, predicate?: (message: SentMail<D>) => boolean): void;
    /** Fails unless `mail` was sent exactly `count` times. */
    assertSentTimes<D>(mail: Mail<D>, count: number): void;
    /** Fails when `mail` was sent (with a message that matches `predicate`). */
    assertNotSent<D>(mail: Mail<D>, predicate?: (message: SentMail<D>) => boolean): void;
    /** Fails when anything was sent. */
    assertNothingSent(): void;
}
