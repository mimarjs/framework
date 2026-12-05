// What `mail.fake()` returns: every message the application would have sent, with its mailable and data, and
// assertions about them. Nothing reaches a transport while the fake is on.
import assert from 'node:assert/strict'
import { type AddressInput, checkAddress, formatAddress, type MailAddress } from './address.ts'
import type { Mail } from './mail.ts'
import type { BuiltMessage } from './transport.ts'

function addressOf(input: AddressInput | MailAddress): string {
    return checkAddress(input).address.toLowerCase()
}

function includes(list: readonly MailAddress[], input: AddressInput): boolean {
    const wanted = addressOf(input)
    return list.some((item) => item.address.toLowerCase() === wanted)
}

/** A message the fake caught: what the transport would have received, plus its mailable and data. */
export class SentMail<D = unknown> {
    readonly mail: Mail<D>
    readonly data: D
    /** The transport it would have gone through. */
    readonly mailer: string
    readonly message: BuiltMessage

    constructor(mail: Mail<D>, data: D, mailer: string, message: BuiltMessage) {
        this.mail = mail
        this.data = data
        this.mailer = mailer
        this.message = message
    }

    get subject(): string {
        return this.message.subject
    }
    get html(): string {
        return this.message.html
    }
    get text(): string {
        return this.message.text
    }
    get to(): readonly MailAddress[] {
        return this.message.to
    }
    get cc(): readonly MailAddress[] {
        return this.message.cc
    }
    get bcc(): readonly MailAddress[] {
        return this.message.bcc
    }
    get from(): MailAddress {
        return this.message.from
    }

    /** Whether the message is addressed to `recipient` (an address, `{ address }` or a row with an email). */
    hasTo(recipient: AddressInput): boolean {
        return includes(this.message.to, recipient)
    }
    hasCc(recipient: AddressInput): boolean {
        return includes(this.message.cc, recipient)
    }
    hasBcc(recipient: AddressInput): boolean {
        return includes(this.message.bcc, recipient)
    }
    hasFrom(sender: AddressInput): boolean {
        return includes([this.message.from], sender)
    }
    hasReplyTo(recipient: AddressInput): boolean {
        return includes(this.message.replyTo, recipient)
    }
}

/** Captures messages instead of sending them, for one application. */
export class MailFake {
    readonly messages: SentMail[] = []
    readonly #nameOf: (mail: Mail<unknown>) => string

    constructor(nameOf: (mail: Mail<unknown>) => string) {
        this.#nameOf = nameOf
    }

    /** The messages of `mail` (that match `predicate`), in the order they were sent. */
    sent<D>(mail: Mail<D>, predicate?: (message: SentMail<D>) => boolean): SentMail<D>[] {
        return (this.messages as SentMail<D>[]).filter(
            (message) => message.mail === mail && (predicate === undefined || predicate(message)),
        )
    }

    #summary(): string {
        if (this.messages.length === 0) return 'Nothing was sent.'
        const lines = this.messages.map(
            (message) => `${this.#nameOf(message.mail as Mail<unknown>)} to ${message.to.map(formatAddress).join(', ') || '(no one)'}`,
        )
        return `Sent: ${lines.join('; ')}.`
    }

    /** Fails unless `mail` was sent (with a message that matches `predicate`). */
    assertSent<D>(mail: Mail<D>, predicate?: (message: SentMail<D>) => boolean): void {
        if (this.sent(mail, predicate).length > 0) return
        const name = this.#nameOf(mail as Mail<unknown>)
        const some = this.sent(mail).length
        assert.fail(
            predicate !== undefined && some > 0
                ? `${name} was sent ${some === 1 ? 'once' : `${some} times`}, but no message matched the check. ${this.#summary()}`
                : `Expected ${name} to be sent, but it was not. ${this.#summary()}`,
        )
    }

    /** Fails unless `mail` was sent exactly `count` times. */
    assertSentTimes<D>(mail: Mail<D>, count: number): void {
        const sent = this.sent(mail).length
        if (sent !== count) {
            const times = (n: number) => (n === 1 ? 'once' : `${n} times`)
            assert.fail(`Expected ${this.#nameOf(mail as Mail<unknown>)} to be sent ${times(count)}, but it was sent ${times(sent)}.`)
        }
    }

    /** Fails when `mail` was sent (with a message that matches `predicate`). */
    assertNotSent<D>(mail: Mail<D>, predicate?: (message: SentMail<D>) => boolean): void {
        const found = this.sent(mail, predicate)
        if (found.length > 0) {
            assert.fail(
                `Expected ${this.#nameOf(mail as Mail<unknown>)} not to be sent, but it was sent to ${found[0]!.to.map(formatAddress).join(', ')}.`,
            )
        }
    }

    /** Fails when anything was sent. */
    assertNothingSent(): void {
        if (this.messages.length > 0) assert.fail(`Expected no mail to be sent. ${this.#summary()}`)
    }
}
