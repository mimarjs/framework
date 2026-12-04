// The database driver conformance suite: every driver, built-in or custom, passes the same tests against a real
// database. Values must survive the round trip exactly, failures must be classified the same way, and transactions
// must behave the same on every database.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import type { DatabaseConnectionConfig } from '../../config/index.ts'
import {
    type DatabaseConnection,
    DatabaseManager,
    type DriverFactory,
    QueryError,
    resolveConnection,
    sql,
    TransactionClosedError,
    UniqueConstraintError,
} from '../../db/index.ts'
import { openScope, type ScopeApplication } from '../../scope/index.ts'
import { systemClock } from '../../support/index.ts'

export interface DatabaseConformanceOptions {
    /** Where the test database is: a URL or the separate fields. Its tables are created and dropped by the suite. */
    connection: DatabaseConnectionConfig
    /** The driver under test, when it is not the built-in one for the connection's driver name. */
    driver?: DriverFactory
}

/** Column types per database, standing in for the schema builder. */
const columnTypes = {
    sqlite: {
        id: 'integer primary key autoincrement',
        instant: 'timestamp',
        date: 'date',
        time: 'time',
        boolean: 'boolean',
        json: 'json',
        bigint: 'bigint',
        decimal: 'decimal(12, 2)',
        binary: 'blob',
        text: 'varchar(200)',
    },
    pgsql: {
        id: 'bigserial primary key',
        instant: 'timestamp(6)',
        date: 'date',
        time: 'time(6)',
        boolean: 'boolean',
        json: 'jsonb',
        bigint: 'bigint',
        decimal: 'numeric(12, 2)',
        binary: 'bytea',
        text: 'varchar(200)',
    },
    mysql: {
        id: 'bigint unsigned auto_increment primary key',
        instant: 'datetime(6)',
        date: 'date',
        time: 'time(6)',
        boolean: 'tinyint(1)',
        json: 'json',
        bigint: 'bigint',
        decimal: 'decimal(12, 2)',
        binary: 'blob',
        text: 'varchar(200)',
    },
} as const

