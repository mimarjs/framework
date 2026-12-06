// The failover transport: tries its mailers in order (MAIL_FAILOVER, default smtp then log) and stops at the first
// that accepts the message. It fails only when every one failed, and then names each failure.
import type { BuiltMessage, MailTransport } from './transport.ts'

export interface FailoverMailer {
    readonly name: string
    /** The mailer's transport, built when first tried: a mailer that cannot be built counts as failed. */
    readonly transport: () => MailTransport
}

export class FailoverTransport implements MailTransport {
    readonly #mailers: readonly FailoverMailer[]

    constructor(mailers: readonly FailoverMailer[]) {
        this.#mailers = mailers
    }

    async send(message: BuiltMessage): Promise<{ id?: string }> {
        const failures: string[] = []
        for (const mailer of this.#mailers) {
            try {
                return await mailer.transport().send(message)
            } catch (error) {
                failures.push(`${mailer.name}: ${error instanceof Error ? error.message : String(error)}`)
            }
        }
        throw new Error(`every mailer failed. ${failures.join('; ')}`)
    }
}
