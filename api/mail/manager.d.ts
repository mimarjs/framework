import diagnostics from 'node:diagnostics_channel';
import type { MailConfig } from '../config/index.ts';
import { type Frozen } from '../support/index.ts';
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
export interface MailManagerOptions {
    readonly config: Frozen<MailConfig>;
    /** Transports registered with `app.mail().extend()`. */
    readonly drivers: ReadonlyMap<string, MailTransportFactory>;
    /** Writes the log transport's line. */
    readonly log: (message: string, values: Record<string, unknown>) => void;
}
/** The application's mail: its transports, the mailables discovery found, and the fake. */
export declare class MailManager {
    #private;
    readonly config: Frozen<MailConfig>;
    constructor(options: MailManagerOptions);
    /** Whether a transport of this name exists. */
    static knows(name: string, drivers: ReadonlyMap<string, MailTransportFactory>): boolean;
    /** Records where discovery found a mailable, for messages: `OrderShipped`. */
    discovered<D>(mail: Mail<D>, exportName: string): void;
    /** How messages name a mailable: its `name`, else the export discovery found, else its subject. */
    nameOf<D>(mail: Mail<D>): string;
    /** The transport named `name` (by default MAIL_MAILER), built on first use. */
    transport(name: 'array'): ArrayTransport;
    transport(name: 'log'): LogTransport;
    transport(name?: string): MailTransport;
    /** Catches messages instead of sending them, for this application. */
    fake(): MailFake;
    /** Builds and sends one message. Addresses are checked before anything else happens. */
    send<D>(mailer: string | null, envelope: {
        readonly to: readonly Recipients[];
        readonly cc: readonly Recipients[];
        readonly bcc: readonly Recipients[];
    }, mailable: Mailable<D>): Promise<SentMessage>;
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
}
/** Sends mail: `await mail.to(user).send(OrderShipped.with({ orderId }))`. */
export declare const mail: Readonly<{
    /** Starts a message to one recipient or a list: an address, `{ address, name }`, or a row with an email. */
    to: (recipients: Recipients) => PendingMail;
    /** Sends through another transport than MAIL_MAILER: `mail.mailer('array').to(user).send(…)`. */
    mailer: (name: string) => {
        to(recipients: Recipients): PendingMail;
    };
    /** The subject and both parts, without sending: for previews and tests. */
    render: <D>(mailable: Mailable<D>) => RenderedMail;
    /** In tests: catch messages instead of sending them. */
    fake: () => MailFake;
}>;
