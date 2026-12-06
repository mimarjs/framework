import type { MailerConfig } from '../config/index.ts';
import type { Frozen } from '../support/index.ts';
import type { MailAddress } from './address.ts';
import type { BuiltMessage, MailTransport } from './transport.ts';
export interface ResendOptions {
    readonly key: string;
    /** Default `https://api.resend.com`. */
    readonly endpoint?: string;
}
/** `"Ada Lovelace" <ada@example.com>`: a name with characters an address list gives meaning to is quoted. */
export declare function addressText(address: MailAddress): string;
/** Tags and metadata as name and value pairs: a tag is `{ name: tag, value: 'true' }`. */
export declare function tagPairs(message: BuiltMessage): {
    name: string;
    value: string;
}[];
export declare class ResendTransport implements MailTransport {
    #private;
    constructor(options: ResendOptions);
    /** What is wrong with a resend mailer's settings, or null. */
    static problem(name: string, options: Frozen<MailerConfig>): string | null;
    static fromConfig(name: string, options: Frozen<MailerConfig>): ResendTransport;
    send(message: BuiltMessage): Promise<{
        id?: string;
    }>;
}
