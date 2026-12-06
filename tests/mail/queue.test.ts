// Queued mail and files: `queue()` and `later()` through a database queue and a worker, waiting for a transaction to
// commit, retries, the job each mailable gets, the fake's queued assertions; attachments and inline images read when the
// message is built (on the worker, for queued mail); the startup checks of each mailer's settings; and closing
// transports with the application.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { Application, StartupError } from 'mimarjs'
import { generateKey } from 'mimarjs/crypt'
import { db } from 'mimarjs/db'
import { http } from 'mimarjs/http-client'
import { attach, type BuiltMessage, composeMime, defineMail, MailManager, type MailTransport, mail, mailLayout } from 'mimarjs/mail'
import { QueueManager, queue } from 'mimarjs/queue'
import { storage } from 'mimarjs/storage'
import { createTestApp, type TestApplication, type TestOverrides } from 'mimarjs/testing'
import { html } from 'mimarjs/view'
import { InvoicePaid } from '../fixtures/mail-app/app/mail/invoice-paid.ts'
import { OrderShipped } from '../fixtures/mail-app/app/mail/order-shipped.ts'
import { Welcome } from '../fixtures/mail-app/app/mail/welcome.ts'
import { readMime } from '../fixtures/mime.ts'

const basePath = join(import.meta.dirname, '..', 'fixtures', 'mail-app')
const ada = { email: 'ada@example.com', name: 'Ada Lovelace' }
const sqlite = { DB_CONNECTION: 'sqlite', DB_DATABASE: ':memory:', CACHE_STORE: 'memory', QUEUE_CONNECTION: 'database' }
const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0, 1, 2, 255])

async function withApp(overrides: TestOverrides, body: (app: TestApplication) => Promise<void>): Promise<void> {
    const app = await createTestApp(Application.configure({ basePath }).create(), {
        ...overrides,
        env: { LOG_CHANNEL: 'null', MAIL_FROM_ADDRESS: 'shop@example.com', MAIL_FROM_NAME: 'The Shop', ...sqlite, ...overrides.env },
    })
    try {
        await app.app.scope(async () => {
            await queue.createTables()
            await body(app)
        }, 'test')
    } finally {
        await app.app.close()
    }
}

const sentBy = (app: TestApplication) => app.resolve(MailManager).transport('array').messages

