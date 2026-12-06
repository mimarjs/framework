import diagnostics from 'node:diagnostics_channel';
import type { MailConfig } from '../config/index.ts';
import { type AnyJob } from '../queue/index.ts';
import { type Clock, type DurationInput, type Frozen } from '../support/index.ts';
import { type Recipients } from './address.ts';
import { MailFake } from './fake.ts';
import { type Mail, type Mailable, type RenderedMail } from './mail.ts';
import { ArrayTransport, type BuiltMessage, LogTransport, type MailTransport, type MailTransportFactory } from './transport.ts';
/** What the `mimar:mail.send` channel publishes for each message a transport sends. */
export interface MailSendEvent {
    readonly mailer: string;
    readonly message: BuiltMessage;
}
/** Traces every send: subscribe with `diagnostics.tracingChannel('mimar:mail.send')`. */
export declare const mailSendChannel: diagnostics.TracingChannel<MailSendEvent, MailSendEvent>;
/** What a send returns: the provider's id when it gives one, and the message as it went. */
export interface SentMessage {
    readonly id: string | null;
    readonly message: BuiltMessage;
}
/** The recipients of a message, as `mail.to()`, `cc()` and `bcc()` collected them. */
export interface MailEnvelope {
    readonly to: readonly Recipients[];
    readonly cc: readonly Recipients[];
    readonly bcc: readonly Recipients[];
}
export interface MailManagerOptions {
    readonly config: Frozen<MailConfig>;
    /** Transports registered with `app.mail().extend()`. */
    readonly drivers: ReadonlyMap<string, MailTransportFactory>;
    /** Writes the log transport's line. */
    readonly log: (message: string, values: Record<string, unknown>) => void;
    /** The application's clock, for each message's date and for `later()`. */
    readonly clock: Clock;
    /** The application's folder: relative attachment paths start there, and nodemailer is found from there. */
    readonly basePath: string;
}
/** The application's mail: its transports, the mailables discovery found, the jobs of queued mail, and the fake. */
export declare class MailManager {
    #private;
    readonly config: Frozen<MailConfig>;
    constructor(options: MailManagerOptions);
    /** Whether a mailer of this name exists: an entry of `mailers`, or a transport named directly. */
    static knows(name: string, config: Frozen<MailConfig>, drivers: ReadonlyMap<string, MailTransportFactory>): boolean;
    /** What is wrong with a mailer's settings (and those of the mailers it fails over to), for the startup checks. */
    static problems(name: string, config: Frozen<MailConfig>, drivers: ReadonlyMap<string, MailTransportFactory>, basePath: string): string[];
    /** Records where discovery found a mailable, for messages: `OrderShipped`. */
    discovered<D>(mail: Mail<D>, exportName: string): void;
    /** How messages name a mailable: its `name`, else the export discovery found, else its subject. */
    nameOf<D>(mail: Mail<D>): string;
    /** The transport of the mailer `name` (by default MAIL_MAILER), built on first use. */
    transport(name: 'array'): ArrayTransport;
    transport(name: 'log'): LogTransport;
    transport(name?: string): MailTransport;
    /** Catches messages instead of sending or queuing them, for this application. */
    fake(): MailFake;
    /**
     * The job that sends a queued mailable, made once per mailable as `mail:<identity>`: its `name`, or the file and
     * export discovery found it in. It goes where the mailable says, else MAIL_QUEUE_CONNECTION and MAIL_QUEUE.
     */
    queueable<D>(mail: Mail<D>, identity: string): AnyJob | null;
    /** Builds and sends one message. Addresses are checked before anything else happens. */
    send<D>(mailer: string | null, envelope: MailEnvelope, mailable: Mailable<D>): Promise<SentMessage>;
    /**
     * Queues one message, sent by a worker no sooner than `delay` from now (or at that instant). Addresses are checked
     * now; the message is built on the worker. Inside a database transaction it is queued once the transaction commits.
     */
    queue<D>(mailer: string | null, envelope: MailEnvelope, mailable: Mailable<D>, delay: DurationInput | Temporal.Instant | null): Promise<string | null>;
    /** Closes the transports that hold connections (smtp's pool). */
    close(): Promise<void>;
}
/** A message being addressed: `mail.to(user).cc(manager).send(…)`. Each call returns a new one. */
export declare class PendingMail {
    #private;
    constructor(mailer: string | null, to?: readonly Recipients[], cc?: readonly Recipients[], bcc?: readonly Recipients[]);
    to(recipients: Recipients): PendingMail;
    cc(recipients: Recipients): PendingMail;
    bcc(recipients: Recipients): PendingMail;
    /**
     * Sends now, and resolves once the transport accepted the message. Throws InvalidAddressError before anything is
     * sent, and MailTransportError when the transport fails.
     */
    send<D>(mailable: Mailable<D>): Promise<SentMessage>;
    /**
     * Queues the message for a worker to send, with the mailable's retries, and gives the job's id. Its data must be
     * plain data, as a job's payload is. Inside a database transaction it is queued once the transaction commits.
     */
    queue<D>(mailable: Mailable<D>): Promise<string | null>;
    /** Queues the message to be sent no sooner than `delay` from now (`'10 minutes'`), or at an instant. */
    later<D>(delay: DurationInput | Temporal.Instant, mailable: Mailable<D>): Promise<string | null>;
}
/** Sends mail: `await mail.to(user).send(OrderShipped.with({ orderId }))`. */
export declare const mail: Readonly<{
    /** Starts a message to one recipient or a list: an address, `{ address, name }`, or a row with an email. */
    to: (recipients: Recipients) => PendingMail;
    /** Sends through another mailer than MAIL_MAILER: `mail.mailer('ses').to(user).send(…)`. */
    mailer: (name: string) => {
        to(recipients: Recipients): PendingMail;
    };
    /** The subject and both parts, without sending: for previews and tests. */
    render: <D>(mailable: Mailable<D>) => RenderedMail;
    /** In tests: catch messages instead of sending or queuing them. */
    fake: () => MailFake;
}>;
