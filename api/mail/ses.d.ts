import { type AwsCredentials } from '../aws/index.ts';
import type { MailerConfig } from '../config/index.ts';
import type { Frozen } from '../support/index.ts';
import type { BuiltMessage, MailTransport } from './transport.ts';
export interface SesOptions {
    readonly region: string;
    readonly credentials: AwsCredentials;
    /** SES_CONFIGURATION_SET: the configuration set whose rules (events, tracking) the message follows. */
    readonly configurationSet?: string | null;
    /** Default `https://email.<region>.amazonaws.com`. */
    readonly endpoint?: string;
}
export declare class SesTransport implements MailTransport {
    #private;
    constructor(options: SesOptions);
    /** What is wrong with an ses mailer's settings, or null. */
    static problem(name: string, options: Frozen<MailerConfig>): string | null;
    static fromConfig(name: string, options: Frozen<MailerConfig>): SesTransport;
    send(message: BuiltMessage): Promise<{
        id?: string;
    }>;
}
