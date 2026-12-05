// The migrator conformance suite: ordering, batches, the lock that keeps two runners from running a migration twice,
// what a failed migration leaves on each database, and loading a schema dump before the remaining migrations. The
// migrations are defined in memory; the files and the commands are tested with an application.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { after, before, beforeEach, describe, test } from 'node:test'
import { type DatabaseConnection, db, sql } from '../../db/index.ts'
import { dumpSchema, findExecutable, type MigrationSource, Migrator, MigrationFailedError } from '../../migrations/index.ts'
import { defineMigration, type Migration, SchemaBuilder, schema } from '../../schema/index.ts'
import { systemClock } from '../../support/index.ts'
import { type ConformanceDatabase, type Harness, openHarness } from './harness.ts'

/** A migration source held in memory. */
function source(name: string, migration: Migration): MigrationSource {
    return Object.freeze({
        name,
        file: `/memory/${name}.ts`,
        where: `database/migrations/${name}.ts`,
        own: true,
        load: async () => migration,
    })
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** The tools a dump of this database needs, or why the dump tests are skipped. */
function dumpTools(connection: DatabaseConnection): string | false {
    switch (connection.grammar.name) {
        case 'pgsql':
            return findExecutable(['pg_dump']) && findExecutable(['psql']) ? false : 'pg_dump and psql are not on PATH'
        case 'mysql':
        case 'mariadb':
            return findExecutable(['mysqldump', 'mariadb-dump']) && findExecutable(['mysql', 'mariadb'])
                ? false
                : 'mysqldump and mysql are not on PATH'
        default:
            return false
    }
}

/** Runs the migrator conformance suite: `testMigrator('postgres', { connection: { url } })`. */
export function testMigrator(name: string, options: ConformanceDatabase): void {
    describe(`migrator: ${name}`, () => {
        let harness: Harness
        let connection: DatabaseConnection
        const unit = <T>(work: () => Promise<T>) => harness.unit(work)
        const grammar = () => connection.grammar.name
        const mysql = () => grammar() === 'mysql' || grammar() === 'mariadb'
        const migrator = (sources: readonly MigrationSource[], extra: { dump?: string; connection?: DatabaseConnection } = {}) =>
            new Migrator({
                connection: extra.connection ?? connection,
                sources,
                clock: systemClock,
                ...(extra.dump !== undefined ? { dump: extra.dump } : {}),
            })

        /** Migrations that create one table each and count how often they ran. */
        const counted = (runs: Map<string, number>, names: readonly string[], delay = 0) =>
            names.map((name) =>
                source(
                    name,
                    defineMigration(async () => {
                        runs.set(name, (runs.get(name) ?? 0) + 1)
                        if (delay > 0) await wait(delay)
                        await schema.create(`mg_${name.slice(18)}`, (table) => {
                            table.id()
                        })
                    }),
                ),
            )

        before(async () => {
            harness = await openHarness(options, 'migrations')
            connection = harness.connection
        })

        after(async () => {
            await unit(() => new SchemaBuilder(connection).dropAllTables()).catch(() => {})
            await harness.close()
            assert.deepEqual(harness.reported, [], 'nothing was reported')
        })

        beforeEach(() => unit(() => new SchemaBuilder(connection).dropAllTables()))

        test('runs the pending migrations in name order, once each, as one batch', () =>
            unit(async () => {
                const order: string[] = []
                const make = (name: string) =>
                    source(
                        name,
                        defineMigration(async () => {
                            order.push(name)
                            await schema.create(`mg_${name.slice(18)}`, (table) => {
                                table.id()
                            })
                        }),
                    )
                const first = [make('2026_01_02_000000_b'), make('2026_01_01_000000_a')]
                const result = await migrator(first).migrate()
                assert.deepEqual(order, ['2026_01_01_000000_a', '2026_01_02_000000_b'])
                assert.deepEqual(result, { ran: order, batch: 1, outOfOrder: [], loadedDump: null })
                assert.deepEqual(await migrator(first).migrate(), { ran: [], batch: null, outOfOrder: [], loadedDump: null })
                const second = [...first, make('2026_01_03_000000_c')]
                assert.equal((await migrator(second).migrate()).batch, 2)
                const status = await migrator(second).status()
                assert.deepEqual(
                    status.map((entry) => [entry.name, entry.state, entry.batch]),
                    [
                        ['2026_01_01_000000_a', 'ran', 1],
                        ['2026_01_02_000000_b', 'ran', 1],
                        ['2026_01_03_000000_c', 'ran', 2],
                    ],
                )
                assert.ok(status.every((entry) => entry.ranAt instanceof Temporal.Instant))
            }))

        test('status lists pending, out-of-order and missing migrations', () =>
            unit(async () => {
                const runs = new Map<string, number>()
                const [a, b, c] = counted(runs, ['2026_01_01_000000_a', '2026_01_02_000000_b', '2026_01_03_000000_c'])
                assert.deepEqual(
                    (await migrator([a!, b!]).status()).map((entry) => entry.state),
                    ['pending', 'pending'],
                    'before the migrations table exists',
                )
                await migrator([a!, c!]).migrate()
                const status = await migrator([b!, c!]).status()
                assert.deepEqual(
                    status.map((entry) => [entry.name, entry.state]),
                    [
                        ['2026_01_01_000000_a', 'missing'],
                        ['2026_01_02_000000_b', 'out of order'],
                        ['2026_01_03_000000_c', 'ran'],
                    ],
                )
                const result = await migrator([a!, b!, c!]).migrate()
                assert.deepEqual(result.ran, ['2026_01_02_000000_b'])
                assert.deepEqual(result.outOfOrder, ['2026_01_02_000000_b'])
            }))

        test('two runners started together run each migration once', () =>
            unit(async () => {
                const runs = new Map<string, number>()
                const names = ['2026_02_01_000000_one', '2026_02_02_000000_two', '2026_02_03_000000_three']
                const sources = counted(runs, names, 50)
                // SQLite has one writer per process: two runners in one process queue for it. Elsewhere the second
                // runner is another process, as far as the database knows: a pool of its own.
                const other = grammar() === 'sqlite' ? harness.manager : harness.another()
                const waited: string[] = []
                const [first, second] = await Promise.all([
                    migrator(sources).migrate({ waiting: () => waited.push('first') }),
                    harness.unit(
                        () => migrator(sources, { connection: other.connection() }).migrate({ waiting: () => waited.push('second') }),
                        other,
                    ),
                ])
                assert.deepEqual([...runs.values()], [1, 1, 1], 'each migration ran once')
                assert.deepEqual([...first.ran, ...second.ran].sort(), names)
                assert.ok(first.ran.length === 0 || second.ran.length === 0, 'one runner ran them all, after the other waited')
                if (grammar() !== 'sqlite') assert.equal(waited.length, 1, 'the runner that found the lock taken said so')
                const records = await migrator(sources).records()
                assert.deepEqual(
                    records.map((record) => record.name),
                    names,
                )
            }))

        test('a failed migration leaves the documented state', () =>
            unit(async () => {
                const runs = new Map<string, number>()
                const [ok] = counted(runs, ['2026_03_01_000000_ok'])
                const broken = source(
                    '2026_03_02_000000_broken',
                    defineMigration(async () => {
                        await schema.create('mg_half', (table) => {
                            table.id()
                        })
                        await db.execute(sql`insert into mg_nowhere (id) values (1)`)
                    }),
                )
                const later = counted(runs, ['2026_03_03_000000_later'])[0]!
                const failure = await migrator([ok!, broken, later])
                    .migrate()
                    .then(
                        () => assert.fail('the migration should fail'),
                        (error: unknown) => error,
                    )
                assert.ok(failure instanceof MigrationFailedError)
                assert.equal(failure.migration, '2026_03_02_000000_broken')
                assert.deepEqual(failure.ran, ['2026_03_01_000000_ok'])
                assert.match(failure.message, /^The migration 2026_03_02_000000_broken failed: /)
                assert.match(failure.message, /Fix database\/migrations\/2026_03_02_000000_broken\.ts, then run: npx mimar migrate$/)
                const builder = new SchemaBuilder(connection)
                if (mysql()) {
                    assert.equal(failure.rolledBack, false)
                    assert.equal(failure.statements.length, 1)
                    assert.match(failure.statements[0]!, /^create table `mg_half`/)
                    assert.match(failure.message, /stay applied:\n {2}create table `mg_half`/)
                    assert.equal(await builder.hasTable('mg_half'), true, 'MySQL keeps what ran before the failure')
                } else {
                    assert.equal(failure.rolledBack, true)
                    assert.deepEqual(failure.statements, [])
                    assert.match(failure.message, /Its changes were rolled back/)
                    assert.equal(await builder.hasTable('mg_half'), false, 'the failed migration was rolled back')
                }
                assert.equal(await builder.hasTable('mg_ok'), true, 'the migration before it stays')
                assert.equal(runs.get('2026_03_03_000000_later'), undefined, 'nothing after it ran')
                assert.deepEqual(
                    (await migrator([ok!, broken, later]).status()).map((entry) => entry.state),
                    ['ran', 'pending', 'pending'],
                )
            }))

        test('a migration without a transaction lists the statements it ran before failing', () =>
            unit(async () => {
                const broken = source(
                    '2026_04_01_000000_no_transaction',
                    defineMigration(
                        async () => {
                            await schema.create('mg_kept', (table) => {
                                table.id()
                            })
                            await db.select(sql`select 1 as one`)
                            await db.execute(sql`insert into mg_nowhere (id) values (1)`)
                        },
                        { transaction: false },
                    ),
                )
                const failure = await migrator([broken])
                    .migrate()
                    .catch((error: unknown) => error)
                assert.ok(failure instanceof MigrationFailedError)
                if (grammar() === 'sqlite') {
                    // SQLite runs every migration in the run's transaction: there is no way out of it.
                    assert.equal(failure.rolledBack, true)
                    return
                }
                assert.equal(failure.rolledBack, false)
                assert.equal(failure.statements.length, 1, 'reads are left out')
                assert.match(failure.statements[0]!, /^create table .mg_kept./)
                assert.equal(await new SchemaBuilder(connection).hasTable('mg_kept'), true)
            }))

        test('a migration can rebuild a table that other tables reference', () =>
            unit(async () => {
                const sources = [
                    source(
                        '2026_05_01_000000_tables',
                        defineMigration(async () => {
                            await schema.create('mg_authors', (table) => {
                                table.id()
                                table.string('name')
                                table.string('nickname').nullable()
                            })
                            await schema.create('mg_books', (table) => {
                                table.id()
                                table.foreignId('author_id').constrained('mg_authors').cascadeOnDelete()
                            })
                            await db.table('mg_authors').insert({ name: 'Ada' })
                            await db.table('mg_books').insert({ author_id: 1 })
                        }),
                    ),
                    source(
                        '2026_05_02_000000_change',
                        defineMigration(async () => {
                            await schema.alter('mg_authors', (table) => {
                                table.dropColumn('nickname')
                                table.string('name', 100).change()
                            })
                        }),
                    ),
                ]
                await migrator(sources).migrate()
                assert.equal(await connection.table('mg_books').count(), 1)
                await connection.table('mg_authors').all().delete()
                assert.equal(await connection.table('mg_books').count(), 0, 'the foreign key still cascades')
            }))

        test('SQLite checks foreign keys after each migration', async (context) => {
            if (grammar() !== 'sqlite') {
                context.skip('SQLite only: the other databases check foreign keys statement by statement')
                return
            }
            await unit(async () => {
                const sources = [
                    source(
                        '2026_06_01_000000_orphans',
                        defineMigration(async () => {
                            await schema.create('mg_owners', (table) => {
                                table.id()
                            })
                            await schema.create('mg_pets', (table) => {
                                table.id()
                                table.foreignId('owner_id').constrained('mg_owners')
                            })
                            await db.table('mg_pets').insert({ owner_id: 5 })
                        }),
                    ),
                ]
                const failure = await migrator(sources)
                    .migrate()
                    .catch((error: unknown) => error)
                assert.ok(failure instanceof MigrationFailedError)
                assert.match(failure.message, /1 row breaks a foreign key: row 1 of "mg_pets" points at a missing row of "mg_owners"/)
                assert.equal(await new SchemaBuilder(connection).hasTable('mg_pets'), false)
            })
        })

        test('fresh drops everything and runs every migration again', () =>
            unit(async () => {
                const runs = new Map<string, number>()
                const sources = counted(runs, ['2026_07_01_000000_a', '2026_07_02_000000_b'])
                await migrator(sources.slice(0, 1)).migrate()
                await migrator(sources).migrate()
                await connection.run(sql`create table mg_stray (id integer)`)
                const result = await migrator(sources).fresh()
                assert.deepEqual(result.ran, ['2026_07_01_000000_a', '2026_07_02_000000_b'])
                assert.equal(result.batch, 1)
                assert.equal(await new SchemaBuilder(connection).hasTable('mg_stray'), false)
                assert.deepEqual([...runs.values()], [2, 2])
            }))

        test('a schema dump and the migrations after it give the same schema as every migration', async (context) => {
            const missing = dumpTools(connection)
            if (missing !== false) {
                context.skip(missing)
                return
            }
            await unit(async () => {
                const builder = new SchemaBuilder(connection)
                const all = [
                    source(
                        '2026_08_01_000000_users',
                        defineMigration(async () => {
                            await schema.create('mg_users', (table) => {
                                table.id()
                                table.string('email').unique()
                                table.enum('role', ['admin', 'member']).default('member')
                                table.timestamps()
                            })
                        }),
                    ),
                    source(
                        '2026_08_02_000000_posts',
                        defineMigration(async () => {
                            await schema.create('mg_posts', (table) => {
                                table.id()
                                table.foreignId('user_id').constrained('mg_users')
                                table.string('title')
                                table.index(['user_id', 'title'])
                            })
                        }),
                    ),
                    source(
                        '2026_08_03_000000_add_slug_to_posts',
                        defineMigration(async () => {
                            await schema.alter('mg_posts', (table) => {
                                table.string('slug').nullable().unique()
                            })
                        }),
                    ),
                ]
                const shape = async () => {
                    const tables = (await builder.tables()).map((table) => table.name).sort()
                    const result: Record<string, unknown> = {}
                    for (const table of tables) {
                        result[table] = {
                            columns: await builder.columns(table),
                            indexes: (await builder.indexes(table)).sort((a, b) => (a.name < b.name ? -1 : 1)),
                            foreignKeys: await builder.foreignKeys(table),
                        }
                    }
                    return result
                }
                await migrator(all).migrate()
                const expected = await shape()

                const file = join(harness.basePath, 'database', 'schema', 'conformance-schema.sql')
                await builder.dropAllTables()
                await migrator(all.slice(0, 2)).migrate()
                await dumpSchema(connection, file)
                await builder.dropAllTables()
                const result = await migrator(all, { dump: file }).migrate()
                assert.equal(result.loadedDump, file)
                assert.deepEqual(result.ran, ['2026_08_03_000000_add_slug_to_posts'], 'only the migration after the dump ran')
                assert.equal(result.batch, 2)
                assert.deepEqual(await shape(), expected)
                assert.deepEqual(
                    (await migrator(all, { dump: file }).status()).map((entry) => entry.state),
                    ['ran', 'ran', 'ran'],
                )
                // A dumped migration whose file was pruned is not missing: the dump covers it.
                assert.deepEqual(
                    (await migrator(all.slice(1), { dump: file }).status()).map((entry) => entry.name),
                    ['2026_08_02_000000_posts', '2026_08_03_000000_add_slug_to_posts'],
                )
            })
        })
    })
}
