// Notifications: channels chosen per recipient, the mail, database and broadcast channels, one failing delivery not
// stopping the others, queued deliveries as one job per recipient and channel carrying keys rather than rows,
// notify.route(), reading and marking stored notifications, custom channels, the fake, tracing, and discovery.
import assert from 'node:assert/strict'
import diagnostics from 'node:diagnostics_channel'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { Application, StartupError } from 'mimarjs'
import { broadcast, presenceChannel, privateChannel } from 'mimarjs/broadcast'
import { generateKey } from 'mimarjs/crypt'
import { db } from 'mimarjs/db'
import { defineMail, MailManager, mail } from 'mimarjs/mail'
import {
    DatabaseNotification,
    defineNotification,
    type NotificationChannel,
    type NotificationSendEvent,
    NotificationManager,
    notifications,
    notify,
} from 'mimarjs/notification'
import { QueueManager, queue } from 'mimarjs/queue'
import { schema } from 'mimarjs/schema'
import { createTestApp, type TestApplication, type TestOverrides } from 'mimarjs/testing'
import { html } from 'mimarjs/view'
import { InvoicePaidMail } from '../fixtures/notification-app/app/mail/invoice-paid.ts'
import { InvoicePaid } from '../fixtures/notification-app/app/notifications/invoice-paid.ts'
import { OrderShipped } from '../fixtures/notification-app/app/notifications/order-shipped.ts'
import { Welcome } from '../fixtures/notification-app/app/notifications/welcome.ts'
import { User } from '../fixtures/notification-app/app/models/user.ts'

declare module 'mimarjs/notification' {
    interface NotificationChannels {
        sms: { readonly text: string }
    }
}

const basePath = join(import.meta.dirname, '..', 'fixtures', 'notification-app')
const NoteMail = defineMail({ subject: 'A note', view: () => html`<p>A note.</p>` })

const env = {
    LOG_CHANNEL: 'null',
    DB_CONNECTION: 'sqlite',
    DB_DATABASE: ':memory:',
    CACHE_STORE: 'memory',
    QUEUE_CONNECTION: 'database',
    MAIL_FROM_ADDRESS: 'shop@example.com',
}

type Register = NonNullable<TestOverrides['register']>

async function withApp(
    body: (app: TestApplication, users: { ada: User; grace: User }) => Promise<void>,
    overrides: { env?: Record<string, string>; register?: Register } = {},
): Promise<void> {
    const app = await createTestApp(Application.configure({ basePath }).create(), {
        env: { ...env, ...overrides.env },
        ...(overrides.register === undefined ? {} : { register: overrides.register }),
    })
    try {
        await app.app.scope(async () => {
            await schema.create('users', (table) => {
                table.id()
                table.string('name')
                table.string('email')
                table.boolean('wants_email')
            })
            await notifications.createTable()
            await queue.createTables()
            const ada = await User.create({ name: 'Ada Lovelace', email: 'ada@example.com', wantsEmail: true })
            const grace = await User.create({ name: 'Grace Hopper', email: 'grace@example.com', wantsEmail: false })
            await body(app, { ada, grace })
        }, 'test')
    } finally {
        await app.app.close()
    }
}

const mailSent = (app: TestApplication) => app.resolve(MailManager).transport('array').messages

