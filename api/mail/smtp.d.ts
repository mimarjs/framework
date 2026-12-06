import type { MailerConfig } from '../config/index.ts';
import { MimarError } from '../errors/index.ts';
import type { Frozen } from '../support/index.ts';
import type { BuiltMessage, MailTransport } from './transport.ts';
export interface SmtpOptions {
    readonly host: string;
    readonly port: number;
    /** TLS from the start (smtps, usually port 465). Otherwise STARTTLS is used when the server offers it. */
    readonly secure: boolean;
    readonly username: string | null;
    readonly password: string | null;
    /** The name the client gives in EHLO. Default: the machine's name. */
    readonly localDomain: string | null;
    /** How long connecting, the greeting and each reply may take, in milliseconds. */
    readonly timeout: number;
    /** Where nodemailer is found: the application's folder. */
    readonly basePath: string;
}
/** Thrown when an smtp mailer cannot work: nodemailer is missing, or its settings are wrong. */
export declare class SmtpSetupError extends MimarError {
    constructor(message: string);
}
export declare class SmtpTransport implements MailTransport {
    #private;
    constructor(name: string, options: SmtpOptions);
    /** What is wrong with an smtp mailer's settings, or null: for the startup checks. */
    static problem(name: string, options: Frozen<MailerConfig>, basePath: string): string | null;
    /** The options of an smtp mailer: MAIL_URL, or MAIL_HOST, MAIL_PORT, MAIL_SCHEME and the rest. */
    static fromConfig(name: string, options: Frozen<MailerConfig>, basePath: string): SmtpTransport;
    send(message: BuiltMessage): Promise<{
        id?: string;
    }>;
    close(): Promise<void>;
}
