import assert from 'node:assert/strict'
import diagnostics from 'node:diagnostics_channel'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { describe, test } from 'node:test'
import type { DatabaseConfig } from '../../src/config/index.ts'
import { openScope, type ScopeApplication } from '../../src/scope/index.ts'
import { systemClock } from '../../src/support/index.ts'
import type { Connection, DatabaseFailure, Driver, QueryResult, Row } from '../../src/db/contract.ts'
import { QueryError, TransactionClosedError, UnknownConnectionError, UnsupportedByDatabaseError } from '../../src/db/errors.ts'
import { PgsqlGrammar } from '../../src/db/grammars/pgsql.ts'
import { DatabaseManager, type QueryEvent, resolveConnection, withConnection } from '../../src/db/manager.ts'
import { GenericPool } from '../../src/db/pool.ts'
import { sql } from '../../src/db/sql.ts'

/** A driver that runs nothing: it records statements per connection and fails the ones `fail` picks. */
function fakeDriver(options: { fail?: (sql: string, attempt: number) => DatabaseFailure | null; packageName?: string } = {}) {
    const log: string[] = []
    let overlap = false
    let attempts = 0
    let next = 0
    const driver: Driver = {
        name: 'fake',
        grammar: new PgsqlGrammar(),
        ...(options.packageName ? { packageName: options.packageName } : {}),
        async connect(config) {
            const pool: GenericPool<Connection> = new GenericPool<Connection>({
                name: config.name,
                max: config.poolMax,
                timeoutMs: config.poolTimeoutMs,
                create: async () => {
                    const id = ++next
                    let running = 0
                    const connection: Connection = {
                        async query(text: string): Promise<QueryResult> {
                            if (++running > 1) overlap = true
                            await setImmediate()
                            running--
                            log.push(`${id}: ${text}`)
                            if (text === 'begin') attempts++
                            const failure = options.fail?.(text, attempts)
                            if (failure) throw Object.assign(new Error(failure.message), { failure })
                            return { rows: text.startsWith('select') ? [{ id }] : [], affected: 1, insertId: null }
                        },
                        async *stream(): AsyncIterable<Row> {
                            yield { id }
                        },
                        release: (broken = false) => pool.release(connection, broken),
                    }
                    return connection
                },
                destroy: () => {},
            })
            return { acquire: (acquire) => pool.acquire(acquire?.signal), stats: () => pool.stats(), close: () => pool.close() }
        },
        classify: (error) => (error as { failure?: DatabaseFailure }).failure ?? { kind: 'other', code: 'FAKE', message: String(error) },
        version: async () => 'Fake 1.0',
    }
    return { driver, log, overlapped: () => overlap }
}

function setup(fake = fakeDriver(), config: Partial<DatabaseConfig> = {}, debug = false) {
    const manager = new DatabaseManager({
        config: { default: 'main', connections: { main: { driver: 'fake', poolMax: 3 }, other: { driver: 'fake' } }, ...config },
        basePath: '/app',
        drivers: new Map([['fake', () => fake.driver]]),
        debug,
    })
    const reported: unknown[] = []
    const app: ScopeApplication = {
        clock: systemClock,
        environment: 'testing',
        timeZone: 'UTC',
        resolve: (() => manager) as never,
        report: (error) => void reported.push(error),
    }
    const unit = async <T>(work: () => Promise<T>): Promise<T> => {
        const handle = openScope(app, 'test')
        try {
            return await handle.run(work)
        } finally {
            await handle.finish()
        }
    }
    return { manager, unit, reported, ...fake }
}