describe('notify()', () => {
    test('delivers through the channels via chooses for each recipient: a mail and a stored row', async () => {
        await withApp(async (app, { ada, grace }) => {
            await notify([ada, grace], InvoicePaid.with({ invoiceId: 7, amount: '42.00' }))

            assert.deepEqual(
                mailSent(app).map((message) => [message.to[0]?.address, message.subject]),
                [['ada@example.com', 'Invoice 7 is paid']],
                'grace does not want mail',
            )
            const rows = await DatabaseNotification.query().orderBy('notifiableId').get()
            assert.equal(rows.length, 2)
            const [first] = rows
            assert.equal(first?.type, 'invoices.paid')
            assert.equal(first?.notifiableType, 'users')
            assert.equal(first?.notifiableId, String(ada.id))
            assert.deepEqual(first?.data, { invoiceId: 7, amount: '42.00' })
            assert.equal(first?.readAt, null)
            assert.match(first?.id ?? '', /^[0-9A-HJKMNP-TV-Z]{26}$/)
            assert.ok(first?.createdAt instanceof Temporal.Instant)
        })
    })

    test('one failing channel does not stop the others; the failures are thrown together once all were tried', async () => {
        const cause = new Error('connection refused')
        const register: Register = (app) =>
            app.notification().extend('mail', () => ({
                send: async () => {
                    throw cause
                },
            }))
        await withApp(
            async (_app, { ada, grace }) => {
                await assert.rejects(notify([ada, grace], InvoicePaid.with({ invoiceId: 1, amount: '1.00' })), (error: unknown) => {
                    assert.equal((error as { code?: string }).code, 'E_NOTIFICATION_FAILED')
                    assert.equal((error as Error).message, '1 of 3 deliveries of invoices.paid failed. mail to User 1: connection refused')
                    assert.equal((error as Error).cause, cause)
                    assert.deepEqual(
                        (error as { failures: { channel: string }[] }).failures.map((failure) => failure.channel),
                        ['mail'],
                    )
                    return true
                })
                assert.equal(await DatabaseNotification.query().count(), 2, 'both rows were stored')
            },
            { register },
        )
    })

    test('a recipient without an email cannot get mail, and the database channel needs a model row', async () => {
        await withApp(async () => {
            const Note = defineNotification({
                name: 'note',
                via: ['mail', 'database'],
                mail: () => NoteMail.with(),
                database: () => ({ note: true }),
            })
            await assert.rejects(notify({ name: 'Someone' }, Note.with()), (error: unknown) => {
                const messages = (error as { failures: { error: Error }[] }).failures.map((failure) => failure.error.message)
                assert.deepEqual(messages, [
                    "The mail channel sends to the recipient's email, and this recipient has none.",
                    "The database channel takes a model's row, such as a User, saved so it has its key. Stored notifications belong to a row.",
                ])
                return true
            })
        })
    })

    test('via may only choose channels the notification has a function for, and known channels', async () => {
        await withApp(async (_app, { ada }) => {
            const Sloppy = defineNotification({ name: 'sloppy', via: () => ['database'] as never, mail: () => NoteMail.with() })
            await assert.rejects(notify(ada, Sloppy.with()), {
                code: 'E_INVALID_NOTIFICATION',
                message: 'The via function of sloppy chose the channel "database", but sloppy has no database function.',
            })
            const Texted = defineNotification({ name: 'texted', via: ['sms'], sms: () => ({ text: 'hi' }) })
            await assert.rejects(notify(ada, Texted.with()), {
                code: 'E_UNKNOWN_CHANNEL',
                message:
                    'There is no notification channel named "sms". The channels are: mail, database, broadcast. Register one in a provider: app.notification().extend(\'sms\', () => channel).',
            })
            assert.equal(await DatabaseNotification.query().count(), 0, 'nothing was delivered')
        })
    })

    test('notify.route() sends to someone who is not a model, through each channel given a route', async () => {
        await withApp(async (app) => {
            await notify.route({ mail: { address: 'billing@customer.example', name: 'Billing' } }, Welcome.with())
            assert.deepEqual(mailSent(app)[0]?.to, [{ address: 'billing@customer.example', name: 'Billing' }])
            assert.match(mailSent(app)[0]?.html ?? '', /Welcome, there\./)
            await assert.rejects(notify.route({ database: true }, Welcome.with()), { code: 'E_INVALID_NOTIFICATION' })
            await assert.rejects(notify.route({}, Welcome.with()), { code: 'E_INVALID_NOTIFICATION' })
        })
    })

    test('a provider adds a channel with app.notification().extend()', async () => {
        const texts: string[] = []
        const sms: NotificationChannel = {
            async send(recipient, message, delivery) {
                texts.push(`${(recipient as User).name}: ${(message as { text: string }).text} (${delivery.type}, ${delivery.channel})`)
            },
        }
        const Code = defineNotification({
            name: 'login.code',
            via: ['sms'],
            sms: (_user: User, data: { code: string }) => ({ text: `Your code is ${data.code}` }),
        })
        await withApp(
            async (_app, { ada }) => {
                await notify(ada, Code.with({ code: '123456' }))
                assert.deepEqual(texts, ['Ada Lovelace: Your code is 123456 (login.code, sms)'])
            },
            { register: (app) => app.notification().extend('sms', () => sms) },
        )
    })

    test('each delivery is traced on mimar:notification.send', async () => {
        const seen: string[] = []
        const channel = diagnostics.tracingChannel<NotificationSendEvent>('mimar:notification.send')
        const handlers = {
            start: (event: NotificationSendEvent) => void seen.push(`${event.notification} ${event.channel}`),
            end: () => {},
            asyncStart: () => {},
            asyncEnd: () => {},
            error: () => {},
        }
        channel.subscribe(handlers)
        try {
            await withApp(async (_app, { ada }) => {
                await notify(ada, InvoicePaid.with({ invoiceId: 2, amount: '2.00' }))
            })
        } finally {
            channel.unsubscribe(handlers)
        }
        assert.deepEqual(seen, ['invoices.paid mail', 'invoices.paid database'])
    })
})

