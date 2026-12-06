import type { BuiltMessage, MailTransport } from './transport.ts';
export interface FailoverMailer {
    readonly name: string;
    /** The mailer's transport, built when first tried: a mailer that cannot be built counts as failed. */
    readonly transport: () => MailTransport;
}
export declare class FailoverTransport implements MailTransport {
    #private;
    constructor(mailers: readonly FailoverMailer[]);
    send(message: BuiltMessage): Promise<{
        id?: string;
    }>;
}