describe('connection settings', () => {
    test('read a URL: driver, parts, TLS and options', () => {
        const resolved = resolveConnection(
            'main',
            { url: 'postgres://app%40corp:p%23ss@db.internal:6543/shop?sslmode=require&application_name=web' },
            '/app',
        )
        assert.equal(resolved.driver, 'pgsql')
        assert.equal(resolved.host, 'db.internal')
        assert.equal(resolved.port, 6543)
        assert.equal(resolved.database, 'shop')
        assert.equal(resolved.username, 'app@corp')
        assert.equal(resolved.password, 'p#ss')
        assert.equal(resolved.ssl, 'require')
        assert.deepEqual(resolved.options, { application_name: 'web' })
        assert.equal(resolveConnection('main', { url: 'mariadb://root@127.0.0.1/app' }, '/app').driver, 'mariadb')
        assert.equal(resolveConnection('main', { url: 'mysql://root@127.0.0.1/app' }, '/app').port, 3306)
    })

    test('the URL wins over the separate fields', () => {
        const resolved = resolveConnection('main', { driver: 'mysql', host: 'ignored', url: 'postgresql://u@h/d' }, '/app')
        assert.equal(resolved.driver, 'pgsql')
        assert.equal(resolved.host, 'h')
        assert.equal(resolved.port, 5432)
        assert.equal(resolved.username, 'u')
    })

    test('defaults: the SQLite file under the application, TLS by where the host is', () => {
        assert.equal(resolveConnection('main', {}, '/app').database, join('/app', 'database', 'database.sqlite'))
        assert.equal(resolveConnection('main', { url: 'sqlite:storage/app.db' }, '/app').database, join('/app', 'storage/app.db'))
        assert.equal(resolveConnection('main', { url: 'sqlite:///var/data/app.db' }, '/app').database, '/var/data/app.db')
        assert.equal(resolveConnection('main', { url: 'sqlite::memory:' }, '/app').database, ':memory:')
        assert.equal(resolveConnection('main', { driver: 'pgsql' }, '/app').ssl, 'disable')
        assert.equal(resolveConnection('main', { driver: 'pgsql', host: 'db.example.com' }, '/app').ssl, 'prefer')
        assert.equal(resolveConnection('main', { driver: 'pgsql', host: 'db.example.com', ssl: 'verify-full' }, '/app').ssl, 'verify-full')
        const pool = resolveConnection('main', { driver: 'pgsql', poolTimeout: Temporal.Duration.from({ seconds: 3 }) }, '/app')
        assert.equal(pool.poolTimeoutMs, 3000)
        assert.equal(pool.poolMax, 10)
        assert.equal(pool.statementTimeoutMs, 30_000)
    })

    test('a URL naming no database is an error that says which schemes work', () => {
        assert.throws(
            () => resolveConnection('main', { url: 'redis://localhost' }, '/app'),
            /"main" has a URL starting with "redis:".*postgres:\/\//,
        )
        assert.throws(() => resolveConnection('main', { url: 'postgres://h/d?sslmode=sometimes' }, '/app'), /sslmode=sometimes/)
    })
})