describe('the broadcast channel', () => {
    const notificationEvent = 'Illuminate\\Notifications\\Events\\BroadcastNotificationCreated'
    const Paid = defineNotification({
        name: 'invoices.paid',
        via: ['database', 'broadcast'],
        database: (_user: User, data: { invoiceId: number }) => ({ invoiceId: data.invoiceId }),
        broadcast: (_user, data) => ({ invoiceId: data.invoiceId, id: 'not this one' }),
    })

    test("sends the data with the notification's id and type on the recipient's private channel, as Laravel does", async () => {
        await withApp(async (_app, { ada, grace }) => {
            const broadcasts = broadcast.fake()
            await notify([ada, grace], Paid.with({ invoiceId: 7 }))

            const sent = broadcasts.broadcasted(notificationEvent)
            assert.deepEqual(
                sent.map((entry) => entry.channels),
                [[`private-users.${ada.id}`], [`private-users.${grace.id}`]],
            )
            const rows = await DatabaseNotification.query().orderBy('notifiableId').get()
            assert.deepEqual(
                sent[0]?.data,
                { invoiceId: 7, id: rows[0]?.id, type: 'invoices.paid' },
                "the row's id, which Echo can mark as read",
            )
            assert.equal(sent[1]?.data.id, rows[1]?.id)
        })
    })

    test('a model names its own channel with receivesBroadcastNotificationsOn(), as Laravel notifiables do', async () => {
        class Member extends User {
            receivesBroadcastNotificationsOn(): unknown {
                return this.wantsEmail ? `members.${this.id}` : presenceChannel('team')
            }
        }
        class Broken extends User {
            receivesBroadcastNotificationsOn(): unknown {
                return 42
            }
        }
        await withApp(async () => {
            const broadcasts = broadcast.fake()
            const ada = (await Member.query().orderBy('id').first())!
            const grace = (await Member.query().orderBy('id', 'desc').first())!
            const Ping = defineNotification({ name: 'ping', via: ['broadcast'], broadcast: () => ({}) })
            await notify([ada, grace], Ping.with())
            assert.deepEqual(
                broadcasts.broadcasted(notificationEvent).map((entry) => entry.channels),
                [[`private-members.${ada.id}`], ['presence-team']],
            )

            const broken = (await Broken.query().first())!
            await assert.rejects(notify(broken, Ping.with()), (error: unknown) => {
                assert.deepEqual(
                    (error as { failures: { error: Error }[] }).failures.map((failure) => failure.error.message),
                    [
                        'The receivesBroadcastNotificationsOn() of Broken returns the name of its private channel, such as users.1, or channels. It returned number, so ping cannot be broadcast.',
                    ],
                )
                return true
            })
        })
    })

    test('notify.route() broadcasts on the channels of its broadcast route', async () => {
        await withApp(async () => {
            const broadcasts = broadcast.fake()
            const Released = defineNotification({
                name: 'released',
                via: ['broadcast'],
                broadcast: (_recipient: unknown, data: { version: string }) => ({ version: data.version }),
            })
            await notify.route({ broadcast: privateChannel('orders.1') }, Released.with({ version: '1.2' }))
            await notify.route({ broadcast: ['announcements', privateChannel('staff')] }, Released.with({ version: '1.3' }))
            assert.deepEqual(
                broadcasts.broadcasted(notificationEvent).map((entry) => [entry.channels, entry.data.version]),
                [
                    [['private-orders.1'], '1.2'],
                    [['announcements', 'private-staff'], '1.3'],
                ],
            )
            await assert.rejects(notify.route({ broadcast: [] }, Released.with({ version: '1' })), {
                code: 'E_INVALID_NOTIFICATION',
                message: "notify.route() takes the broadcast's channels: { broadcast: privateChannel('orders.1') }, or a list of them.",
            })
        })
    })

    test('it needs a model row, an object of data, and a name', async () => {
        await withApp(async (_app, { ada }) => {
            broadcast.fake()
            const Note = defineNotification({ name: 'note', via: ['broadcast'], broadcast: () => ({ note: true }) })
            const Listed = defineNotification({ name: 'listed', via: ['broadcast'], broadcast: () => [1, 2] as never })
            const Nameless = defineNotification({ via: ['broadcast'], broadcast: () => ({}) })
            const messages = async (promise: Promise<void>) =>
                promise.then(
                    () => [],
                    (error: { failures: { error: Error }[] }) => error.failures.map((failure) => failure.error.message),
                )
            assert.deepEqual(await messages(notify({ name: 'Someone' }, Note.with())), [
                "The broadcast channel sends to a model row's private channel, such as users.1 for the user 1, and this recipient is not a model's row.",
            ])
            assert.deepEqual(await messages(notify(ada, Listed.with())), [
                'The broadcast function of listed returns an object of plain data, such as { invoiceId: data.invoiceId }.',
            ])
            assert.deepEqual(await messages(notify(ada, Nameless.with())), [
                "The broadcast channel sends the notification with its name, and this one has none: it was not found in app/notifications/. Give it one: defineNotification({ name: 'invoices.paid', … }).",
            ])
        })
    })

    test('queued, the job carries the key, and the worker broadcasts', async () => {
        const Shipped = defineNotification({
            name: 'orders.shipped',
            via: ['broadcast'],
            broadcast: (_user: User, data: { orderId: number }) => ({ orderId: data.orderId }),
            queue: 'notifications',
        })
        await withApp(
            async (app, { ada }) => {
                const broadcasts = broadcast.fake()
                await notify(ada, Shipped.with({ orderId: 3 }))
                assert.equal(broadcasts.broadcasts.length, 0, 'nothing until the worker runs the job')
                await app.work({ stopWhenEmpty: true, queues: ['notifications'] })
                assert.deepEqual(broadcasts.broadcasted(notificationEvent)[0]?.channels, [`private-users.${ada.id}`])
                assert.equal(broadcasts.broadcasted(notificationEvent)[0]?.data.orderId, 3)
            },
            { register: (app) => app.add(Shipped) },
        )
    })
})

