// The `database` session driver on a real database: the session conformance suite, the table `session.createTable()`
// makes, what a request records in it, pruning, and saves from several processes. Run from database.test.ts, so it
// shares the test database with the other suites one after the other.
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { Encrypter } from 'mimarjs/crypt'
import { DatabaseManager, db } from 'mimarjs/db'
import { HttpResponse, json } from 'mimarjs/http'
import { schema } from 'mimarjs/schema'
import { DatabaseSessionStore, SessionManager, session, sessionIdPattern, userSessionKey } from 'mimarjs/session'
import { createTestApp, type TestApplication } from 'mimarjs/testing'
import { testSessionDriver } from 'mimarjs/testing/conformance'
import { setup } from '../fixtures/app/bootstrap.ts'

const application = setup
    .withRouting((routing) => {
        routing.web((route) => {
            route.post('/cart', async () => {
                session.put('cart', [...session.get<number[]>('cart', []), 1])
                return json(session.get('cart'))
            })
            route.get('/cart', () => json(session.get('cart') ?? null))
            // What authentication keeps in the session for a signed-in user, written here without it.
            route.post('/sign-in/{id}', (request) => {
                const id = request.param('id')
                session.put(userSessionKey, { id: /^\d+$/.test(id) ? Number(id) : id, password: 'digest' })
                return json(true)
            })
            route.post('/sign-out', () => {
                session.forget(userSessionKey)
                return json(true)
            })
        })
    })
    .create()

/** The suite on the database `env` points at (DATABASE_URL, or the DB_ variables). */
export function testDatabaseSessions(name: string, env: Record<string, string>): void {
    describe(`database sessions: ${name}`, () => {
        let instance: TestApplication
        const connection = () => instance.resolve(DatabaseManager).connection()
        const unit = <T>(work: () => Promise<T>) => instance.app.scope(work)

        before(async () => {
            instance = await createTestApp(application, { env: { LOG_CHANNEL: 'null', SESSION_DRIVER: 'database', ...env } })
            await unit(async () => {
                await schema.dropIfExists('sessions')
                await session.createTable()
            })
        })
        after(async () => {
            await unit(() => schema.dropIfExists('sessions'))
            await instance.app.close()
        })

        testSessionDriver(
            `database (${name})`,
            (context) =>
                new DatabaseSessionStore({ connection, table: 'sessions', lifetime: context.config.lifetime, clock: context.clock }),
            { scope: unit },
        )

        test('session.createTable() makes the table with its key and indexes', async () => {
            await unit(async () => {
                const columns = (await schema.columns('sessions')).map((column) => column.name).sort()
                assert.deepEqual(columns, ['id', 'ip_address', 'last_activity', 'payload', 'user_agent', 'user_id'])
                assert.equal(await schema.hasIndex('sessions', ['id'], 'primary'), true)
                assert.equal(await schema.hasIndex('sessions', ['user_id']), true)
                assert.equal(await schema.hasIndex('sessions', ['last_activity']), true)
            })
        })

        test("a request keeps its session in the table, with the client's address and browser", async () => {
            await unit(() => db.table('sessions').all().delete())
            const client = instance.withIp('203.0.113.9').withHeaders({ 'user-agent': 'Conformance/1.0' })
            ;(await client.post('/cart')).assertOk().assertJson([1])
            ;(await client.post('/cart')).assertOk().assertJson([1, 1])
            ;(await client.get('/cart')).assertJson([1, 1])
            await unit(async () => {
                const rows = await db.table('sessions').get()
                assert.equal(rows.length, 1)
                const [row] = rows as { id: string; ip_address: string; user_agent: string; payload: string; user_id: unknown }[]
                assert.match(row!.id, sessionIdPattern)
                assert.equal(row!.ip_address, '203.0.113.9')
                assert.equal(row!.user_agent, 'Conformance/1.0')
                assert.equal(row!.user_id, null)
                assert.deepEqual(JSON.parse(row!.payload).cart, [1, 1])
            })
        })

        test("the row holds the signed-in user's id while the session has one", async () => {
            await unit(() => db.table('sessions').all().delete())
            const userId = () => unit(async () => (await db.table('sessions').first())?.user_id ?? null)
            await instance.post('/cart')
            assert.equal(await userId(), null)
            await instance.post('/sign-in/42')
            assert.equal(Number(await userId()), 42)
            await instance.post('/sign-out')
            assert.equal(await userId(), null)
            // A key the column cannot hold, a UUID, leaves it empty.
            await instance.post('/sign-in/9b2f6c1e-5f43-4d0a-9a51-1c2d3e4f5a6b')
            assert.equal(await userId(), null)
        })

        test('prune() removes the sessions idle for longer than the lifetime, and only those', async () => {
            const store = new DatabaseSessionStore({
                connection,
                table: 'sessions',
                lifetime: instance.config.session.lifetime,
                clock: instance.clock,
            })
            await unit(async () => {
                await db.table('sessions').all().delete()
                await store.write('a'.repeat(40), { n: 1 })
                instance.travel('100 minutes')
                await store.write('b'.repeat(40), { n: 2 })
                instance.travel('30 minutes')
                assert.equal(await store.prune(), 1)
                assert.equal(await store.read('a'.repeat(40)), null)
                assert.deepEqual(await store.read('b'.repeat(40)), { n: 2 })
                await store.destroy('b'.repeat(40))
                assert.equal(await db.table('sessions').count(), 0)
            })
            instance.travelBack()
        })

        test("saves from several processes on one session keep each other's writes", async () => {
            // Each manager stands for a process: they share nothing but the database, so only the row lock orders their saves.
            const managers = Array.from(
                { length: 4 },
                () =>
                    new SessionManager({
                        config: instance.config.session,
                        basePath: instance.app.basePath,
                        clock: instance.clock,
                        encrypter: instance.resolve(Encrypter),
                        database: () => connection(),
                    }),
            )
            await unit(async () => {
                const { value } = await managers[0]!.seed({ shared: 0 })
                const sessions = await Promise.all(managers.map((manager) => manager.open(value)))
                await Promise.all(
                    sessions.map((opened, index) => {
                        opened.put(`key${index}`, index)
                        if (index === 0) opened.forget('shared')
                        return managers[index]!.save(opened, new HttpResponse(204, { kind: 'empty' }))
                    }),
                )
                const data = (await managers[0]!.open(value)).all()
                for (let index = 0; index < managers.length; index++) assert.equal(data[`key${index}`], index)
                assert.equal(data.shared, undefined)
            })
        })
    })
}
