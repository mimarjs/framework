// What `mail.fake()` returns: every message the application would have sent or queued, with its mailable and data,
// and assertions about them. Nothing reaches a transport or a queue while the fake is on.
import assert from 'node:assert/strict'
import { type AddressInput, checkAddress, formatAddress, type MailAddress } from './address.ts'
import type { Mail } from './mail.ts'
import type { BuiltMessage, MailAttachment } from './transport.ts'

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
    /** The attachments and inline images, read as they would have been sent. */
    get attachments(): readonly MailAttachment[] {
        return this.message.attachments
    }

    /** Whether the message attaches a file of this name (and type), not counting inline images. */
    hasAttachment(filename: string, contentType?: string): boolean {
        return this.message.attachments.some(
            (file) =>
                file.contentId === null && file.filename === filename && (contentType === undefined || file.contentType === contentType),
        )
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

/** A message the fake caught on its way to the queue, and how long it would have waited. */
export class QueuedMail<D = unknown> extends SentMail<D> {
    /** The delay `later()` gave, in milliseconds; 0 for `queue()`. */
    readonly delay: number

    constructor(mail: Mail<D>, data: D, mailer: string, message: BuiltMessage, delay: number) {
        super(mail, data, mailer, message)
        this.delay = delay
    }
}

const times = (count: number) => (count === 1 ? 'once' : `${count} times`)

/** Captures messages instead of sending or queuing them, for one application. */
export class MailFake {
    /** The messages sent with `send()`, in order. */
    readonly messages: SentMail[] = []
    /** The messages queued with `queue()` or `later()`, in order. */
    readonly queuedMessages: QueuedMail[] = []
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

    /** The queued messages of `mail` (that match `predicate`), in the order they were queued. */
    queued<D>(mail: Mail<D>, predicate?: (message: QueuedMail<D>) => boolean): QueuedMail<D>[] {
        return (this.queuedMessages as QueuedMail<D>[]).filter(
            (message) => message.mail === mail && (predicate === undefined || predicate(message)),
        )
    }

    #summary(list: readonly SentMail[] = this.messages, verb = 'Sent'): string {
        if (list.length === 0) return `Nothing was ${verb.toLowerCase()}.`
        const lines = list.map(
            (message) => `${this.#nameOf(message.mail as Mail<unknown>)} to ${message.to.map(formatAddress).join(', ') || '(no one)'}`,
        )
        return `${verb}: ${lines.join('; ')}.`
    }

    /** Fails unless `mail` was sent (with a message that matches `predicate`). */
    assertSent<D>(mail: Mail<D>, predicate?: (message: SentMail<D>) => boolean): void {
        if (this.sent(mail, predicate).length > 0) return
        const name = this.#nameOf(mail as Mail<unknown>)
        const some = this.sent(mail).length
        const queued = this.queued(mail).length
        assert.fail(
            predicate !== undefined && some > 0
                ? `${name} was sent ${times(some)}, but no message matched the check. ${this.#summary()}`
                : queued > 0
                  ? `Expected ${name} to be sent, but it was queued. Check queued mail with assertQueued().`
                  : `Expected ${name} to be sent, but it was not. ${this.#summary()}`,
        )
    }

    /** Fails unless `mail` was sent exactly `count` times. */
    assertSentTimes<D>(mail: Mail<D>, count: number): void {
        const sent = this.sent(mail).length
        if (sent !== count) {
            assert.fail(`Expected ${this.#nameOf(mail as Mail<unknown>)} to be sent ${times(count)}, but it was sent ${times(sent)}.`)
        }
    }

    /** Fails unless `mail` was queued (with a message that matches `predicate`). */
    assertQueued<D>(mail: Mail<D>, predicate?: (message: QueuedMail<D>) => boolean): void {
        if (this.queued(mail, predicate).length > 0) return
        const name = this.#nameOf(mail as Mail<unknown>)
        const some = this.queued(mail).length
        assert.fail(
            predicate !== undefined && some > 0
                ? `${name} was queued ${times(some)}, but no message matched the check. ${this.#summary(this.queuedMessages, 'Queued')}`
                : this.sent(mail).length > 0
                  ? `Expected ${name} to be queued, but it was sent at once. Check sent mail with assertSent().`
                  : `Expected ${name} to be queued, but it was not. ${this.#summary(this.queuedMessages, 'Queued')}`,
        )
    }

    /** Fails unless `mail` was queued exactly `count` times. */
    assertQueuedTimes<D>(mail: Mail<D>, count: number): void {
        const queued = this.queued(mail).length
        if (queued !== count) {
            assert.fail(`Expected ${this.#nameOf(mail as Mail<unknown>)} to be queued ${times(count)}, but it was queued ${times(queued)}.`)
        }
    }

    /** Fails when `mail` was queued (with a message that matches `predicate`). */
    assertNotQueued<D>(mail: Mail<D>, predicate?: (message: QueuedMail<D>) => boolean): void {
        const found = this.queued(mail, predicate)
        if (found.length > 0) {
            assert.fail(
                `Expected ${this.#nameOf(mail as Mail<unknown>)} not to be queued, but it was queued to ${found[0]!.to.map(formatAddress).join(', ')}.`,
            )
        }
    }

    /** Fails when anything was queued. */
    assertNothingQueued(): void {
        if (this.queuedMessages.length > 0) assert.fail(`Expected no mail to be queued. ${this.#summary(this.queuedMessages, 'Queued')}`)
    }

    /** Fails when anything was sent or queued. */
    assertNothingOutgoing(): void {
        this.assertNothingSent()
        this.assertNothingQueued()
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