describe('queued notifications', () => {
    test('each recipient and channel is its own job, carrying the key, not the row', async () => {
        await withApp(async (app, { ada, grace }) => {
            await notify([ada, grace], OrderShipped.with({ orderId: 9 }))
            assert.equal(await queue.size('notifications'), 4)
            assert.equal(mailSent(app).length, 0)
            const payloads = (await db.table('jobs').get()).map((row) => String((row as { payload: unknown }).payload))
            assert.ok(payloads.every((payload) => payload.includes('"model":"users"') && !payload.includes('ada@example.com')))

            await app.work({ stopWhenEmpty: true, queues: ['notifications'] })
            assert.deepEqual(
                mailSent(app).map((message) => message.to[0]?.address),
                ['ada@example.com', 'grace@example.com'],
                'each recipient got the mail its own job sent',
            )
            const rows = await DatabaseNotification.query().get()
            assert.deepEqual(
                rows.map((row) => row.type),
                ['OrderShipped', 'OrderShipped'],
                'without a name, the export names the rows',
            )
        })
    })

    test('a failing delivery retries alone, and a recipient deleted before the worker gets nothing', async () => {
        let calls = 0
        const register: Register = (app) =>
            app.notification().extend('mail', () => ({
                send: async () => {
                    calls += 1
                    if (calls === 1) throw new Error('421 try again')
                },
            }))
        await withApp(
            async (app, { ada, grace }) => {
                await notify([ada, grace], OrderShipped.with({ orderId: 3 }))
                await grace.delete()
                await app.work({ stopWhenEmpty: true, queues: ['notifications'] })
                assert.equal(calls, 2, "ada's mail failed once and was tried again; grace's was not sent")
                assert.equal(await DatabaseNotification.query().count(), 1, "ada's row was stored once")
                assert.equal(await queue.size('notifications'), 0)
            },
            { register },
        )
    })

    test('inside a transaction the jobs wait for the commit', async () => {
        await withApp(async (_app, { ada }) => {
            await db.transaction(async () => {
                await notify(ada, OrderShipped.with({ orderId: 1 }))
                assert.equal(await queue.size('notifications'), 0)
            })
            assert.equal(await queue.size('notifications'), 2)
        })
    })

    test('the job is named after the notification and takes its queue and tries', async () => {
        await withApp(async (app) => {
            const job = app
                .resolve(QueueManager)
                .jobs()
                .find((each) => each.name.startsWith('notification:'))
            assert.equal(job?.name, 'notification:app/notifications/order-shipped.ts#OrderShipped')
            assert.equal(job?.queue, 'notifications')
            assert.equal(job?.tries, 2)
        })
    })

    test('queued data must be plain, recipients must be registered models, and the notification must be registered', async () => {
        const Unlisted = defineNotification({ via: ['database'], database: () => ({}), queue: true })
        const Added = defineNotification({ name: 'added', via: ['database'], database: () => ({ added: true }), queue: true })
        await withApp(
            async (app, { ada }) => {
                await assert.rejects(notify(ada, OrderShipped.with({ orderId: ada as never })), {
                    code: 'E_JOB_PAYLOAD',
                    message: /`data\.orderId` is a User model/,
                })
                await assert.rejects(notify({ email: 'x@example.com' } as never, OrderShipped.with({ orderId: 1 })), {
                    code: 'E_NOT_NOTIFIABLE',
                })
                await assert.rejects(notify(ada, Unlisted.with()), { code: 'E_NOTIFICATION_NOT_QUEUEABLE' })
                await notify(ada, Added.with())
                await app.work({ stopWhenEmpty: true, queues: ['default'] })
                assert.deepEqual((await notifications.for(ada).first())?.data, { added: true })
            },
            { register: (app) => app.add(Unlisted, Added) },
        )
    })
})