describe('queued mail', () => {
    test('queue() waits for a worker, which builds and sends the message', async () => {
        await withApp({}, async (app) => {
            const id = await mail
                .to(ada)
                .cc('manager@example.com')
                .queue(OrderShipped.with({ orderId: 7 }))
            assert.equal(typeof id, 'string')
            assert.equal(await queue.size('default'), 1)
            assert.equal(sentBy(app).length, 0, 'nothing is sent before a worker runs')
            await app.work({ stopWhenEmpty: true, queues: ['default'] })
            const [message] = sentBy(app)
            assert.equal(message?.subject, 'Order #7 has shipped')
            assert.equal(message?.mailable, null)
            assert.deepEqual(message?.to, [{ address: 'ada@example.com', name: 'Ada Lovelace' }])
            assert.deepEqual(message?.cc, [{ address: 'manager@example.com', name: null }])
            assert.equal(await queue.size('default'), 0)
        })
    })

    test("each mailable has one job: named by its name, else by its file and export; it takes the mailable's queue and tries", async () => {
        await withApp({}, async (app) => {
            const jobs = new Map(
                app
                    .resolve(QueueManager)
                    .jobs()
                    .filter((job) => job.name.startsWith('mail:'))
                    .map((job) => [job.name, job]),
            )
            assert.deepEqual([...jobs.keys()].sort(), ['mail:app/mail/order-shipped.ts#OrderShipped', 'mail:invoices.paid', 'mail:welcome'])
            assert.equal(jobs.get('mail:invoices.paid')?.queue, 'mail')
            assert.equal(jobs.get('mail:invoices.paid')?.tries, 2)
        })
    })

    test('MAIL_QUEUE and MAIL_QUEUE_CONNECTION place mailables that name no queue', async () => {
        await withApp({ env: { MAIL_QUEUE: 'outbox' } }, async (app) => {
            await mail.to(ada).queue(Welcome.with())
            assert.equal(await queue.size('outbox'), 1)
            await app.work({ stopWhenEmpty: true, queues: ['outbox'] })
            assert.equal(sentBy(app).length, 1)
        })
    })

    test('inside a transaction it is queued once the transaction commits, and not at all if it rolls back', async () => {
        await withApp({}, async () => {
            await db.transaction(async () => {
                await mail.to(ada).queue(Welcome.with())
                assert.equal(await queue.size('default'), 0, 'held until the commit')
            })
            assert.equal(await queue.size('default'), 1)
            await assert.rejects(
                db.transaction(async () => {
                    await mail.to(ada).queue(Welcome.with())
                    throw new Error('the order failed')
                }),
                /the order failed/,
            )
            assert.equal(await queue.size('default'), 1, 'the rolled-back message was never queued')
        })
    })

    test('later() waits for its delay; an instant works too', async () => {
        await withApp({}, async (app) => {
            await mail.to(ada).later('10 minutes', Welcome.with())
            await mail.to(ada).later(app.clock.now().add({ hours: 1 }), OrderShipped.with({ orderId: 3 }))
            await app.work({ stopWhenEmpty: true, queues: ['default'] })
            assert.equal(sentBy(app).length, 0)
            app.travel('11 minutes')
            await app.work({ stopWhenEmpty: true, queues: ['default'] })
            assert.deepEqual(
                sentBy(app).map((message) => message.subject),
                ['Welcome'],
            )
            app.travel('1 hour')
            await app.work({ stopWhenEmpty: true, queues: ['default'] })
            assert.equal(sentBy(app).length, 2)
        })
    })

    test("a failed send is tried again, up to the mailable's tries; MAIL_ALWAYS_TO applies on the worker", async () => {
        const delivered: BuiltMessage[] = []
        let calls = 0
        const flaky: MailTransport = {
            async send(message) {
                calls += 1
                if (calls === 1) throw new Error('421 try again later')
                delivered.push(message)
                return { id: `ok-${calls}` }
            },
        }
        const register = (app: Parameters<NonNullable<TestOverrides['register']>>[0]) => app.mail().extend('flaky', () => flaky)
        await withApp({ env: { MAIL_MAILER: 'flaky', MAIL_ALWAYS_TO: 'dev@example.com' }, register }, async (app) => {
            storage.fake()
            await storage.disk().put('invoices/A-1.pdf', pdf)
            await mail.to(ada).queue(InvoicePaid.with({ invoice: 'A-1', total: 120 }))
            assert.equal(await queue.size('mail'), 1)
            await app.work({ stopWhenEmpty: true, queues: ['mail'] })
            assert.equal(calls, 2)
            assert.equal(delivered.length, 1)
            assert.deepEqual(delivered[0]?.to, [{ address: 'dev@example.com', name: null }])
            assert.equal(await queue.size('mail'), 0)
        })
    })

    test("a mailable's data must be plain to be queued, and an unregistered mailable cannot be queued", async () => {
        class Money {
            readonly cents: number
            constructor(cents: number) {
                this.cents = cents
            }
        }
        const Unlisted = defineMail({ subject: 'Unlisted', view: () => mailLayout(html`<p>Hi</p>`) })
        const Added = defineMail({ name: 'added', subject: 'Added', view: () => mailLayout(html`<p>Hi</p>`) })
        await withApp({ register: (app) => app.add(Unlisted, Added) }, async (app) => {
            await assert.rejects(mail.to(ada).queue(OrderShipped.with({ orderId: new Money(5) as never })), {
                code: 'E_JOB_PAYLOAD',
                message: /`data\.orderId` is a Money\. Job payloads must be plain data/,
            })
            await assert.rejects(mail.to(ada).queue(Unlisted.with()), {
                code: 'E_MAIL_NOT_QUEUEABLE',
                message:
                    'the mailable "Unlisted" cannot be queued: the application has not registered it. Export it from a file of app/mail/, or give it a name and add it with app.add(): defineMail({ name: \'order-shipped\', … }).',
            })
            await mail.to(ada).queue(Added.with())
            await app.work({ stopWhenEmpty: true, queues: ['default'] })
            assert.equal(sentBy(app)[0]?.mailable, 'added')
        })
    })

    test('addresses are checked when the message is queued, not on the worker', async () => {
        await withApp({}, async () => {
            await assert.rejects(mail.to('not an address').queue(Welcome.with()), { code: 'E_INVALID_ADDRESS' })
            await assert.rejects(mail.to([]).queue(Welcome.with()), { code: 'E_NO_RECIPIENTS' })
            assert.equal(await queue.size('default'), 0)
        })
    })
})

