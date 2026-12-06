// The database layer inside an application: the `db` helper, configuration, startup checks and db:show.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { StartupError } from 'mimarjs'
import { db, sql } from 'mimarjs/db'
import { createTestApp } from 'mimarjs/testing'
import { app as fixture } from '../fixtures/app/bootstrap.ts'

const env = { LOG_CHANNEL: 'null', DB_DATABASE: ':memory:' }

describe('the db helper', () => {
    test('runs raw SQL and transactions on the default connection', async () => {
        const app = await createTestApp(fixture, { env })
        try {
            const titles = await app.app.scope(async () => {
                await db.execute(sql`create table posts (id integer primary key, title text not null)`)
                await db.transaction(async () => {
                    assert.equal(db.inTransaction(), true)
                    await db.execute(sql`insert into posts (title) values (${'First'})`)
                    await db.afterCommit(async () => {
                        await db.execute(sql`insert into posts (title) values (${'After commit'})`)
                    })
                })
                assert.equal(db.inTransaction(), false)
                const count = await db.selectOne<{ total: number }>(sql`select count(*) as total from posts`)
                assert.equal(count?.total, 2)
                assert.equal(await db.selectOne(sql`select * from posts where id = ${99}`), null)
                const rows: string[] = []
                for await (const row of db.cursor<{ title: string }>(sql`select title from posts order by id`)) rows.push(row.title)
                return rows
            })
            assert.deepEqual(titles, ['First', 'After commit'])
        } finally {
            await app.app.close()
        }
    })

    test('needs a unit of work', async () => {
        await assert.rejects(db.select(sql`select 1`), /db\.select\(\) was called outside an application scope/)
    })

    test('names a connection for a block of work', async () => {
        const app = await createTestApp(fixture, { env })
        try {
            await app.app.scope(async () => {
                assert.throws(
                    () => db.usingConnection('reporting', () => {}),
                    /no database connection named "reporting". The connections are: default/,
                )
                await db.usingConnection('default', async () => {
                    assert.equal((await db.select(sql`select 1 as one`))[0]?.one, 1)
                })
            })
        } finally {
            await app.app.close()
        }
    })
})

describe('database configuration', () => {
    test('a bad database setting stops the application with the fix', async () => {
        await assert.rejects(createTestApp(fixture, { env: { ...env, DB_CONNECTION: 'oracle' } }), (error: unknown) => {
            assert.ok(error instanceof StartupError)
            assert.deepEqual(
                error.problems.map((problem) => problem.code),
                ['E_DATABASE_CONFIG'],
            )
            assert.match(error.message, /The database connection "default" uses the driver "oracle", which does not exist/)
            return true
        })
        await assert.rejects(
            createTestApp(fixture, { env: { ...env, DATABASE_URL: 'redis://localhost' } }),
            /has a URL starting with "redis:"/,
        )
    })

    test('db:show describes the connection', async () => {
        const app = await createTestApp(fixture, { env })
        try {
            const result = (await app.command('db:show')).assertSuccessful()
            assert.match(result.output, /Connection\s+default \(default\)/)
            assert.match(result.output, /Driver\s+sqlite/)
            assert.match(result.output, /Version\s+SQLite 3\.\d+/)
            const report = JSON.parse((await app.command('db:show --json')).assertSuccessful().output) as Record<string, unknown>
            assert.equal(report.driver, 'sqlite')
            assert.equal(report.database, ':memory:')
            assert.equal(report.reachable, true)
            ;(await app.command('db:show --connection=reporting')).assertFailed()
        } finally {
            await app.app.close()
        }
    })
})