describe('stored notifications', () => {
    test("notifications.for(user) reads, counts, pages and marks one recipient's rows", async () => {
        await withApp(async (app, { ada, grace }) => {
            for (const invoiceId of [1, 2, 3]) {
                await notify(ada, InvoicePaid.with({ invoiceId, amount: `${invoiceId}.00` }))
                app.travel('1 minute')
            }
            await notify(grace, InvoicePaid.with({ invoiceId: 4, amount: '4.00' }))

            const mine = notifications.for(ada)
            assert.equal(await mine.count(), 3)
            assert.equal(await mine.unreadCount(), 3)
            const latest = await mine.latest().get()
            assert.deepEqual(
                latest.map((row) => row.data.invoiceId),
                [3, 2, 1],
            )
            const page = await mine.latest().paginate(2, { page: 1 })
            assert.equal(page.total, 3)
            assert.equal(page.data.length, 2)

            assert.equal(await mine.markAsRead(latest[0]!.id), 1)
            assert.equal(await mine.unreadCount(), 2)
            assert.deepEqual(
                (await mine.unread().oldest().get()).map((row) => row.data.invoiceId),
                [1, 2],
            )
            assert.equal((await mine.read().first())?.isRead(), true)
            assert.equal(await mine.markAsRead('all'), 2)
            assert.equal(await mine.unreadCount(), 0)
            assert.equal(await mine.markAsUnread([latest[1]!.id]), 1)
            const row = await mine.find(latest[1]!.id)
            assert.equal(row?.isRead(), false)
            assert.equal((await row!.markAsRead()).isRead(), true)

            assert.equal(await notifications.for(grace).unreadCount(), 1, "grace's row is hers alone")
            assert.equal(await mine.ofType(InvoicePaid).count(), 3)
            assert.equal(await mine.ofType('welcome').count(), 0)
            assert.equal(await mine.delete('all'), 3)
            assert.equal(await notifications.for(grace).count(), 1)
            assert.throws(() => notifications.for({ id: 1 }), { code: 'E_NOT_NOTIFIABLE' })
        })
    })
})

