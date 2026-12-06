// refreshDatabase against real databases: the test database is built once per process and reused while the migrations
// are unchanged; each test runs in a transaction that is rolled back; application transactions inside it are savepoints
// whose after-commit callbacks run when they are released; and on PostgreSQL and MySQL each test process holds a
// numbered copy of its own. SQLite always runs; PostgreSQL and MySQL run when TEST_DATABASES names them, against
// TEST_POSTGRES_URL and TEST_MYSQL_URL. The copies (mimar_test_1, …) are created on the server when missing.
import assert from 'node:assert/strict'
import { type ChildProcess, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { after, describe, test } from 'node:test'
import { Application } from 'mimarjs'
import { db, UniqueConstraintError } from 'mimarjs/db'
import { defineFactory, defineSeeder } from 'mimarjs/factory'
import { json } from 'mimarjs/http'
import { belongsTo, column, hasMany, Model } from 'mimarjs/model'
import { schema } from 'mimarjs/schema'
import { createTestApp, type TestApplication } from 'mimarjs/testing'
import { type TestDatabaseLease, TestDatabases } from '../../src/testing/database.ts'

const framework = join(import.meta.dirname, '..', '..')
const selected = new Set((process.env.TEST_DATABASES ?? 'sqlite').split(',').map((name) => name.trim()))
const servers: { kind: string; url: string | undefined }[] = [
    { kind: 'sqlite', url: undefined },
    ...(selected.has('postgres')
        ? [{ kind: 'pgsql', url: process.env.TEST_POSTGRES_URL ?? 'postgres://mimar:mimar@127.0.0.1:55432/mimar_test' }]
        : []),
    ...(selected.has('mysql')
        ? [{ kind: 'mysql', url: process.env.TEST_MYSQL_URL ?? 'mysql://mimar:mimar@127.0.0.1:53306/mimar_test' }]
        : []),
]

const roots: string[] = []
after(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true })
})

const migration = `import { defineMigration, schema } from 'mimarjs/schema'

export default defineMigration(async () => {
    await schema.create('users', (table) => {
        table.id()
        table.string('name')
        table.string('email').unique()
    })
    await schema.create('posts', (table) => {
        table.id()
        table.foreignId('user_id').constrained()
        table.string('title')
        table.string('status')
    })
})
`

/** An application folder with the migration, whose files import mimarjs. */
function skeleton(files: Record<string, string> = {}): string {
    const root = mkdtempSync(join(tmpdir(), 'mimar-test-database-'))
    roots.push(root)
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'app', private: true, type: 'module' }))
    mkdirSync(join(root, 'node_modules'))
    symlinkSync(framework, join(root, 'node_modules', 'mimarjs'), 'junction')
    // The drivers' packages, which the application looks for in its own folder.
    for (const name of ['pg', 'mysql2'])
        symlinkSync(realpathSync(join(framework, 'node_modules', name)), join(root, 'node_modules', name), 'junction')
    for (const [path, content] of Object.entries({
        'database/migrations/2026_01_01_000000_create_users_and_posts.ts': migration,
        ...files,
    })) {
        mkdirSync(join(root, path, '..'), { recursive: true })
        writeFileSync(join(root, path), content)
    }
    return root
}

class User extends Model('users', { id: column.id(), name: column.string(), email: column.string() }) {
    override relations() {
        return { posts: hasMany(() => Post) }
    }
}

class Post extends Model('posts', {
    id: column.id(),
    userId: column.foreignId(),
    title: column.string(),
    status: column.enum(['draft', 'published']),
}) {
    override relations() {
        return { user: belongsTo(() => User) }
    }
}

const users = defineFactory(User, (fake) => ({ name: fake.name(), email: fake.unique.email() }))
const posts = defineFactory(Post, (fake) => ({ title: fake.sentence(3), status: 'draft' }))

const root = skeleton()
const application = Application.configure({ basePath: root })
    .withRouting((routing) =>
        routing.api((route) => {
            route.get('/users', async () => json({ users: await db.table('users').count() }))
            route.post('/users', async () => {
                await db.transaction(() => db.table('users').insert({ name: 'From a request', email: 'request@example.com' }))
                return json({ created: true })
            })
        }),
    )
    .create()

