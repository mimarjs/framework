// The mail transport conformance suite: every transport, built-in or custom, delivers the same messages the same way.
// The harness says what arrived: a transport that sends raw MIME is read back with a MIME parser of the caller's
// choosing, one that sends fields (an HTTP API) from the fields it sent.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { describe, test } from 'node:test'
import type { BuiltMessage, MailAddress, MailAttachment, MailTransport } from '../../mail/index.ts'

/** A message as it arrived, read back by the harness. */
export interface DeliveredMail {
    /** The sender's address. */
    readonly from: string
    /** The addresses the message names in To and Cc. */
    readonly to: readonly string[]
    readonly cc: readonly string[]
    /** The addresses that received it without being named in it. */
    readonly bcc: readonly string[]
    /** Display names by address, as the message gives them. */
    readonly names: Readonly<Record<string, string>>
    readonly subject: string
    readonly text: string
    /** The HTML part, or '' when there is none. */
    readonly html: string
    readonly attachments: readonly MailAttachment[]
}

export interface MailTransportHarness {
    readonly transport: MailTransport
    /** Everything delivered since the harness was made, oldest first. */
    delivered(): Promise<readonly DeliveredMail[]>
    /** Runs a send where the transport works, such as inside an application's scope for one that uses the HTTP client. */
    run?<T>(work: () => Promise<T>): Promise<T>
    /** Releases what the harness holds, after each test. */
    close?(): Promise<void>
}

export interface MailConformanceOptions {
    /** A harness whose service refuses every message, to check that `send` rejects. */
    readonly failing?: () => MailTransportHarness | Promise<MailTransportHarness>
}

function address(address: string, name: string | null = null): MailAddress {
    return Object.freeze({ address, name })
}

/** A message for the suite, with the fields a test does not set left plain. */
export function conformanceMessage(overrides: Partial<BuiltMessage> = {}): BuiltMessage {
    return Object.freeze({
        id: `${randomUUID()}@example.com`,
        date: Temporal.Now.instant(),
        mailable: null,
        from: address('shop@example.com', 'The Shop'),
        replyTo: [],
        to: [address('ada@example.com', 'Ada Lovelace')],
        cc: [],
        bcc: [],
        subject: 'Your order has shipped',
        html: '<p>Your order is on its way.</p>',
        text: 'Your order is on its way.',
        headers: {},
        tags: [],
        metadata: {},
        attachments: [],
        ...overrides,
    })
}

const bytes = (text: string) => new TextEncoder().encode(text)
const sorted = (list: readonly string[]) => [...list].map((item) => item.toLowerCase()).sort()