describe('notify.fake()', () => {
    test("mail.fake() keeps the mail channel's messages, so a test can check the mail a notification sends", async () => {
        await withApp(async (app, { ada, grace }) => {
            const sent = mail.fake()
            await notify([ada, grace], InvoicePaid.with({ invoiceId: 8, amount: '8.00' }))
            sent.assertSentTimes(InvoicePaidMail, 1)
            sent.assertSent(InvoicePaidMail, (message) => message.hasTo(ada) && message.data.invoiceId === 8)
            assert.equal(mailSent(app).length, 0)
            assert.equal(await notifications.for(grace).count(), 1, 'the other channels still deliver')
        })
    })

    test('records each recipient with the data and the channels via chose, matching rows by their key', async () => {
        await withApp(async (app, { ada, grace }) => {
            const fake = notify.fake()
            fake.assertNothingSent()
            await notify([ada, grace], InvoicePaid.with({ invoiceId: 5, amount: '5.00' }))
            await notify.route({ mail: 'billing@customer.example' }, Welcome.with())

            const again = (await User.find(ada.id))!
            fake.assertSentTo(again, InvoicePaid, (data, channels) => data.invoiceId === 5 && channels.includes('mail'))
            fake.assertSentTo(grace, InvoicePaid, (_data, channels) => channels.join() === 'database')
            fake.assertSentTo([ada, grace], InvoicePaid)
            fake.assertNotSentTo(ada, Welcome)
            fake.assertSentToTimes(ada, InvoicePaid, 1)
            fake.assertSentTimes(InvoicePaid, 2)
            fake.assertSentOnDemand(
                Welcome,
                (_data, channels, routes) => routes.mail === 'billing@customer.example' && channels[0] === 'mail',
            )
            fake.assertCount(3)
            assert.equal(fake.sent(InvoicePaid, grace)[0]?.data.amount, '5.00')
            assert.equal(mailSent(app).length, 0)
            assert.equal(await DatabaseNotification.query().count(), 0, 'nothing was delivered')

            assert.throws(() => fake.assertSentTo(ada, InvoicePaid, (data) => data.invoiceId === 6), {
                message:
                    'invoices.paid was sent to User 1 once, but none matched the check. Sent: invoices.paid to User 1 (mail, database); invoices.paid to User 2 (database); welcome to mail: billing@customer.example (mail).',
            })
            assert.throws(() => fake.assertSentTo(ada, Welcome), /Expected welcome to be sent to User 1, but it was not\. Sent: /)
            assert.throws(() => fake.assertNothingSentTo(ada), {
                message: 'Expected nothing to be sent to User 1, but invoices.paid was.',
            })
            assert.throws(() => fake.assertNothingSent(), /Expected no notifications to be sent\./)
        })
    })

    test('a queued notification is checked as the queue would check it', async () => {
        await withApp(async (_app, { ada }) => {
            const fake = notify.fake()
            await notify(ada, OrderShipped.with({ orderId: 1 }))
            assert.equal(fake.sent(OrderShipped)[0]?.queued, true)
            await assert.rejects(notify(ada, OrderShipped.with({ orderId: ada as never })), { code: 'E_JOB_PAYLOAD' })
        })
    })
})