const envFor = (url: string | undefined) => ({ LOG_CHANNEL: 'null', ...(url === undefined ? {} : { DATABASE_URL: url }) })

/** One test as defineTests runs it: a fresh application, the test database held, the body in the test's scope. */
async function inTest(
    databases: TestDatabases,
    url: string | undefined,
    body: (app: TestApplication, lease: TestDatabaseLease) => Promise<void>,
    notes: string[] = [],
): Promise<TestDatabaseLease> {
    const instance = await createTestApp(application, { env: envFor(url) })
    const lease = await databases.hold(instance.app, (note) => notes.push(note))
    try {
        await instance.app.scope(() => body(instance, lease), 'test')
    } finally {
        await lease.release()
        await instance.app.close()
    }
    return lease
}

for (const { kind, url } of servers) {
    describe(`refreshDatabase on ${kind}`, () => {
        const databases = new TestDatabases()
        after(() => databases.close())

        test('the database is prepared once per process; each test starts from it, and its writes are rolled back', async () => {
            const first = await inTest(databases, url, async (app) => {
                assert.deepEqual(app.queryLog(), [], 'preparing the database is not part of the test')
                await app.createMany(users, 2)
                await app.assertDatabaseCount(User, 2)
            })
            if (kind === 'sqlite') assert.deepEqual([first.database, first.built], [':memory:', true])
            else assert.match(first.database, /^mimar_test_\d+$/)
            const second = await inTest(databases, url, async (app) => {
                await app.assertDatabaseEmpty(User)
            })
            assert.deepEqual([second.database, second.built], [first.database, false])
        })

        test('requests and other units of work of the application run in the test transaction', async () => {
            await inTest(databases, url, async (app) => {
                await app.create(users)
                ;(await app.get('/api/users')).assertOk().assertJson({ users: 1 })
                ;(await app.post('/api/users')).assertOk()
                await app.assertDatabaseHas(User, { email: 'request@example.com' })
                assert.equal(await app.app.scope(() => User.query().count(), 'job'), 2)
            })
        })

        test('an application transaction is a savepoint: a failure undoes only its own writes', async () => {
            await inTest(databases, url, async (app) => {
                const user = await app.create(users)
                assert.equal(db.inTransaction(), false, 'the test transaction is not one of the application')
                await assert.rejects(
                    db.transaction(async () => {
                        assert.equal(db.inTransaction(), true)
                        await posts.for('user', user).create({ title: 'Undone' })
                        throw new Error('changed my mind')
                    }),
                    { message: 'changed my mind' },
                )
                await db.transaction(async () => {
                    await posts.for('user', user).create({ title: 'Kept' })
                    await db
                        .transaction(async () => {
                            await posts.for('user', user).create({ title: 'Undone too' })
                            throw new Error('inner')
                        })
                        .catch(() => {})
                })
                assert.deepEqual(await Post.query().orderBy('id').pluck('title'), ['Kept'])
            })
        })

        test('after-commit callbacks run when the outermost application transaction is released, never after a rollback', async () => {
            await inTest(databases, url, async () => {
                const calls: string[] = []
                await db.afterCommit(() => calls.push('outside a transaction: at once'))
                await db.transaction(async () => {
                    await db.afterCommit(() => calls.push('outer'))
                    await db.transaction(async () => {
                        await db.afterCommit(() => calls.push('inner'))
                    })
                    assert.deepEqual(calls, ['outside a transaction: at once'], 'not while the outermost one is open')
                })
                assert.deepEqual(calls, ['outside a transaction: at once', 'outer', 'inner'])
                await db
                    .transaction(async () => {
                        await db.afterCommit(() => calls.push('rolled back'))
                        throw new Error('no')
                    })
                    .catch(() => {})
                await db.transaction(async () => {
                    await db
                        .transaction(async () => {
                            await db.afterCommit(() => calls.push('in a savepoint rolled back'))
                            throw new Error('no')
                        })
                        .catch(() => {})
                })
                assert.equal(calls.length, 3)
            })
        })

        test('a failed statement leaves the test transaction usable, as it leaves a database outside one', async () => {
            await inTest(databases, url, async (app) => {
                await User.create({ name: 'Ada', email: 'ada@example.com' })
                await assert.rejects(User.create({ name: 'Ada again', email: 'ada@example.com' }), UniqueConstraintError)
                await User.create({ name: 'Grace', email: 'grace@example.com' })
                await app.assertDatabaseCount(User, 2)
            })
        })

        test('outsideTransaction: outside the application transactions is the test transaction; inside one, another connection', async () => {
            await inTest(databases, url, async (app) => {
                await db.outsideTransaction(() => User.create({ name: 'Ada', email: 'ada@example.com' }))
                await app.assertDatabaseCount(User, 1)
                const inside = db.transaction(() =>
                    db.outsideTransaction(async () => [
                        await User.query().count(),
                        await db.outsideTransaction(() => User.query().count()),
                    ]),
                )
                if (kind === 'sqlite') await assert.rejects(inside, { code: 'E_UNSUPPORTED_BY_DATABASE' })
                else assert.deepEqual(await inside, [0, 0], 'another connection sees only what is committed, nested calls too')
            })
        })

        test('transactions that overlap end innermost first', async () => {
            await inTest(databases, url, async (app) => {
                const user = await app.create(users)
                const opened = Promise.withResolvers<void>()
                const ended: string[] = []
                await Promise.all([
                    db
                        .transaction(async () => {
                            await posts.for('user', user).create({ title: 'First' })
                            // The second transaction's savepoint is open now, made after this one's.
                            await opened.promise
                        })
                        .then(() => ended.push('first')),
                    db
                        .transaction(async () => {
                            opened.resolve()
                            await posts.for('user', user).create({ title: 'Second' })
                            await sleep(20)
                        })
                        .then(() => ended.push('second')),
                ])
                assert.deepEqual(ended, ['second', 'first'], 'the first waited for the second to end')
                await app.assertDatabaseCount(Post, 2)
            })
        })

        test('queryLog lists the statements; expectQueryCount fails with the statements that ran', async () => {
            await inTest(databases, url, async (app) => {
                const user = await app.create(users)
                const before = app.queryLog().length
                const count = await app.expectQueryCount(1, () => Post.query().where('userId', user.id).count())
                assert.equal(count, 0)
                assert.equal(app.queryLog().length, before + 1)
                await app.expectQueryCount(1, () =>
                    db.transaction(() => db.table('users').where('id', user.id).update({ name: 'Renamed' })),
                )
                assert.ok(
                    app.queryLog().every((event) => !/^(begin|start|commit|rollback|savepoint|release)/i.test(event.sql)),
                    'transaction control is left out',
                )
                await assert.rejects(
                    app.expectQueryCount(1, async () => {
                        await User.query().count()
                        await Post.query().count()
                    }),
                    (error: Error) => {
                        assert.match(
                            error.message,
                            /^Expected 1 query, but 2 queries ran:\n {2}1\. select count\(\*\).+users.*\n {2}2\. select count\(\*\).+posts/,
                        )
                        return true
                    },
                )
                await assert.rejects(
                    app.expectQueryCount(2, async () => {}),
                    { message: 'Expected 2 queries, but none ran' },
                )
            })
        })

        test('the database assertions name the table, and for a missing row the rows closest to it', async () => {
            await inTest(databases, url, async (app) => {
                const user = await app.create(users, { email: 'ada@example.com' })
                const [hello, other] = await app.createMany(posts.for('user', user).sequence({ title: 'Hello' }, { title: 'Other' }), 2)
                await app.assertDatabaseHas(Post, { title: 'Hello', status: 'draft', userId: user.id })
                await app.assertDatabaseHas('users', { email: 'ada@example.com' })
                await app.assertDatabaseMissing(Post, { status: 'published' })
                await app.assertDatabaseCount(Post, 2)
                await app.assertModelExists(hello!)
                await assert.rejects(app.assertDatabaseHas(Post, { title: 'Hello', status: 'published' }), {
                    message: `Expected a row in posts with { title: 'Hello', status: 'published' }, but there is none. posts has 2 rows; the closest:\n  { id: ${hello!.id}, title: 'Hello', status: 'draft' }\n  { id: ${other!.id}, title: 'Other', status: 'draft' }`,
                })
                await assert.rejects(app.assertDatabaseHas('users', { email: 'grace@example.com' }), {
                    message: `Expected a row in users with { email: 'grace@example.com' }, but there is none. users has 1 row:\n  { email: 'ada@example.com' }`,
                })
                await assert.rejects(app.assertDatabaseMissing(Post, { status: 'draft' }), {
                    message: `Expected no row in posts with { status: 'draft' }, but found 2:\n  { id: ${hello!.id}, status: 'draft' }\n  { id: ${other!.id}, status: 'draft' }`,
                })
                await assert.rejects(app.assertDatabaseCount(Post, 3), { message: 'Expected 3 rows in posts, but it has 2.' })
                await assert.rejects(app.assertDatabaseEmpty(Post), { message: 'Expected posts to be empty, but it has 2 rows.' })
                await assert.rejects(app.assertModelMissing(hello!), {
                    message: `Expected Post ${hello!.id} to be gone from posts, but it is still there.`,
                })
                await hello!.delete()
                await app.assertModelMissing(hello!)
                await assert.rejects(app.assertModelExists(hello!), {
                    message: `Expected Post ${hello!.id} to be in posts, but no row there has id ${hello!.id}.`,
                })
                await Post.query().all().delete()
                await assert.rejects(app.assertDatabaseHas(Post, { title: 'Hello' }), {
                    message: `Expected a row in posts with { title: 'Hello' }, but there is none. posts is empty.`,
                })
                await assert.rejects(app.assertDatabaseHas({} as never, {}), {
                    code: 'E_INVALID_ASSERTION',
                    message: `assertDatabaseHas() takes a model (Post) or a table name ('post_tag'), not {}.`,
                })
            })
        })

        test('app.create, app.createMany and app.seed', async () => {
            await inTest(databases, url, async (app) => {
                const user = await app.create(users)
                const many = await app.createMany(posts, 3, { userId: user.id })
                assert.equal(many.length, 3)
                const two = await app.create(users.count(2))
                assert.equal(two.length, 2)
                const ran = await app.seed(defineSeeder('demo', () => users.create({ email: 'seeded@example.com' })))
                assert.deepEqual(ran, ['demo'])
                await app.assertDatabaseCount(User, 4)
                await app.assertDatabaseHas(User, { email: 'seeded@example.com' })
            })
        })

        test('a test that commits (MySQL commits around schema changes) makes the next test rebuild the database', async () => {
            await inTest(databases, url, async (app) => {
                await app.create(users)
                await schema.create('scratch', (table) => {
                    table.id()
                })
            })
            const notes: string[] = []
            const next = await inTest(
                databases,
                url,
                async (app) => {
                    assert.equal(await schema.hasTable('scratch'), false)
                    await app.assertDatabaseEmpty(User)
                },
                notes,
            )
            if (kind === 'mysql') {
                assert.equal(next.built, true)
                assert.deepEqual(notes, [`Rebuilt the test database ${next.database}: a test before this one committed what it wrote.`])
            } else {
                assert.deepEqual([next.built, notes], [false, []])
            }
        })

        test('defineTests runs each test on the test database and rolls it back', async () => {
            const project = skeleton({
                'tests/app.test.ts': `import { join } from 'node:path'
import { Application } from 'mimarjs'
import { db } from 'mimarjs/db'
import { json } from 'mimarjs/http'
import { defineTests } from 'mimarjs/testing'

const app = Application.configure({ basePath: join(import.meta.dirname, '..') })
    .withRouting((routing) => routing.api((route) => {
        route.get('/users', async () => json({ users: await db.table('users').count() }))
    }))
    .create()

const test = defineTests(app, { env: ${JSON.stringify(envFor(url))}, refreshDatabase: true })

test('a test writes rows, and its requests see them', async (app) => {
    await db.table('users').insert({ name: 'Ada', email: 'ada@example.com' })
    ;(await app.get('/api/users')).assertJson({ users: 1 })
})

test('the next test starts from the empty database', async (app) => {
    await app.assertDatabaseEmpty('users')
})
`,
            })
            // Without the runner's context variable, the child runs its file as a test run of its own.
            const { NODE_TEST_CONTEXT: _context, ...env } = process.env
            const { code, output } = await finished(
                spawn(process.execPath, ['--test', '--conditions=mimar-source', join('tests', 'app.test.ts')], { cwd: project, env }),
            )
            assert.equal(code, 0, output)
            assert.match(output, /pass 2/)
        })
    })
}

