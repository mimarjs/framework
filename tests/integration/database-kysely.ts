// The Kysely escape hatch on a real database: Kysely compiles, the framework runs, so queries take the current
// transaction, convert values like the framework's own and show in the query log. Run from database.test.ts, so it
// shares the test database with the other suites one after the other.
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { type Generated, sql } from 'kysely'
import { db } from 'mimarjs/db'
import { KyselyTransactionError, kysely } from 'mimarjs/db/kysely'
import { schema } from 'mimarjs/schema'
import { createTestApp, type TestApplication } from 'mimarjs/testing'
import { setup } from '../fixtures/app/bootstrap.ts'

interface Database {
    kysely_users: { id: Generated<number>; email: string; created_at: Temporal.Instant }
    kysely_orders: { id: Generated<number>; user_id: number; total: string; placed_at: Temporal.Instant }
}

const application = setup.create()

export function testKysely(name: string, env: Record<string, string>): void {
    describe(`kysely: ${name}`, () => {
        let instance: TestApplication
        const unit = <T>(work: () => Promise<T>) => instance.app.scope(work)
        const placed = Temporal.Instant.from('2026-03-01T09:30:00Z')

        before(async () => {
            instance = await createTestApp(application, { env: { LOG_CHANNEL: 'null', ...env } })
            await unit(async () => {
                await schema.dropIfExists('kysely_orders')
                await schema.dropIfExists('kysely_users')
                await schema.create('kysely_users', (table) => {
                    table.id()
                    table.string('email')
                    table.timestamp('created_at')
                })
                await schema.create('kysely_orders', (table) => {
                    table.id()
                    table.foreignId('user_id').constrained('kysely_users')
                    table.decimal('total', 10, 2)
                    table.timestamp('placed_at')
                })
                await db.table('kysely_users').insert([
                    { email: 'ada@example.com', created_at: placed },
                    { email: 'grace@example.com', created_at: placed },
                ])
                const [ada] = await db.table<{ id: number }>('kysely_users').where('email', 'ada@example.com').pluck('id')
                await db.table('kysely_orders').insert([
                    { user_id: ada, total: '12.50', placed_at: placed },
                    { user_id: ada, total: '7.25', placed_at: placed.add({ hours: 1 }) },
                ])
            })
        })
        after(async () => {
            await unit(async () => {
                await schema.dropIfExists('kysely_orders')
                await schema.dropIfExists('kysely_users')
            })
            await instance.app.close()
        })

        test('a query with a join returns rows, with values converted like the query builder converts them', async () => {
            const rows = await unit(() =>
                kysely<Database>()
                    .selectFrom('kysely_orders')
                    .innerJoin('kysely_users', 'kysely_users.id', 'kysely_orders.user_id')
                    .select(['kysely_orders.total', 'kysely_orders.placed_at', 'kysely_users.email'])
                    .orderBy('kysely_orders.placed_at')
                    .execute(),
            )
            assert.equal(rows.length, 2)
            assert.equal(rows[0]?.email, 'ada@example.com')
            assert.equal(Number(rows[0]?.total), 12.5)
            const builder = await unit(() => db.table('kysely_orders').orderBy('placed_at').pluck('placed_at'))
            assert.deepEqual(
                rows.map((row) => String(row.placed_at)),
                builder.map(String),
            )
        })

        test('inserts, updates and deletes report what they changed', async () => {
            await unit(async () => {
                const inserted = await kysely<Database>()
                    .insertInto('kysely_users')
                    .values({ email: 'linus@example.com', created_at: placed })
                    .executeTakeFirstOrThrow()
                assert.equal(inserted.numInsertedOrUpdatedRows, 1n)
                const updated = await kysely<Database>()
                    .updateTable('kysely_users')
                    .set({ email: 'torvalds@example.com' })
                    .where('email', '=', 'linus@example.com')
                    .executeTakeFirstOrThrow()
                assert.equal(updated.numUpdatedRows, 1n)
                const deleted = await kysely<Database>()
                    .deleteFrom('kysely_users')
                    .where('email', '=', 'torvalds@example.com')
                    .executeTakeFirstOrThrow()
                assert.equal(deleted.numDeletedRows, 1n)
            })
        })

        test('queries run in the current transaction and roll back with it', async () => {
            await unit(async () => {
                await assert.rejects(
                    db.transaction(async () => {
                        await kysely<Database>()
                            .insertInto('kysely_users')
                            .values({ email: 'gone@example.com', created_at: placed })
                            .execute()
                        assert.equal(await db.table('kysely_users').where('email', 'gone@example.com').count(), 1)
                        throw new Error('roll back')
                    }),
                    /roll back/,
                )
                assert.equal(await db.table('kysely_users').where('email', 'gone@example.com').count(), 0)
            })
        })

        test("Kysely's own transactions point at db.transaction()", async () => {
            await unit(async () => {
                await assert.rejects(
                    kysely<Database>()
                        .transaction()
                        .execute(async () => {}),
                    (error: Error) =>
                        error instanceof KyselyTransactionError && /db\.transaction\(async \(\) => \{ … \}\)/.test(error.message),
                )
            })
        })

        test('raw sql and streams run through the bridge', async () => {
            await unit(async () => {
                const { rows } = await sql<{ n: number }>`select count(*) as n from kysely_orders`.execute(kysely<Database>())
                assert.equal(Number(rows[0]?.n), 2)
                const totals: number[] = []
                for await (const row of kysely<Database>().selectFrom('kysely_orders').select('total').orderBy('id').stream(1)) {
                    totals.push(Number(row.total))
                }
                assert.deepEqual(totals, [12.5, 7.25])
            })
        })

        test('its queries are in the query log, so expectQueryCount counts them', async () => {
            await unit(() => instance.expectQueryCount(1, () => kysely<Database>().selectFrom('kysely_users').selectAll().execute()))
        })

        test('outside a unit of work kysely() says where it can be called', () => {
            assert.throws(() => kysely<Database>(), /kysely\(\)/)
        })
    })
}
