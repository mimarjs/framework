// Sending through an application: the fake and its assertions, the array and log transports, custom transports,
// MAIL_ALWAYS_TO, tracing, the startup checks and the discovery of app/mail.
import assert from 'node:assert/strict'
import diagnostics from 'node:diagnostics_channel'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { Application, StartupError } from 'mimarjs'
import { generateKey } from 'mimarjs/crypt'
import { log } from 'mimarjs/log'
import { type BuiltMessage, defineMail, type MailSendEvent, MailManager, type MailTransport, mail, mailLayout } from 'mimarjs/mail'
import { createTestApp, type TestApplication, type TestOverrides } from 'mimarjs/testing'
import { html } from 'mimarjs/view'
import { OrderShipped } from '../fixtures/mail-app/app/mail/order-shipped.ts'
import { Welcome } from '../fixtures/mail-app/app/mail/welcome.ts'

const basePath = join(import.meta.dirname, '..', 'fixtures', 'mail-app')
const ada = { id: 1, email: 'ada@example.com', name: 'Ada Lovelace' }

async function withApp(overrides: TestOverrides, body: (app: TestApplication) => Promise<void>): Promise<void> {
    const app = await createTestApp(Application.configure({ basePath }).create(), {
        ...overrides,
        env: { LOG_CHANNEL: 'null', MAIL_FROM_ADDRESS: 'shop@example.com', MAIL_FROM_NAME: 'The Shop', ...overrides.env },
    })
    try {
        await app.app.scope(() => body(app), 'test')
    } finally {
        await app.app.close()
    }
}

class Recording implements MailTransport {
    readonly messages: BuiltMessage[] = []
    async send(message: BuiltMessage) {
        this.messages.push(message)
        return { id: `msg-${this.messages.length}` }
    }
}