describe('startup', () => {
    test('discovery finds notifications, names them by their export, and refuses two with one name', async () => {
        const app = Application.configure({ basePath })
            .create()
            .fresh({ env: { ...env, APP_KEY: generateKey() } })
        await app.boot()
        try {
            assert.deepEqual(
                app.discovered.find((item) => item.kind === 'notification' && item.name === 'invoices.paid'),
                { kind: 'notification', name: 'invoices.paid', source: 'app/notifications/invoice-paid.ts InvoicePaid' },
            )
            assert.deepEqual(
                app.discovered.find((item) => item.kind === 'notification' && item.name === 'OrderShipped'),
                { kind: 'notification', name: 'OrderShipped', source: 'app/notifications/order-shipped.ts OrderShipped' },
            )
            assert.equal(app.resolve(NotificationManager).typeOf(OrderShipped), 'OrderShipped')
        } finally {
            await app.close()
        }
        const Twin = defineNotification({ name: 'invoices.paid', via: ['database'], database: () => ({}) })
        const clash = Application.configure({ basePath })
            .create()
            .fresh({ env: { ...env, APP_KEY: generateKey() }, register: (registrar) => registrar.add(Twin) })
        await assert.rejects(clash.boot(), (error: unknown) => {
            assert.ok(error instanceof StartupError)
            assert.deepEqual(
                error.problems.filter((problem) => problem.code === 'E_DUPLICATE_NOTIFICATION').map((problem) => problem.message),
                ['Two notifications are named "invoices.paid":\n  app.add()\n  app/notifications/invoice-paid.ts InvoicePaid'],
            )
            return true
        })
    })

    test('defineNotification() refuses a definition that cannot work', () => {
        assert.throws(() => defineNotification({ via: ['mail'] } as never), {
            code: 'E_INVALID_NOTIFICATION',
            message: 'defineNotification(): via names the channel "mail", but there is no mail function: mail: (recipient, data) => …',
        })
        assert.throws(() => defineNotification({ via: 'mail' } as never), { code: 'E_INVALID_NOTIFICATION' })
        assert.throws(() => defineNotification({ name: 'has space', via: [] }), { code: 'E_INVALID_NOTIFICATION' })
        assert.throws(() => defineNotification({ via: [], tries: 0 }), { code: 'E_INVALID_NOTIFICATION' })
        assert.throws(() => defineNotification({ via: [], queue: '' }), { code: 'E_INVALID_NOTIFICATION' })
        assert.ok(defineNotification({ via: ['mail'], mail: () => NoteMail.with() }))
    })
})