/** Runs the conformance suite for a driver: `testDatabaseDriver('postgres', { connection: { url } })`. */
export function testDatabaseDriver(name: string, options: DatabaseConformanceOptions): void {
    describe(`database driver: ${name}`, () => {
        let basePath = ''
        let manager: DatabaseManager
        let connection: DatabaseConnection
        const reported: unknown[] = []

        const app: ScopeApplication = {
            clock: systemClock,
            timeZone: 'UTC',
            resolve: <T>(key: unknown) => {
                if (key === DatabaseManager) return manager as T
                throw new Error('The database conformance suite resolves only the database manager.')
            },
            report: (error) => void reported.push(error),
        }

        /** Runs `work` as one unit of work. */
        const unit = async <T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> => {
            const handle = openScope(app, 'test', signal ? { signal } : {})
            try {
                return await handle.run(work)
            } finally {
                await handle.finish()
            }
        }

        /** A query that runs for ten seconds, where the database has one. */
        const slowQuery = () => {
            switch (connection?.grammar.name) {
                case 'pgsql':
                    return sql`select pg_sleep(10)`
                case 'mysql':
                case 'mariadb':
                    return sql`select sleep(10)`
                default:
                    return null
            }
        }

        const types = () => {
            const grammar = connection.grammar.name
            return columnTypes[grammar === 'mariadb' ? 'mysql' : (grammar as keyof typeof columnTypes)]
        }
        const count = async (table: string) => {
            const { rows } = await connection.run(sql`select count(*) as total from ${sql.identifier(table)}`)
            return Number(rows[0]?.total)
        }

        before(async () => {
            basePath = await mkdtemp(join(tmpdir(), 'mimar-database-'))
            const resolved = resolveConnection('conformance', options.connection, basePath)
            manager = new DatabaseManager({
                config: { default: 'conformance', connections: { conformance: options.connection } },
                basePath,
                ...(options.driver ? { drivers: new Map([[resolved.driver, options.driver]]) } : {}),
            })
            connection = manager.connection()
            const type = types()
            await unit(async () => {
                for (const table of ['conformance_children', 'conformance_values', 'conformance_items']) {
                    await connection.run(sql`drop table if exists ${sql.identifier(table)}`)
                }
                await connection.run(
                    sql`create table conformance_values (
                        id ${sql.raw(type.id)}, at_instant ${sql.raw(type.instant)} null, on_date ${sql.raw(type.date)} null,
                        at_time ${sql.raw(type.time)} null, flag ${sql.raw(type.boolean)} null, data ${sql.raw(type.json)} null,
                        big ${sql.raw(type.bigint)} null, amount ${sql.raw(type.decimal)} null, bytes ${sql.raw(type.binary)} null,
                        label ${sql.raw(type.text)} null)`,
                )
                await connection.run(
                    sql`create table conformance_items (id ${sql.raw(type.id)}, name ${sql.raw(type.text)} not null unique, position integer null)`,
                )
                const parent = connection.grammar.name === 'sqlite' ? 'integer' : 'bigint'
                const unsigned = connection.grammar.name === 'mysql' || connection.grammar.name === 'mariadb' ? ' unsigned' : ''
                await connection.run(
                    sql`create table conformance_children (id ${sql.raw(type.id)}, item_id ${sql.raw(`${parent}${unsigned}`)} not null, foreign key (item_id) references conformance_items (id))`,
                )
            })
        })

        after(async () => {
            await unit(async () => {
                for (const table of ['conformance_children', 'conformance_values', 'conformance_items']) {
                    await connection.run(sql`drop table if exists ${sql.identifier(table)}`)
                }
            }).catch(() => {})
            await manager.close()
            await rm(basePath, { recursive: true, force: true })
            assert.deepEqual(reported, [], 'nothing was reported')
        })

        const reset = () =>
            unit(async () => {
                await connection.run(sql`delete from conformance_children`)
                await connection.run(sql`delete from conformance_items`)
                await connection.run(sql`delete from conformance_values`)
            })

        test('reports the server version', async () => {
            const version = await unit(() => connection.version())
            assert.match(version, /\d+\.\d+/)
        })

        test('round-trips every value type exactly', async () => {
            await reset()
            const instant = Temporal.Instant.from('2026-12-04T10:15:30.123456Z')
            const bytes = new Uint8Array([0, 1, 2, 127, 128, 255])
            const label = `O'Brien "quoted" \\ back — ✓ 🚀`
            const rows = await unit(async () => {
                const values = [
                    [
                        instant,
                        Temporal.PlainDate.from('2024-02-29'),
                        Temporal.PlainTime.from('23:59:59.5'),
                        true,
                        { a: [1, 'two', null], b: { c: true } },
                        2n ** 53n - 1n,
                        '12345678.90',
                        bytes,
                        label,
                    ],
                    [
                        Temporal.ZonedDateTime.from('2026-06-01T12:00:00+02:00[Europe/Paris]'),
                        null,
                        null,
                        false,
                        [1, 2, 3],
                        2n ** 53n,
                        '-0.01',
                        null,
                        '',
                    ],
                    [null, null, null, null, null, -(2n ** 63n), null, null, null],
                    [null, null, null, null, JSON.stringify('text'), 2n ** 63n - 1n, '0.00', new Uint8Array(), null],
                ]
                for (const row of values) {
                    await connection.run(
                        sql`insert into conformance_values (at_instant, on_date, at_time, flag, data, big, amount, bytes, label) values ${sql.list(row)}`,
                    )
                }
                return (await connection.run(sql`select * from conformance_values order by id`)).rows
            })
            assert.equal(rows.length, 4)
            const [first, second, third, fourth] = rows as Record<string, unknown>[] as [
                Record<string, unknown>,
                Record<string, unknown>,
                Record<string, unknown>,
                Record<string, unknown>,
            ]

            assert.ok(first.at_instant instanceof Temporal.Instant, 'a timestamp reads as a Temporal.Instant')
            assert.ok((first.at_instant as Temporal.Instant).equals(instant), `${String(first.at_instant)} keeps microseconds`)
            assert.ok(
                (second.at_instant as Temporal.Instant).equals(Temporal.Instant.from('2026-06-01T10:00:00Z')),
                'a zoned time is stored as UTC',
            )
            assert.ok((first.on_date as Temporal.PlainDate).equals(Temporal.PlainDate.from('2024-02-29')))
            assert.ok((first.at_time as Temporal.PlainTime).equals(Temporal.PlainTime.from('23:59:59.5')))
            assert.equal(first.flag, true)
            assert.equal(second.flag, false)
            assert.equal(third.flag, null)
            assert.deepEqual(first.data, { a: [1, 'two', null], b: { c: true } })
            assert.deepEqual(second.data, [1, 2, 3])
            assert.equal(fourth.data, 'text')
            assert.equal(third.data, null, 'SQL NULL stays null')
            assert.equal(first.big, Number.MAX_SAFE_INTEGER, 'a safe big integer reads as a number')
            assert.equal(second.big, 2n ** 53n, 'an unsafe big integer reads as a bigint')
            assert.equal(third.big, -(2n ** 63n))
            assert.equal(fourth.big, 2n ** 63n - 1n)
            assert.equal(typeof first.amount, 'string', 'a decimal reads as a string')
            assert.equal(Number(first.amount), 12345678.9)
            assert.equal(Number(second.amount), -0.01)
            if (connection.grammar.name !== 'sqlite') assert.equal(first.amount, '12345678.90', 'a decimal keeps its scale')
            assert.ok(first.bytes instanceof Uint8Array)
            assert.deepEqual([...(first.bytes as Uint8Array)], [...bytes])
            assert.equal((fourth.bytes as Uint8Array).length, 0)
            assert.equal(first.label, label)
            assert.equal(second.label, '')
            assert.equal(third.label, null)
        })

        test('finds rows by bound values of each type', async () => {
            await reset()
            const instant = Temporal.Instant.from('2026-01-01T00:00:00.000001Z')
            const found = await unit(async () => {
                await connection.run(sql`insert into conformance_values (at_instant, flag, big) values (${instant}, ${true}, ${2n ** 60n})`)
                return (
                    await connection.run(
                        sql`select id from conformance_values where at_instant = ${instant} and flag = ${true} and big = ${2n ** 60n} and data is null`,
                    )
                ).rows
            })
            assert.equal(found.length, 1)
        })

        test('compares big integers exactly', async () => {
            await reset()
            const rows = await unit(async () => {
                for (const big of [2n ** 53n, 2n ** 53n + 1n, 2n ** 62n + 1n]) {
                    await connection.run(sql`insert into conformance_values (big) values (${big})`)
                }
                return (
                    await connection.run(
                        sql`select big from conformance_values where big = ${2n ** 53n + 1n} or big = ${2n ** 62n + 1n} order by big`,
                    )
                ).rows
            })
            assert.deepEqual(
                rows.map((row) => row.big),
                [2n ** 53n + 1n, 2n ** 62n + 1n],
            )
        })

        test('reports inserted ids and changed rows', async () => {
            await reset()
            await unit(async () => {
                const first = await connection.run(sql`insert into conformance_items (name) values (${'first'})`)
                const second = await connection.run(sql`insert into conformance_items (name) values (${'second'})`)
                if (connection.grammar.name !== 'pgsql') {
                    assert.equal(typeof first.insertId, 'number')
                    assert.equal(Number(second.insertId), Number(first.insertId) + 1)
                }
                assert.equal(first.affected, 1)
                const updated = await connection.run(sql`update conformance_items set position = ${1}`)
                assert.equal(updated.affected, 2)
                const deleted = await connection.run(sql`delete from conformance_items where name = ${'first'}`)
                assert.equal(deleted.affected, 1)
                const none = await connection.run(sql`delete from conformance_items where name = ${'nobody'}`)
                assert.equal(none.affected, 0)
            })
        })

        test('classifies failures', async () => {
            await reset()
            await unit(async () => {
                await connection.run(sql`insert into conformance_items (name) values (${'taken'})`)
                await assert.rejects(connection.run(sql`insert into conformance_items (name) values (${'taken'})`), (error: unknown) => {
                    assert.ok(error instanceof UniqueConstraintError, String(error))
                    assert.equal(error.kind, 'unique')
                    assert.equal(error.code, 'E_UNIQUE_VIOLATION')
                    assert.doesNotMatch(error.message, /taken/, 'the message carries the SQL, not the values')
                    return true
                })
                const kind = async (statement: ReturnType<typeof sql>) => {
                    const error = await connection.run(statement).then(
                        () => null,
                        (failure: unknown) => failure,
                    )
                    assert.ok(error instanceof QueryError, String(error))
                    return error.kind
                }
                assert.equal(await kind(sql`select * from conformance_missing`), 'unknownTable')
                assert.equal(await kind(sql`select missing_column from conformance_items`), 'unknownColumn')
                assert.equal(await kind(sql`insert into conformance_items (name) values (${null})`), 'notNull')
                assert.equal(await kind(sql`insert into conformance_children (item_id) values (${999_999})`), 'foreignKey')
                assert.equal(await kind(sql`selec 1`), 'syntax')
                const typed = await connection
                    .run(sql`insert into conformance_items (name, position) values (${'typed'}, ${'secret-value'})`)
                    .then(
                        () => null,
                        (failure: unknown) => failure,
                    )
                if (typed !== null)
                    assert.doesNotMatch((typed as Error).message, /secret-value/, 'a refused value stays out of the message')
            })
        })

        test('commits, rolls back and uses savepoints', async () => {
            await reset()
            await unit(async () => {
                await connection.transaction(async () => {
                    await connection.run(sql`insert into conformance_items (name) values (${'committed'})`)
                })
                await assert.rejects(
                    connection.transaction(async () => {
                        await connection.run(sql`insert into conformance_items (name) values (${'rolled back'})`)
                        throw new Error('undo')
                    }),
                    /undo/,
                )
                await connection.transaction(async () => {
                    await connection.run(sql`insert into conformance_items (name) values (${'outer'})`)
                    await assert.rejects(
                        connection.transaction(async () => {
                            await connection.run(sql`insert into conformance_items (name) values (${'inner'})`)
                            throw new Error('inner undo')
                        }),
                        /inner undo/,
                    )
                    await connection.transaction(async () => {
                        await connection.run(sql`insert into conformance_items (name) values (${'inner kept'})`)
                    })
                })
                const { rows } = await connection.run(sql`select name from conformance_items order by id`)
                assert.deepEqual(
                    rows.map((row) => row.name),
                    ['committed', 'outer', 'inner kept'],
                )
            })
        })

        test('serializes parallel queries inside a transaction', async () => {
            await reset()
            await unit(async () => {
                await assert.rejects(
                    connection.transaction(async () => {
                        await Promise.all(
                            Array.from({ length: 20 }, (_, index) =>
                                connection.run(
                                    sql`insert into conformance_items (name, position) values (${`parallel ${index}`}, ${index})`,
                                ),
                            ),
                        )
                        assert.equal(await count('conformance_items'), 20)
                        throw new Error('undo all')
                    }),
                    /undo all/,
                )
                assert.equal(await count('conformance_items'), 0, 'every parallel query ran inside the transaction')
            })
        })

        test('keeps a transaction to its own unit of work', async () => {
            await reset()
            let release = () => {}
            const held = new Promise<void>((resolve) => {
                release = resolve
            })
            let inserted = () => {}
            const ready = new Promise<void>((resolve) => {
                inserted = resolve
            })
            const first = unit(() =>
                connection.transaction(async () => {
                    await connection.run(sql`insert into conformance_items (name) values (${'uncommitted'})`)
                    inserted()
                    await held
                }),
            )
            await ready
            const seen = await unit(async () => {
                assert.equal(connection.inTransaction(), false)
                return count('conformance_items')
            })
            release()
            await first
            assert.equal(seen, 0, 'another unit of work does not see the open transaction')
            assert.equal(await unit(() => count('conformance_items')), 1)
        })

        test('refuses queries on a finished transaction', async () => {
            await reset()
            await unit(async () => {
                // A query started inside the transaction's work but run after it ended (a callback that was not awaited).
                const late = Promise.withResolvers<unknown>()
                await connection.transaction(async () => {
                    setTimeout(() => {
                        connection.run(sql`select 1 as one`).then(late.resolve, late.resolve)
                    }, 0)
                })
                assert.ok((await late.promise) instanceof TransactionClosedError)
                const { rows } = await connection.run(sql`select 1 as one`)
                assert.equal(Number(rows[0]?.one), 1, 'outside the transaction, queries run as usual')
            })
        })

        test('runs afterCommit callbacks in order, and never after a rollback', async () => {
            await reset()
            const order: string[] = []
            await unit(async () => {
                await connection.afterCommit(() => void order.push('now'))
                await connection.transaction(async () => {
                    await connection.afterCommit(() => void order.push('outer'))
                    await connection.transaction(async () => {
                        await connection.afterCommit(() => void order.push('kept savepoint'))
                    })
                    await connection
                        .transaction(async () => {
                            await connection.afterCommit(() => void order.push('rolled back savepoint'))
                            throw new Error('undo')
                        })
                        .catch(() => {})
                    assert.deepEqual(order, ['now'], 'nothing runs before the commit')
                })
                await connection
                    .transaction(async () => {
                        await connection.afterCommit(() => void order.push('rolled back'))
                        throw new Error('undo')
                    })
                    .catch(() => {})
            })
            assert.deepEqual(order, ['now', 'outer', 'kept savepoint'])
        })

        test('streams rows with a cursor', async () => {
            await reset()
            const names = await unit(async () => {
                await connection.transaction(async () => {
                    for (let index = 0; index < 50; index++) {
                        await connection.run(sql`insert into conformance_items (name, position) values (${`row ${index}`}, ${index})`)
                    }
                })
                const seen: unknown[] = []
                for await (const row of connection.cursor(
                    sql`select name, position from conformance_items where position >= ${0} order by position`,
                ))
                    seen.push(row.position)
                const inside: unknown[] = []
                await connection.transaction(async () => {
                    for await (const row of connection.cursor(sql`select position from conformance_items order by position`))
                        inside.push(row.position)
                })
                assert.deepEqual(inside, seen)
                return seen
            })
            assert.deepEqual(
                names,
                Array.from({ length: 50 }, (_, index) => index),
            )
        })

        test('fails an aborted query and keeps the pool healthy', async () => {
            await reset()
            const controller = new AbortController()
            controller.abort(new Error('the client went away'))
            await assert.rejects(
                unit(() => connection.run(sql`select 1 as one`), controller.signal),
                /the client went away/,
            )
            const { rows } = await unit(() => connection.run(sql`select 1 as one`))
            assert.equal(Number(rows[0]?.one), 1)
        })

        test('cancels a running query when its unit of work is aborted', async (context) => {
            const slow = slowQuery()
            if (slow === null) {
                context.skip('the database has no sleep function, and its queries run synchronously')
                return
            }
            const controller = new AbortController()
            const started = performance.now()
            setTimeout(() => controller.abort(new Error('the client went away')), 200)
            await assert.rejects(
                unit(() => connection.run(slow), controller.signal),
                /the client went away/,
            )
            const elapsed = performance.now() - started
            assert.ok(elapsed < 5000, `the query stopped after ${Math.round(elapsed)} ms, not when it would have finished`)
            const before = (await connection.pool()).stats().open
            const { rows } = await unit(() => connection.run(sql`select 1 as one`))
            assert.equal(Number(rows[0]?.one), 1)
            assert.equal((await connection.pool()).stats().open, before, 'the connection went back to the pool')
        })

        test('streams through a cursor that stops early', async () => {
            await reset()
            await unit(async () => {
                await connection.transaction(async () => {
                    for (let index = 0; index < 30; index++) {
                        await connection.run(sql`insert into conformance_items (name, position) values (${`row ${index}`}, ${index})`)
                    }
                })
                const seen: unknown[] = []
                for await (const row of connection.cursor(sql`select position from conformance_items order by position`)) {
                    seen.push(row.position)
                    if (seen.length === 3) break
                }
                assert.deepEqual(seen, [0, 1, 2])
                assert.equal(await count('conformance_items'), 30, 'the connection is usable after the cursor stops')
            })
            const stats = (await connection.pool()).stats()
            assert.equal(stats.open, stats.idle, 'every connection went back to the pool')
        })

        test('stays within the pool size', async () => {
            await unit(() => Promise.all(Array.from({ length: 30 }, () => connection.run(sql`select 1 as one`))))
            const stats = (await connection.pool()).stats()
            assert.ok(stats.open <= connection.config.poolMax, `${stats.open} open of at most ${connection.config.poolMax}`)
            assert.equal(stats.waiting, 0)
        })
    })
}