/** Runs a child process to its end, collecting its output. */
async function finished(child: ChildProcess): Promise<{ code: number | null; output: string }> {
    let output = ''
    child.stdout?.on('data', (chunk) => {
        output += String(chunk)
    })
    child.stderr?.on('data', (chunk) => {
        output += String(chunk)
    })
    const code = await new Promise<number | null>((resolve) => child.on('close', resolve))
    return { code, output }
}

/** A process that holds the test database of the folder's application, says which one, and lets go when told. */
const leaseScript = `import { Application } from 'mimarjs'
import { db } from 'mimarjs/db'
import { createTestApp } from 'mimarjs/testing'

const { TestDatabases } = await import(${JSON.stringify(pathToFileURL(join(framework, 'src', 'testing', 'database.ts')).href)})
const instance = await createTestApp(Application.configure({ basePath: import.meta.dirname }).create(), {
    env: { LOG_CHANNEL: 'null', DATABASE_URL: process.env.TEST_URL },
})
const databases = new TestDatabases()
const lease = await databases.hold(instance.app)
const users = await instance.app.scope(() => db.table('users').count(), 'test')
process.stdout.write(JSON.stringify({ database: lease.database, built: lease.built, users }) + '\\n')
if (process.argv.includes('--wait')) await new Promise((resolve) => process.stdin.on('end', resolve).resume())
await lease.release()
await instance.app.close()
await databases.close()
`