describe('mail.fake() and queued mail', () => {
    test('queued and later messages are kept apart from sent ones, with their delay', async () => {
        await withApp({}, async () => {
            const fake = mail.fake()
            fake.assertNothingOutgoing()
            await mail.to(ada).queue(OrderShipped.with({ orderId: 7 }))
            await mail.to(ada).later('5 minutes', Welcome.with())
            fake.assertNothingSent()
            fake.assertQueued(OrderShipped, (message) => message.data.orderId === 7 && message.hasTo('ada@example.com'))
            fake.assertQueued(Welcome, (message) => message.delay === 300_000)
            fake.assertQueuedTimes(OrderShipped, 1)
            fake.assertNotQueued(InvoicePaid)
            assert.equal(fake.queued(OrderShipped)[0]?.subject, 'Order #7 has shipped')
            assert.throws(() => fake.assertSent(OrderShipped), {
                message: 'Expected OrderShipped to be sent, but it was queued. Check queued mail with assertQueued().',
            })
            assert.throws(() => fake.assertNothingOutgoing(), /queued/)
            assert.throws(() => fake.assertNothingQueued(), /queued/)
            await mail.to(ada).send(Welcome.with())
            assert.throws(() => fake.assertQueued(InvoicePaid), /InvoicePaid|invoices\.paid/)
        })
    })
})

describe('attachments and inline images', () => {
    test('files from storage, data and the view arrive in the message, with types from their names', async () => {
        await withApp({}, async () => {
            storage.fake()
            await storage.disk().put('invoices/A-1.pdf', pdf)
            const fake = mail.fake()
            await mail.to(ada).send(InvoicePaid.with({ invoice: 'A-1', total: 120 }))
            const [sent] = fake.sent(InvoicePaid)
            assert.ok(sent !== undefined)
            assert.ok(sent.hasAttachment('invoice-A-1.pdf', 'application/pdf'))
            assert.ok(sent.hasAttachment('receipt.txt'))
            assert.ok(!sent.hasAttachment('logo.png'), 'an inline image is not an attachment')
            assert.deepEqual(
                sent.attachments.map((file) => file.filename),
                ['invoice-A-1.pdf', 'receipt.txt', 'logo.png'],
                'attachments lists inline images too',
            )
            const logo = sent.message.attachments.find((file) => file.contentId !== null)
            assert.equal(logo?.filename, 'logo.png')
            assert.equal(logo?.contentType, 'image/png')
            assert.ok(sent.html.includes(`src="cid:${logo?.contentId}"`), 'the view shows the image by its content id')

            const { delivered } = await readMime(composeMime(sent.message), ['ada@example.com'])
            assert.deepEqual(
                delivered.attachments.map((file) => [file.filename, file.contentType, file.contentId === null]),
                [
                    ['logo.png', 'image/png', false],
                    ['invoice-A-1.pdf', 'application/pdf', true],
                    ['receipt.txt', 'text/plain', true],
                ],
            )
            assert.deepEqual([...delivered.attachments[1]!.content], [...pdf])
        })
    })

    test('a file from a URL is fetched with the HTTP client; a missing file stops the send with its source named', async () => {
        const Report = defineMail({
            name: 'report',
            subject: 'Your report',
            view: () => mailLayout(html`<p>Attached.</p>`),
            attachments: (data: { url: string }) => [attach.url(data.url)],
        })
        await withApp({ register: (app) => app.add(Report) }, async (app) => {
            http.fake({ 'files.example.com/*': http.response('a,b\n1,2\n', 200, { 'content-type': 'text/csv; charset=utf-8' }) })
            const sent = await mail.to(ada).send(Report.with({ url: 'https://files.example.com/reports/december.csv' }))
            assert.deepEqual(
                sent.message.attachments.map((file) => [file.filename, file.contentType]),
                [['december.csv', 'text/csv']],
            )
            storage.fake()
            await assert.rejects(mail.to(ada).send(InvoicePaid.with({ invoice: 'missing', total: 1 })), {
                code: 'E_MAIL_ATTACHMENT',
                message: /^The attachment invoices\/missing\.pdf on the default disk could not be read: /,
            })
            assert.equal(sentBy(app).length, 1)
        })
    })

    test('attachments and embedded images are refused when they are not files', async () => {
        assert.throws(() => attach.data('x', 'a.txt', 'text/plain\r\nBcc: victim@example.com'), { code: 'E_MAIL_HEADER' })
        assert.throws(() => attach.path('a.txt', { name: ' ' }), { code: 'E_MAIL_ATTACHMENT' })
        const Broken = defineMail({
            name: 'broken',
            subject: 'Broken',
            view: () => mailLayout(html`<p>Hi</p>`),
            attachments: () => ['invoice.pdf'] as never,
        })
        await withApp({}, async () => {
            await assert.rejects(mail.to(ada).send(Broken.with()), { code: 'E_INVALID_MAIL' })
        })
    })
})