describe('the database manager', () => {
    test('reports configuration problems without connecting', () => {
        const manager = new DatabaseManager({
            config: {
                default: 'missing',
                connections: {
                    a: { driver: 'oracle' },
                    b: { url: 'redis://localhost' },
                    c: { driver: 'fake' },
                },
            },
            basePath: '/app',
            drivers: new Map([['fake', () => fakeDriver({ packageName: 'mimar-no-such-package' }).driver]]),
        })
        const problems = manager.problems()
        assert.equal(problems.length, 4)
        assert.match(problems[0]!, /default database connection is "missing", which is not configured/)
        assert.match(problems[1]!, /"a" uses the driver "oracle", which does not exist/)
        assert.match(problems[2]!, /"b" has a URL/)
        assert.match(problems[3]!, /needs the "mimar-no-such-package" package.*npm install mimar-no-such-package/)
    })

    test('names the connections when an unknown one is asked for', () => {
        const { manager } = setup()
        assert.throws(
            () => manager.connection('reporting'),
            (error: unknown) => {
                assert.ok(error instanceof UnknownConnectionError)
                assert.match(error.message, /no database connection named "reporting". The connections are: main, other/)
                return true
            },
        )
    })

    test('refuses a string where a query is expected', async () => {
        const { manager, unit } = setup()
        await unit(async () => {
            await assert.rejects(
                manager.connection().run('select 1' as never, 'db.select()'),
                /db\.select\(\) takes a sql`…` query, not a string/,
            )
        })
    })

    test('uses the connection named for the unit of work', async () => {
        const { manager, unit, log } = setup()
        await unit(() => withConnection('other', () => manager.connection().run(sql`select 1`)))
        assert.equal(manager.connection('other').opened, true)
        assert.equal(manager.connection('main').opened, false)
        assert.deepEqual(log, ['1: select 1'])
    })

    test('runs parallel queries of a transaction one at a time, on its connection', async () => {
        const { manager, unit, log, overlapped } = setup()
        const connection = manager.connection()
        await unit(() =>
            connection.transaction(async () => {
                await Promise.all([1, 2, 3, 4].map((index) => connection.run(sql`insert ${index}`)))
            }),
        )
        assert.equal(overlapped(), false)
        assert.deepEqual(log, ['1: begin', '1: insert $1', '1: insert $1', '1: insert $1', '1: insert $1', '1: commit'])
    })

    test('keeps each unit of work to its own transaction', async () => {
        const { manager, unit, log } = setup()
        const connection = manager.connection()
        let release = () => {}
        const held = new Promise<void>((resolve) => {
            release = resolve
        })
        const first = unit(() =>
            connection.transaction(async () => {
                await connection.run(sql`insert first`)
                await held
            }),
        )
        await setImmediate()
        await setImmediate()
        await unit(async () => {
            assert.equal(connection.inTransaction(), false)
            await connection.run(sql`select other`)
        })
        release()
        await first
        assert.ok(log.includes('2: select other'), log.join('\n'))
        assert.ok(log.includes('1: commit'))
    })

    test('retries a deadlocked transaction, and only a deadlock or a serialization failure', async () => {
        const deadlock: DatabaseFailure = { kind: 'deadlock', code: '40P01', message: 'deadlock detected' }
        const fake = fakeDriver({ fail: (text, attempt) => (text === 'insert row' && attempt < 3 ? deadlock : null) })
        const { manager, unit, log } = setup(fake)
        const connection = manager.connection()
        let runs = 0
        const result = await unit(() =>
            connection.transaction(
                async () => {
                    runs++
                    await connection.run(sql`insert row`)
                    return 'done'
                },
                { attempts: 3 },
            ),
        )
        assert.equal(result, 'done')
        assert.equal(runs, 3)
        assert.equal(log.filter((line) => line.endsWith('rollback')).length, 2)

        const unique = fakeDriver({
            fail: (text) => (text === 'insert row' ? { kind: 'unique', code: '23505', message: 'duplicate' } : null),
        })
        const second = setup(unique)
        let tries = 0
        await assert.rejects(
            second.unit(() =>
                second.manager.connection().transaction(
                    async () => {
                        tries++
                        await second.manager.connection().run(sql`insert row`)
                    },
                    { attempts: 3 },
                ),
            ),
            (error: unknown) => error instanceof QueryError && error.kind === 'unique',
        )
        assert.equal(tries, 1)
    })

    test('refuses a query on a transaction that has finished', async () => {
        const { manager, unit } = setup()
        const connection = manager.connection()
        await unit(async () => {
            const late = Promise.withResolvers<unknown>()
            await connection.transaction(async () => {
                setTimeout(() => {
                    connection.run(sql`select late`).then(late.resolve, late.resolve)
                }, 0)
            })
            const error = await late.promise
            assert.ok(error instanceof TransactionClosedError, String(error))
            assert.match(error.message, /Await every query inside the db\.transaction\(\) callback/)
        })
    })

    test('runs outsideTransaction work on another connection', async () => {
        const { manager, unit, log } = setup()
        const connection = manager.connection()
        await unit(() =>
            connection.transaction(async () => {
                await connection.outsideTransaction(async () => {
                    assert.equal(connection.inTransaction(), false)
                    await connection.run(sql`insert audit`)
                })
                assert.equal(connection.inTransaction(), true)
            }),
        )
        assert.ok(log.includes('2: insert audit'), log.join('\n'))
    })

    test('refuses outsideTransaction on a single-writer database', async () => {
        const fake = fakeDriver()
        Object.assign(fake.driver, { singleWriter: true })
        const { manager, unit } = setup(fake)
        const connection = manager.connection()
        await unit(() =>
            connection.transaction(async () => {
                await assert.rejects(
                    connection.outsideTransaction(async () => {}),
                    UnsupportedByDatabaseError,
                )
            }),
        )
    })

    test('reports a failing afterCommit callback without failing the transaction', async () => {
        const { manager, unit, reported } = setup()
        const connection = manager.connection()
        const ran: string[] = []
        const result = await unit(() =>
            connection.transaction(async () => {
                await connection.afterCommit(() => {
                    throw new Error('mail server down')
                })
                await connection.afterCommit(() => void ran.push('second'))
                return 'committed'
            }),
        )
        assert.equal(result, 'committed')
        assert.deepEqual(ran, ['second'])
        assert.equal(reported.length, 1)
        assert.match(String(reported[0]), /mail server down/)
    })

    test('publishes every statement on mimar:db.query, values only in debug', async () => {
        const events: QueryEvent[] = []
        const subscriber = { asyncEnd: (event: unknown) => void events.push(event as QueryEvent) }
        diagnostics.tracingChannel('mimar:db.query').subscribe(subscriber as never)
        try {
            const quiet = setup()
            await quiet.unit(() => quiet.manager.connection().run(sql`select * from posts where id = ${7}`))
            const debug = setup(fakeDriver(), {}, true)
            await debug.unit(() =>
                debug.manager.connection().transaction(() => debug.manager.connection().run(sql`update posts set title = ${'x'}`)),
            )
        } finally {
            diagnostics.tracingChannel('mimar:db.query').unsubscribe(subscriber as never)
        }
        assert.deepEqual(
            events.map((event) => [event.operation, event.inTransaction, event.bindings, event.values]),
            [
                ['select', false, 1, undefined],
                ['begin', true, 0, []],
                ['update', true, 1, ['x']],
                ['commit', true, 0, []],
            ],
        )
        assert.equal(events[0]!.connection, 'main')
        assert.equal(events[0]!.sql, 'select * from posts where id = $1')
        assert.equal(events[0]!.rows, 1)
        assert.ok(events[0]!.durationMs >= 0)
    })

    test('closes every pool', async () => {
        const { manager, unit } = setup()
        await unit(() => manager.connection().run(sql`select 1`))
        const pool = await manager.connection().pool()
        await manager.close()
        await assert.rejects(pool.acquire(), /is closed/)
    })
})