/** Runs the mail transport conformance suite: `testMailTransport('postmark', () => ({ transport, delivered }))`. */
export function testMailTransport(
    name: string,
    setup: () => MailTransportHarness | Promise<MailTransportHarness>,
    options: MailConformanceOptions = {},
): void {
    describe(`mail transport: ${name}`, () => {
        async function deliver(message: BuiltMessage): Promise<{ result: { id?: string }; delivered: DeliveredMail }> {
            const harness = await setup()
            try {
                const run = harness.run ?? (<T>(work: () => Promise<T>) => work())
                const result = await run(() => harness.transport.send(message))
                const delivered = await harness.delivered()
                assert.equal(delivered.length, 1, 'one message arrives')
                return { result, delivered: delivered[0]! }
            } finally {
                await harness.close?.()
            }
        }

        test('a message arrives with its sender, recipients, subject and both parts', async () => {
            const message = conformanceMessage({
                to: [address('ada@example.com', 'Ada Lovelace'), address('grace@example.com')],
                cc: [address('charles@example.com', 'Charles Babbage')],
                html: '<h1>Shipped</h1><p>Order <strong>#7</strong> is on its way.</p>',
                text: 'Shipped\n\nOrder #7 is on its way.',
            })
            const { result, delivered } = await deliver(message)
            assert.ok(result.id === undefined || typeof result.id === 'string', 'send resolves with the id, if any')
            assert.equal(delivered.from.toLowerCase(), 'shop@example.com')
            assert.deepEqual(sorted(delivered.to), ['ada@example.com', 'grace@example.com'])
            assert.deepEqual(sorted(delivered.cc), ['charles@example.com'])
            assert.deepEqual(delivered.bcc, [])
            assert.equal(delivered.names['ada@example.com'], 'Ada Lovelace')
            assert.equal(delivered.subject, 'Your order has shipped')
            assert.match(delivered.html, /Order <strong>#7<\/strong> is on its way\./)
            assert.equal(delivered.text.trim(), 'Shipped\n\nOrder #7 is on its way.')
        })

        test('bcc recipients receive the message without being named in it', async () => {
            const { delivered } = await deliver(
                conformanceMessage({ bcc: [address('audit@example.com'), address('archive@example.com', 'Archive')] }),
            )
            assert.deepEqual(sorted(delivered.bcc), ['archive@example.com', 'audit@example.com'])
            assert.deepEqual(sorted(delivered.to), ['ada@example.com'])
            assert.deepEqual(delivered.cc, [])
        })

        test('a subject, names and text beyond ASCII, and long lines, arrive as written', async () => {
            const long = `${'word '.repeat(300)}end`
            const subject = 'Grüße — Bestellung #7 ✓ 注文が発送されました, and a subject long enough to be folded over several lines'
            const { delivered } = await deliver(
                conformanceMessage({
                    from: address('shop@example.com', 'Ünal & Söhne, "Fine" Goods'),
                    to: [address('zoe@example.com', 'Zoë Ünal')],
                    subject,
                    html: `<p dir="rtl">طلبك في الطريق</p><p>${long}</p>`,
                    text: `Ваш заказ в пути 🚚\n.a line that starts with a dot\nFrom the start of a line\n${long}`,
                }),
            )
            assert.equal(delivered.subject, subject)
            assert.equal(delivered.names['zoe@example.com'], 'Zoë Ünal')
            assert.equal(delivered.names['shop@example.com'], 'Ünal & Söhne, "Fine" Goods')
            assert.match(delivered.html, /طلبك في الطريق/)
            assert.ok(delivered.html.includes(long), 'a long HTML line arrives whole')
            assert.equal(delivered.text.trim(), `Ваш заказ в пути 🚚\n.a line that starts with a dot\nFrom the start of a line\n${long}`)
        })

        test('attachments and inline images arrive with their names, types and bytes', async () => {
            const binary = new Uint8Array(256).map((_, index) => index)
            const logo = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
            const { delivered } = await deliver(
                conformanceMessage({
                    html: '<p><img src="cid:logo-1@mimar" alt="Logo"></p><p>Your invoice is attached.</p>',
                    attachments: [
                        { filename: 'invoice 2026-12.pdf', contentType: 'application/pdf', content: binary, contentId: null },
                        { filename: 'résumé.txt', contentType: 'text/plain', content: bytes('Ünïcödé'), contentId: null },
                        { filename: 'logo.png', contentType: 'image/png', content: logo, contentId: 'logo-1@mimar' },
                    ],
                }),
            )
            const byName = new Map(delivered.attachments.map((file) => [file.filename, file]))
            assert.deepEqual([...byName.keys()].sort(), ['invoice 2026-12.pdf', 'logo.png', 'résumé.txt'])
            assert.equal(byName.get('invoice 2026-12.pdf')!.contentType, 'application/pdf')
            assert.deepEqual([...byName.get('invoice 2026-12.pdf')!.content], [...binary])
            assert.equal(new TextDecoder().decode(byName.get('résumé.txt')!.content), 'Ünïcödé')
            assert.equal(byName.get('invoice 2026-12.pdf')!.contentId, null)
            assert.equal(byName.get('logo.png')!.contentId, 'logo-1@mimar')
            assert.equal(byName.get('logo.png')!.contentType, 'image/png')
            assert.deepEqual([...byName.get('logo.png')!.content], [...logo])
        })

        test('a message without HTML arrives as text alone', async () => {
            const { delivered } = await deliver(conformanceMessage({ html: '', text: 'Plain text only.' }))
            assert.equal(delivered.html, '')
            assert.equal(delivered.text.trim(), 'Plain text only.')
        })

        if (options.failing !== undefined) {
            const failing = options.failing
            test('a message the service refuses rejects send()', async () => {
                const harness = await failing()
                try {
                    const run = harness.run ?? (<T>(work: () => Promise<T>) => work())
                    await assert.rejects(run(() => harness.transport.send(conformanceMessage())))
                } finally {
                    await harness.close?.()
                }
            })
        }
    })
}
