import type { BuiltMessage, MailAttachment, MailTransport } from '../../mail/index.ts';
/** A message as it arrived, read back by the harness. */
export interface DeliveredMail {
    /** The sender's address. */
    readonly from: string;
    /** The addresses the message names in To and Cc. */
    readonly to: readonly string[];
    readonly cc: readonly string[];
    /** The addresses that received it without being named in it. */
    readonly bcc: readonly string[];
    /** Display names by address, as the message gives them. */
    readonly names: Readonly<Record<string, string>>;
    readonly subject: string;
    readonly text: string;
    /** The HTML part, or '' when there is none. */
    readonly html: string;
    readonly attachments: readonly MailAttachment[];
}
export interface MailTransportHarness {
    readonly transport: MailTransport;
    /** Everything delivered since the harness was made, oldest first. */
    delivered(): Promise<readonly DeliveredMail[]>;
    /** Runs a send where the transport works, such as inside an application's scope for one that uses the HTTP client. */
    run?<T>(work: () => Promise<T>): Promise<T>;
    /** Releases what the harness holds, after each test. */
    close?(): Promise<void>;
}
export interface MailConformanceOptions {
    /** A harness whose service refuses every message, to check that `send` rejects. */
    readonly failing?: () => MailTransportHarness | Promise<MailTransportHarness>;
}
/** A message for the suite, with the fields a test does not set left plain. */
export declare function conformanceMessage(overrides?: Partial<BuiltMessage>): BuiltMessage;
/** Runs the mail transport conformance suite: `testMailTransport('postmark', () => ({ transport, delivered }))`. */
export declare function testMailTransport(name: string, setup: () => MailTransportHarness | Promise<MailTransportHarness>, options?: MailConformanceOptions): void;