describe('mail.fake()', () => {
    test('catches messages with their mailable and data, and nothing reaches a transport', async () => {
        await withApp({}, async (app) => {
            const fake = mail.fake()
            const sent = await mail
                .to(ada)
                .cc('manager@example.com')
                .send(OrderShipped.with({ orderId: 7 }))
            assert.equal(sent.id, null)
            await mail.to('grace@example.com').send(Welcome.with())

            fake.assertSent(OrderShipped)
            fake.assertSent(OrderShipped, (message) => message.data.orderId === 7 && message.hasTo('ADA@example.com'))
            fake.assertSentTimes(OrderShipped, 1)
            fake.assertSentTimes(Welcome, 1)
            fake.assertNotSent(OrderShipped, (message) => message.hasTo('grace@example.com'))

            const [message] = fake.sent(OrderShipped)
            assert.ok(message !== undefined)
            assert.equal(message.subject, 'Order #7 has shipped')
            assert.match(message.html, /<strong>#7<\/strong>/)
            assert.match(message.text, /^Track order \(https:\/\/shop\.example\.com\/orders\/7\)$/m)
            assert.deepEqual(message.to, [{ address: 'ada@example.com', name: 'Ada Lovelace' }])
            assert.ok(message.hasCc('manager@example.com'))
            assert.ok(message.hasFrom('shop@example.com'))
            assert.equal(message.from.name, 'The Shop')
            assert.equal(message.mailer, 'array')
            assert.equal(app.resolve(MailManager).transport('array').messages.length, 0)
        })
    })

    test('a failed assertion names the mailable and says what was sent', async () => {
        await withApp({}, async () => {
            const fake = mail.fake()
            assert.throws(() => fake.assertSent(Welcome), { message: 'Expected welcome to be sent, but it was not. Nothing was sent.' })
            fake.assertNothingSent()
            await mail.to(ada).send(OrderShipped.with({ orderId: 3 }))
            assert.throws(() => fake.assertSent(Welcome), {
                message: 'Expected welcome to be sent, but it was not. Sent: OrderShipped to Ada Lovelace <ada@example.com>.',
            })
            assert.throws(() => fake.assertSent(OrderShipped, (message) => message.data.orderId === 4), {
                message:
                    'OrderShipped was sent once, but no message matched the check. Sent: OrderShipped to Ada Lovelace <ada@example.com>.',
            })
            assert.throws(() => fake.assertSentTimes(OrderShipped, 2), {
                message: 'Expected OrderShipped to be sent 2 times, but it was sent once.',
            })
            assert.throws(() => fake.assertNotSent(OrderShipped), {
                message: 'Expected OrderShipped not to be sent, but it was sent to Ada Lovelace <ada@example.com>.',
            })
            assert.throws(() => fake.assertNothingSent(), { message: /^Expected no mail to be sent\. Sent: OrderShipped to/ })
        })
    })

    test('a mailable discovery did not see is named by its subject', async () => {
        const Inline = defineMail({ subject: 'Inline', view: () => html`<p>Hi</p>` })
        await withApp({}, async () => {
            const fake = mail.fake()
            assert.throws(() => fake.assertSent(Inline), { message: /^Expected the mailable "Inline" to be sent/ })
        })
    })
})

describe('transports', () => {
    test('in tests MAIL_MAILER is array: messages are kept in memory, from MAIL_FROM_ADDRESS', async () => {
        await withApp({}, async (app) => {
            const sent = await mail.to([ada, 'grace@example.com']).bcc('audit@example.com').send(Welcome.with())
            assert.equal(sent.id, '1')
            const transport = app.resolve(MailManager).transport('array')
            assert.equal(transport.messages.length, 1)
            const [message] = transport.messages
            assert.equal(message?.mailable, 'welcome')
            assert.deepEqual(message?.from, { address: 'shop@example.com', name: 'The Shop' })
            assert.deepEqual(
                message?.to.map((address) => address.address),
                ['ada@example.com', 'grace@example.com'],
            )
            assert.deepEqual(message?.bcc, [{ address: 'audit@example.com', name: null }])
            assert.ok(Object.isFrozen(message))
            transport.flush()
            assert.equal(transport.messages.length, 0)
        })
    })

    test('the log transport writes the recipients, the subject and the plain text', async () => {
        await withApp({ env: { MAIL_MAILER: 'log' } }, async () => {
            const logged = log.fake()
            await mail.to(ada).send(OrderShipped.with({ orderId: 9 }))
            logged.assertLogged('info', 'Mail "Order #9 has shipped" to Ada Lovelace <ada@example.com>')
            logged.assertLogged(
                'info',
                (record) =>
                    record.context.from === 'The Shop <shop@example.com>' &&
                    typeof record.context.text === 'string' &&
                    record.context.text.includes('Order #9 is on its way.'),
            )
        })
    })

    test('app.mail().extend() adds a transport, and mail.mailer() picks one per message', async () => {
        const recording = new Recording()
        const contexts: string[] = []
        const register = (app: Parameters<NonNullable<TestOverrides['register']>>[0]) =>
            app.mail().extend('recording', (context) => {
                contexts.push(`${context.name} ${context.config.from.address}`)
                return recording
            })
        await withApp({ env: { MAIL_MAILER: 'recording' }, register }, async (app) => {
            const sent = await mail.to(ada).send(Welcome.with())
            assert.equal(sent.id, 'msg-1')
            await mail.to(ada).send(Welcome.with())
            await mail
                .mailer('array')
                .to(ada)
                .send(OrderShipped.with({ orderId: 1 }))
            assert.equal(recording.messages.length, 2)
            assert.deepEqual(contexts, ['recording shop@example.com'])
            assert.equal(app.resolve(MailManager).transport('array').messages.length, 1)
            await assert.rejects(mail.mailer('postmark').to(ada).send(Welcome.with()), {
                code: 'E_UNKNOWN_MAILER',
                message: 'There is no mailer named "postmark". The mailers are: smtp, resend, ses, failover, log, array and recording.',
            })
        })
    })

    test('a transport failure is a MailTransportError with the cause', async () => {
        const cause = new Error('connection refused')
        const register = (app: Parameters<NonNullable<TestOverrides['register']>>[0]) =>
            app.mail().extend('broken', () => ({
                send: async () => {
                    throw cause
                },
            }))
        await withApp({ env: { MAIL_MAILER: 'broken' }, register }, async () => {
            await assert.rejects(mail.to(ada).send(Welcome.with()), (error: unknown) => {
                assert.equal((error as { code?: string }).code, 'E_MAIL_TRANSPORT')
                assert.equal((error as Error).message, 'The broken mail transport could not send the message: connection refused')
                assert.equal((error as Error).cause, cause)
                return true
            })
        })
    })

    test('MAIL_ALWAYS_TO sends every message to one address and drops cc and bcc', async () => {
        await withApp({ env: { MAIL_ALWAYS_TO: 'dev@example.com' } }, async (app) => {
            const sent = await mail.to(ada).cc('manager@example.com').bcc('audit@example.com').send(Welcome.with())
            assert.deepEqual(sent.message.to, [{ address: 'dev@example.com', name: null }])
            assert.deepEqual([sent.message.cc, sent.message.bcc], [[], []])
            assert.deepEqual(app.resolve(MailManager).transport('array').messages[0]?.to, [{ address: 'dev@example.com', name: null }])
        })
    })

    test('addresses are checked before anything is sent', async () => {
        await withApp({}, async (app) => {
            await assert.rejects(mail.to('not an address').send(Welcome.with()), { code: 'E_INVALID_ADDRESS' })
            await assert.rejects(
                mail
                    .to(ada)
                    .cc([{ address: 'nope' }])
                    .send(Welcome.with()),
                { code: 'E_INVALID_ADDRESS' },
            )
            await assert.rejects(mail.to([]).send(Welcome.with()), { code: 'E_NO_RECIPIENTS' })
            const Spoofed = defineMail({ subject: 'Hi', from: 'not-an-address', view: () => html`<p>Hi</p>` })
            await assert.rejects(mail.to(ada).send(Spoofed.with()), { message: 'The sender "not-an-address" is not an email address.' })
            assert.equal(app.resolve(MailManager).transport('array').messages.length, 0)
        })
    })

    test("a mailable's sender, reply-to, headers and tags go with the message, on one line each", async () => {
        const Support = defineMail({
            subject: 'We got your message',
            from: { address: 'support@example.com', name: 'Support' },
            replyTo: 'help@example.com',
            headers: { 'X-Ticket': '42\r\nBcc: everyone@example.com' },
            tags: ['support'],
            metadata: { ticket: '42' },
            view: () => html`<p>Thanks.</p>`,
        })
        await withApp({}, async () => {
            const { message } = await mail.to(ada).send(Support.with())
            assert.deepEqual(message.from, { address: 'support@example.com', name: 'Support' })
            assert.deepEqual(message.replyTo, [{ address: 'help@example.com', name: null }])
            assert.deepEqual(message.headers, { 'X-Ticket': '42 Bcc: everyone@example.com' })
            assert.deepEqual(message.tags, ['support'])
            assert.deepEqual(message.metadata, { ticket: '42' })
        })
    })

    test('each send is traced on mimar:mail.send', async () => {
        const channel = diagnostics.tracingChannel<MailSendEvent>('mimar:mail.send')
        const seen: string[] = []
        const handlers = {
            start: (event: MailSendEvent) => void seen.push(`start ${event.mailer} ${event.message.subject}`),
            end: () => {},
            asyncStart: () => {},
            asyncEnd: (event: MailSendEvent) => void seen.push(`end ${event.mailer}`),
            error: () => {},
        }
        channel.subscribe(handlers)
        try {
            await withApp({}, async () => {
                await mail.to(ada).send(Welcome.with())
                mail.fake()
                await mail.to(ada).send(Welcome.with())
            })
        } finally {
            channel.unsubscribe(handlers)
        }
        assert.deepEqual(seen, ['start array Welcome', 'end array'])
    })
})

describe('the layout in an application', () => {
    test('it shows APP_NAME, linked to APP_URL, and the year on the application clock', async () => {
        await withApp({ env: { APP_NAME: 'Acme', APP_URL: 'https://acme.test' } }, async (app) => {
            app.travelTo(Temporal.Instant.from('2031-06-01T12:00:00Z'))
            const rendered = mail.render(defineMail({ subject: 'Hi', view: () => mailLayout(html`<p>Hello.</p>`) }).with())
            assert.match(rendered.html, /<a href="https:\/\/acme\.test" style="[^"]*">Acme<\/a>/)
            assert.equal(rendered.text, 'Acme (https://acme.test)\n\nHello.\n\n© 2031 Acme. All rights reserved.')
        })
    })
})

describe('startup', () => {
    const env = { APP_KEY: generateKey(), LOG_CHANNEL: 'null' }

    test('discovery names mailables by their export, and lists them', async () => {
        const app = Application.configure({ basePath }).create().fresh({ env })
        await app.boot()
        try {
            assert.deepEqual(
                app.discovered.find((item) => item.kind === 'mail' && item.name === 'OrderShipped'),
                { kind: 'mail', name: 'OrderShipped', source: 'app/mail/order-shipped.ts OrderShipped' },
            )
            assert.deepEqual(
                app.discovered.find((item) => item.kind === 'mail' && item.source === 'app/mail/welcome.ts Welcome'),
                { kind: 'mail', name: 'welcome', source: 'app/mail/welcome.ts Welcome' },
            )
            assert.equal(app.resolve(MailManager).nameOf(OrderShipped), 'OrderShipped')
        } finally {
            await app.close()
        }
    })

    test('two mailables with one name, an unknown MAIL_MAILER and a bad address stop the application', async () => {
        const app = Application.configure({ basePath })
            .withDiscovery({ mail: 'app/duplicate-mail' })
            .create()
            .fresh({ env: { ...env, MAIL_MAILER: 'postmark', MAIL_FROM_ADDRESS: 'shop', MAIL_ALWAYS_TO: 'me' } })
        await assert.rejects(app.boot(), (error: unknown) => {
            assert.ok(error instanceof StartupError)
            const messages = error.problems
                .filter((problem) => /MAIL/.test(problem.code))
                .map((problem) => `${problem.code}: ${problem.message}`)
            assert.deepEqual(messages, [
                'E_DUPLICATE_MAIL: Two mailables are named "welcome":\n  app/duplicate-mail/first.ts Welcome\n  app/duplicate-mail/second.ts WelcomeAgain',
                'E_UNKNOWN_MAILER: MAIL_MAILER is "postmark", which is not a mailer. Use one of: smtp, resend, ses, failover, log and array, or register a transport with app.mail().extend().',
                'E_MAIL_CONFIG: MAIL_FROM_ADDRESS "shop" is not an email address.',
                'E_MAIL_CONFIG: MAIL_ALWAYS_TO "me" is not an email address.',
            ])
            return true
        })
    })

    test('outside tests MAIL_MAILER is log', async () => {
        const app = Application.configure({ basePath }).create().fresh({ env })
        await app.boot()
        try {
            assert.equal(app.resolve(MailManager).config.mailer, 'log')
        } finally {
            await app.close()
        }
    })
})
