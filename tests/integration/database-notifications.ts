// Stored and queued notifications on a real database: the table `notifications.createTable()` makes, rows whose data
// is JSON and whose read state is a nullable timestamp, one recipient's rows found by its table and key, and queued
// deliveries that find their recipient again on the worker. Run from database.test.ts, so it shares the test database
// with the other suites one after the other.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { Application } from 'mimarjs'
import { MailManager } from 'mimarjs/mail'
import { DatabaseNotification, notifications, notify } from 'mimarjs/notification'
import { queue } from 'mimarjs/queue'
import { schema } from 'mimarjs/schema'
import { createTestApp, type TestApplication } from 'mimarjs/testing'
import { User } from '../fixtures/notification-app/app/models/user.ts'
import { InvoicePaid } from '../fixtures/notification-app/app/notifications/invoice-paid.ts'
import { OrderShipped } from '../fixtures/notification-app/app/notifications/order-shipped.ts'

const basePath = join(import.meta.dirname, '..', 'fixtures', 'notification-app')

/** The suite on the database `env` points at (DATABASE_URL, or the DB_ variables). */
export function testDatabaseNotifications(name: string, env: Record<string, string>): void {
    describe(`database notifications: ${name}`, () => {
        let instance: TestApplication
        const unit = <T>(work: () => Promise<T>) => instance.app.scope(work, 'test')
        const drop = async () => {
            for (const table of ['notifications', 'users', 'jobs', 'failed_jobs', 'job_batches']) await schema.dropIfExists(table)
        }

        before(async () => {
            instance = await createTestApp(Application.configure({ basePath }).create(), {
                env: {
                    LOG_CHANNEL: 'null',
                    CACHE_STORE: 'memory',
                    QUEUE_CONNECTION: 'database',
                    MAIL_FROM_ADDRESS: 'shop@example.com',
                    ...env,
                },
            })
            await unit(async () => {
                await drop()
                await schema.create('users', (table) => {
                    table.id()
                    table.string('name')
                    table.string('email')
                    table.boolean('wants_email')
                })
                await notifications.createTable()
                await queue.createTables()
            })
        })
        after(async () => {
            await unit(drop)
            await instance.app.close()
        })

        test('notifications.createTable() makes the table with its key and the index by recipient', async () => {
            await unit(async () => {
                assert.equal(await schema.hasIndex('notifications', ['id'], 'primary'), true)
                assert.equal(await schema.hasIndex('notifications', ['notifiable_type', 'notifiable_id']), true)
                assert.deepEqual((await schema.columns('notifications')).map((column) => column.name).sort(), [
                    'created_at',
                    'data',
                    'id',
                    'notifiable_id',
                    'notifiable_type',
                    'read_at',
                    'type',
                ])
            })
        })

        test('stored rows keep their data as JSON and their read state, and each recipient reads only its own', async () => {
            await unit(async () => {
                const ada = await User.create({ name: 'Ada Lovelace', email: 'ada@example.com', wantsEmail: false })
                const grace = await User.create({ name: 'Grace Hopper', email: 'grace@example.com', wantsEmail: false })
                for (const invoiceId of [1, 2, 3]) {
                    await notify(ada, InvoicePaid.with({ invoiceId, amount: `${invoiceId}.00` }))
                    instance.travel('1 minute')
                }
                await notify(grace, InvoicePaid.with({ invoiceId: 4, amount: '4.00' }))

                const mine = notifications.for(ada)
                const latest = await mine.latest().get()
                assert.deepEqual(
                    latest.map((row) => row.data),
                    [
                        { invoiceId: 3, amount: '3.00' },
                        { invoiceId: 2, amount: '2.00' },
                        { invoiceId: 1, amount: '1.00' },
                    ],
                )
                assert.deepEqual(
                    latest.map((row) => [row.type, row.notifiableType, row.notifiableId]),
                    Array.from({ length: 3 }, () => ['invoices.paid', 'users', String(ada.id)]),
                )
                const page = await mine.latest().paginate(2, { page: 2 })
                assert.equal(page.total, 3)
                assert.deepEqual(
                    page.data.map((row) => row.data.invoiceId),
                    [1],
                )

                assert.equal(await mine.markAsRead(latest[0]!.id), 1)
                assert.equal(await mine.unreadCount(), 2)
                assert.ok((await mine.find(latest[0]!.id))?.readAt instanceof Temporal.Instant)
                assert.equal(await mine.markAsRead('all'), 2)
                assert.equal(await mine.markAsUnread([latest[2]!.id]), 1)
                assert.deepEqual(
                    (await mine.unread().get()).map((row) => row.data.invoiceId),
                    [1],
                )
                assert.equal(await notifications.for(grace).unreadCount(), 1)
                assert.equal(await mine.delete('all'), 3)
                assert.equal(await DatabaseNotification.query().count(), 1)
                assert.equal(await notifications.for(grace).delete('all'), 1)
            })
        })

        test('a queued notification is a job per recipient and channel, and the worker reads the recipient again', async () => {
            await unit(async () => {
                const ada = await User.create({ name: 'Ada Lovelace', email: 'ada@example.com', wantsEmail: true })
                const grace = await User.create({ name: 'Grace Hopper', email: 'grace@example.com', wantsEmail: true })
                await notify([ada, grace], OrderShipped.with({ orderId: 9 }))
                assert.equal(await queue.size('notifications'), 4)
                await grace.delete()
            })
            await instance.work({ stopWhenEmpty: true, queues: ['notifications'] })
            await unit(async () => {
                assert.deepEqual(
                    instance
                        .resolve(MailManager)
                        .transport('array')
                        .messages.map((message) => message.to[0]?.address),
                    ['ada@example.com'],
                    'the deleted recipient got nothing',
                )
                const rows = await DatabaseNotification.query().get()
                assert.deepEqual(
                    rows.map((row) => [row.type, row.data]),
                    [['OrderShipped', { orderId: 9 }]],
                )
                assert.equal(await queue.size('notifications'), 0)
            })
        })
    })
}
