import type { MailConfig, MailerConfig } from '../config/index.ts';
import { MimarError } from '../errors/index.ts';
import type { Frozen } from '../support/index.ts';
import { type MailAddress } from './address.ts';
/** A file the message carries, read and ready to send. */
export interface MailAttachment {
    readonly filename: string;
    readonly contentType: string;
    readonly content: Uint8Array;
    /** An inline image's content id, which the HTML names as `cid:<contentId>`; null for an attachment. */
    readonly contentId: string | null;
}
/** A message ready for a transport: checked addresses, the subject, both parts, its files. */
export interface BuiltMessage {
    /** The Message-ID, without angle brackets: `<uuid>@<the sender's domain>`. */
    readonly id: string;
    /** When it was built, on the application's clock. */
    readonly date: Temporal.Instant;
    /** The mailable's name, when it has one. */
    readonly mailable: string | null;
    readonly from: MailAddress;
    readonly replyTo: readonly MailAddress[];
    readonly to: readonly MailAddress[];
    readonly cc: readonly MailAddress[];
    readonly bcc: readonly MailAddress[];
    readonly subject: string;
    readonly html: string;
    readonly text: string;
    readonly headers: Readonly<Record<string, string>>;
    readonly tags: readonly string[];
    readonly metadata: Readonly<Record<string, string>>;
    /** Attachments and inline images, in order. */
    readonly attachments: readonly MailAttachment[];
}
/**
 * Carries messages: `send` resolves once the message is accepted, with the provider's id when it gives one, and
 * rejects when it is not. `close`, when there is one, runs when the application stops.
 */
export interface MailTransport {
    send(message: BuiltMessage): Promise<{
        id?: string;
    }>;
    close?(): Promise<void>;
}
/** What a transport factory receives. */
export interface MailTransportContext {
    /** The mailer's name: MAIL_MAILER, or the name given to `mail.mailer()`. */
    readonly name: string;
    readonly config: Frozen<MailConfig>;
    /** The mailer's settings in `mailers`, or `{ transport: name }` for a mailer that has none. */
    readonly options: Frozen<MailerConfig>;
}
/** Builds a transport: `app.mail().extend('postmark', (context) => new PostmarkTransport(…))`. */
export type MailTransportFactory = (context: MailTransportContext) => MailTransport;
/** Thrown by `send` when the transport could not deliver. The cause is the transport's own error. */
export declare class MailTransportError extends MimarError {
    readonly mailer: string;
    constructor(mailer: string, cause: unknown);
}
/** Writes each message's recipients, subject and plain text to the log. Nothing leaves the machine. */
export declare class LogTransport implements MailTransport {
    #private;
    constructor(write: (message: string, values: Record<string, unknown>) => void);
    send(message: BuiltMessage): Promise<{
        id?: string;
    }>;
}
/** Keeps every message in memory, in order: `app.resolve(MailManager).transport('array').messages`. */
export declare class ArrayTransport implements MailTransport {
    readonly messages: BuiltMessage[];
    send(message: BuiltMessage): Promise<{
        id?: string;
    }>;
    /** Forgets the messages kept so far. */
    flush(): void;
}