interface Held {
    readonly database: string
    readonly built: boolean
    readonly users: number
}

/** Starts a lease process; `held` settles with its report, `done` when it has exited. */
function lease(project: string, url: string, wait = false): { held: Promise<Held>; release(): void; done: Promise<string> } {
    const child = spawn(process.execPath, ['--conditions=mimar-source', 'lease.ts', ...(wait ? ['--wait'] : [])], {
        cwd: project,
        env: { ...process.env, TEST_URL: url },
    })
    const report = Promise.withResolvers<Held>()
    let stdout = ''
    child.stdout.on('data', (chunk) => {
        stdout += String(chunk)
        const line = stdout.split('\n')[0]
        if (stdout.includes('\n') && line !== undefined) report.resolve(JSON.parse(line) as Held)
    })
    const done = finished(child).then(({ code, output }) => {
        report.reject(new Error(`The lease process ended without a report (${code}):\n${output}`))
        if (code !== 0) throw new Error(`The lease process failed (${code}):\n${output}`)
        return output
    })
    // A failure reaches the test through `held` first; `done` repeats it.
    done.catch(() => {})
    return { held: report.promise, release: () => child.stdin.end(), done }
}

for (const { kind, url } of servers) {
    if (url === undefined) continue
    describe(`test database copies on ${kind}`, () => {
        test('four processes at once each hold a copy of their own', async () => {
            const project = skeleton({ 'lease.ts': leaseScript })
            const processes = Array.from({ length: 4 }, () => lease(project, url, true))
            const held = await Promise.all(processes.map((each) => each.held))
            for (const each of processes) each.release()
            await Promise.all(processes.map((each) => each.done))
            const names = held.map((each) => each.database)
            assert.equal(new Set(names).size, 4, `each process has its own copy: ${names.join(', ')}`)
            for (const name of names) assert.match(name, /^mimar_test_\d+$/)
            assert.ok(held.every((each) => each.users === 0))
        })

        test('a copy is reused while the migrations are unchanged, and rebuilt when one changes', async () => {
            const project = skeleton({ 'lease.ts': leaseScript })
            const once = async () => {
                const child = lease(project, url)
                const held = await child.held
                await child.done
                return held
            }
            const first = await once()
            const second = await once()
            assert.deepEqual([second.database, second.built], [first.database, false])
            writeFileSync(
                join(project, 'database/migrations/2026_01_02_000000_create_tags.ts'),
                `import { defineMigration, schema } from 'mimarjs/schema'

export default defineMigration(async () => {
    await schema.create('tags', (table) => {
        table.id()
        table.string('name')
    })
})
`,
            )
            const changed = await once()
            assert.deepEqual([changed.database, changed.built], [first.database, true])
            const again = await once()
            assert.deepEqual([again.database, again.built], [first.database, false])
        })
    })
}