describe('mailer settings', () => {
    const env = { APP_KEY: generateKey(), LOG_CHANNEL: 'null', AWS_ACCESS_KEY_ID: '', AWS_SECRET_ACCESS_KEY: '', RESEND_API_KEY: '' }

    async function problems(extra: Record<string, string>): Promise<string[]> {
        const app = Application.configure({ basePath })
            .create()
            .fresh({ env: { ...env, ...extra } })
        try {
            await app.boot()
            return []
        } catch (error) {
            assert.ok(error instanceof StartupError)
            return error.problems.filter((problem) => /MAIL/.test(problem.code)).map((problem) => problem.message)
        } finally {
            await app.close()
        }
    }

    test("a mailer's missing key, credentials or bad scheme stops the application", async () => {
        assert.deepEqual(await problems({ MAIL_MAILER: 'resend' }), [
            'The resend mailer sends with Resend but has no API key. Set RESEND_API_KEY, or key in its settings.',
        ])
        assert.deepEqual(await problems({ MAIL_MAILER: 'smtp', MAIL_SCHEME: 'smtps+starttls' }), [
            'The smtp mailer\'s scheme is "smtps+starttls". Use smtp (STARTTLS when offered) or smtps (TLS from the start).',
        ])
        assert.deepEqual(await problems({ MAIL_MAILER: 'failover', MAIL_FAILOVER: 'ses,postmark,log' }), [
            'The ses mailer sends with Amazon SES but has no credentials. Set AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY, or key and secret in its settings.',
            'The failover mailer fails over to "postmark", which is not a mailer.',
        ])
        assert.deepEqual(await problems({ MAIL_MAILER: 'smtp', MAIL_URL: 'smtp://user:pass@smtp.example.com:587' }), [])
    })

    test('a failover mailer lists mailers, not another failover', () => {
        const config = {
            mailer: 'outer',
            mailers: { outer: { transport: 'failover', mailers: ['inner'] }, inner: { transport: 'failover', mailers: ['log'] } },
            from: { address: 'shop@example.com', name: 'The Shop' },
            alwaysTo: null,
            queue: { connection: null, name: null },
        }
        assert.deepEqual(MailManager.problems('outer', config, new Map(), basePath), [
            'The outer mailer fails over to inner, which is a failover mailer too. List the mailers themselves.',
        ])
    })

    test('closing the application closes the transports that hold connections', async () => {
        let closed = 0
        const register = (app: Parameters<NonNullable<TestOverrides['register']>>[0]) =>
            app.mail().extend('pooled', () => ({
                send: async () => ({}),
                close: async () => {
                    closed += 1
                },
            }))
        await withApp({ env: { MAIL_MAILER: 'pooled' }, register }, async () => {
            await mail.to(ada).send(Welcome.with())
        })
        assert.equal(closed, 1)
    })
})
