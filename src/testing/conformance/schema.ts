// The schema builder conformance suite: every schema operation against a real database, read back through the
// builder's own introspection and through rows written and read. The same tests run on every database; where the
// databases differ on purpose (full-text indexes, foreign keys during a change), the test says so.
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import { type DatabaseConnection, QueryError, sql } from '../../db/index.ts'
import { SchemaBuilder, SchemaDefinitionError, schema } from '../../schema/index.ts'
import { type ConformanceDatabase, type Harness, openHarness } from './harness.ts'

/** Runs the schema builder conformance suite: `testSchemaBuilder('postgres', { connection: { url } })`. */
export function testSchemaBuilder(name: string, options: ConformanceDatabase): void {
    describe(`schema builder: ${name}`, () => {
        let harness: Harness
        let connection: DatabaseConnection
        let builder: SchemaBuilder
        const unit = <T>(work: () => Promise<T>) => harness.unit(work)
        const grammar = () => connection.grammar.name
        const mysql = () => grammar() === 'mysql' || grammar() === 'mariadb'

        before(async () => {
            harness = await openHarness(options, 'schema')
            connection = harness.connection
            builder = new SchemaBuilder(connection)
        })

        after(async () => {
            await unit(() => builder.dropAllTables()).catch(() => {})
            await harness.close()
            assert.deepEqual(harness.reported, [], 'nothing was reported')
        })

        beforeEach(() => unit(() => builder.dropAllTables()))

        const createUsersAndPosts = async () => {
            await schema.create('sc_users', (table) => {
                table.id()
                table.string('email').unique()
                table.timestamps()
            })
            await schema.create('sc_posts', (table) => {
                table.id()
                table.foreignId('user_id').constrained('sc_users').cascadeOnDelete()
                table.string('title')
                table.text('body').nullable()
                table.integer('votes').default(0)
                table.enum('status', ['draft', 'published']).default('draft')
                table.timestamp('published_at').nullable()
                table.timestamps()
                table.index(['user_id', 'published_at'])
            })
        }

        test('creates a table, and reads its columns, indexes and foreign keys back', () =>
            unit(async () => {
                await createUsersAndPosts()
                assert.equal(await schema.hasTable('sc_posts'), true)
                assert.equal(await schema.hasTable('sc_nothing'), false)
                assert.deepEqual((await schema.tables()).map((table) => table.name).sort(), ['sc_posts', 'sc_users'])
                const columns = await schema.columns('sc_posts')
                assert.deepEqual(
                    columns.map((column) => column.name),
                    ['id', 'user_id', 'title', 'body', 'votes', 'status', 'published_at', 'created_at', 'updated_at'],
                )
                const column = (name: string) => columns.find((each) => each.name === name)!
                assert.equal(column('id').autoIncrement, true)
                assert.equal(column('title').nullable, false, 'columns are not null unless nullable()')
                assert.equal(column('body').nullable, true)
                assert.equal(column('votes').default, '0')
                assert.equal(column('status').default, "'draft'")
                assert.notEqual(column('created_at').default, null, 'timestamps() default to the current time')
                assert.equal(await schema.hasColumn('sc_posts', 'VOTES'), true, 'column names compare without case')
                assert.equal(await schema.hasIndex('sc_posts', ['user_id', 'published_at']), true)
                assert.equal(await schema.hasIndex('sc_posts', 'sc_posts_user_id_published_at_index'), true)
                assert.equal(await schema.hasIndex('sc_posts', ['id'], 'primary'), true)
                assert.equal(await schema.hasIndex('sc_users', ['email'], 'unique'), true)
                const [foreign] = await schema.foreignKeys('sc_posts')
                assert.deepEqual(
                    { ...foreign, onUpdate: undefined },
                    {
                        name: 'sc_posts_user_id_foreign',
                        columns: ['user_id'],
                        foreignTable: 'sc_users',
                        foreignColumns: ['id'],
                        onDelete: 'cascade',
                        onUpdate: undefined,
                    },
                )
            }))

        test('writes rows the way the columns say: defaults, not null, enums and cascades', () =>
            unit(async () => {
                await createUsersAndPosts()
                const before = Temporal.Now.instant()
                await connection.table('sc_users').insert({ email: 'ada@example.com' })
                const user = (await connection.table<Record<string, unknown>>('sc_users').first())!
                assert.ok(user.created_at instanceof Temporal.Instant, 'the current-time default reads back as an instant')
                const drift = Math.abs((user.created_at as Temporal.Instant).since(before).total('seconds'))
                assert.ok(drift < 120, `created_at is the current time in UTC (off by ${drift} s)`)
                await connection.table('sc_posts').insert({ user_id: user.id, title: 'Hello' })
                const post = (await connection.table<Record<string, unknown>>('sc_posts').first())!
                assert.equal(Number(post.votes), 0)
                assert.equal(post.status, 'draft')
                assert.equal(post.body, null)
                await assert.rejects(connection.table('sc_posts').insert({ user_id: user.id, title: null }), QueryError)
                await assert.rejects(connection.table('sc_posts').insert({ user_id: user.id, title: 'x', status: 'archived' }), QueryError)
                await assert.rejects(connection.table('sc_posts').insert({ user_id: 999_999, title: 'orphan' }), QueryError)
                await connection.table('sc_users').all().delete()
                assert.equal(await connection.table('sc_posts').count(), 0, 'deleting the user deleted the post')
            }))

        test('every column type can be created, written and read', () =>
            unit(async () => {
                await schema.create('sc_types', (table) => {
                    table.id()
                    table.uuid('uuid').nullable()
                    table.ulid('ulid').nullable()
                    table.string('name', 100).nullable()
                    table.char('code', 3).nullable()
                    table.text('text').nullable()
                    table.mediumText('medium').nullable()
                    table.longText('long').nullable()
                    table.integer('integer').nullable()
                    table.bigInteger('big').nullable()
                    table.smallInteger('small').nullable()
                    table.tinyInteger('tiny').nullable()
                    table.unsignedInteger('positive').nullable()
                    table.decimal('amount', 10, 2).nullable()
                    table.float('float').nullable()
                    table.double('double').nullable()
                    table.boolean('flag').default(false)
                    table.json('data').nullable()
                    table.jsonb('document').nullable()
                    table.date('day').nullable()
                    table.time('at').nullable()
                    table.timestamp('moment').nullable()
                    table.binary('bytes').nullable()
                    table.rememberToken()
                })
                const moment = Temporal.Instant.from('2026-12-05T10:30:00.123456Z')
                await connection.table('sc_types').insert({
                    uuid: '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b',
                    name: 'Ada',
                    code: 'abc',
                    text: 'text',
                    integer: 42,
                    big: 9_007_199_254_740_993n,
                    amount: '12.50',
                    flag: true,
                    data: { tags: ['a', 'b'] },
                    day: Temporal.PlainDate.from('2026-12-05'),
                    moment,
                    bytes: new Uint8Array([0, 1, 255]),
                })
                const row = (await connection.table<Record<string, unknown>>('sc_types').first())!
                assert.equal(row.name, 'Ada')
                assert.equal(Number(row.integer), 42)
                assert.equal(BigInt(row.big as bigint), 9_007_199_254_740_993n)
                assert.equal(Number(row.amount), 12.5)
                assert.equal(Boolean(row.flag), true)
                assert.deepEqual(row.data, { tags: ['a', 'b'] })
                assert.equal(String(row.day), '2026-12-05')
                assert.ok((row.moment as Temporal.Instant).equals(moment), 'timestamps keep microseconds')
                assert.deepEqual([...(row.bytes as Uint8Array)], [0, 1, 255])
                assert.equal(row.remember_token, null)
            }))

        test('default values with quotes and backslashes are written as they are', () =>
            unit(async () => {
                await schema.create('sc_defaults', (table) => {
                    table.id()
                    table.string('quoted').default("it's")
                    table.string('slashed').default('a\\b')
                    table.integer('position').nullable()
                })
                await connection.table('sc_defaults').insert({ position: 1 })
                const row = (await connection.table<Record<string, unknown>>('sc_defaults').first())!
                assert.equal(row.quoted, "it's")
                assert.equal(row.slashed, 'a\\b')
            }))

        test('alters a table: adds, renames and drops columns, keeping the rows', () =>
            unit(async () => {
                await createUsersAndPosts()
                await connection.table('sc_users').insert({ email: 'ada@example.com' })
                const user = (await connection.table<Record<string, unknown>>('sc_users').first())!
                await connection.table('sc_posts').insert({ user_id: user.id, title: 'Hello', body: 'First', votes: 3 })
                // Read once before the change, so a statement cached by the driver would show the old columns.
                await connection.run(sql`select * from sc_posts`)
                await schema.alter('sc_posts', (table) => {
                    table.string('slug').nullable().unique()
                    table.renameColumn('body', 'content')
                    table.dropColumn('votes')
                })
                const { rows } = await connection.run(sql`select * from sc_posts`)
                assert.equal(rows[0]?.content, 'First')
                assert.equal(rows[0]?.title, 'Hello')
                assert.equal(rows[0]?.slug, null)
                assert.equal('votes' in rows[0]!, false, 'a dropped column is gone from the rows read afterwards')
                assert.equal('body' in rows[0]!, false)
                assert.equal(await schema.hasColumn('sc_posts', 'votes'), false)
                assert.equal(await schema.hasIndex('sc_posts', 'sc_posts_slug_unique', 'unique'), true)
                assert.equal(await schema.hasIndex('sc_posts', ['user_id', 'published_at']), true, 'the other indexes stay')
                assert.equal((await schema.foreignKeys('sc_posts')).length, 1, 'the foreign key stays')
                await assert.rejects(connection.table('sc_posts').insert({ user_id: 999_999, title: 'orphan' }), QueryError)
            }))

        test('changes a column: its type, length, nullability and default', () =>
            unit(async () => {
                await schema.create('sc_items', (table) => {
                    table.id()
                    table.string('name', 50)
                    table.integer('quantity').default(1)
                })
                await connection.table('sc_items').insert({ name: 'pen' })
                await schema.alter('sc_items', (table) => {
                    table.string('name', 200).nullable().change()
                    table.bigInteger('quantity').default(5).change()
                })
                const columns = await schema.columns('sc_items')
                const name = columns.find((column) => column.name === 'name')!
                const quantity = columns.find((column) => column.name === 'quantity')!
                assert.equal(name.nullable, true)
                assert.match(name.type, /200/)
                assert.equal(quantity.default, '5')
                await connection.table('sc_items').insert({ name: null })
                const rows = await connection.table<Record<string, unknown>>('sc_items').orderBy('id').get()
                assert.deepEqual(
                    rows.map((row) => [row.name, Number(row.quantity)]),
                    [
                        ['pen', 1],
                        [null, 5],
                    ],
                )
            }))

        test('a change that rebuilds a table keeps its rows, indexes, foreign keys and next id', () =>
            unit(async () => {
                await schema.create('sc_parents', (table) => {
                    table.id()
                    table.string('name')
                    table.string('obsolete').nullable()
                    table.index('name')
                })
                await schema.create('sc_children', (table) => {
                    table.id()
                    table.foreignId('parent_id').constrained('sc_parents')
                })
                await connection.table('sc_parents').insert([{ name: 'a' }, { name: 'b' }, { name: 'c' }])
                await connection.table('sc_parents').where('name', 'c').delete()
                await connection.table('sc_children').insert({ parent_id: 1 })
                // A table other tables reference: SQLite rebuilds it, and the references must survive.
                await schema.alter('sc_parents', (table) => {
                    table.dropColumn('obsolete')
                })
                assert.deepEqual(
                    (await connection.table<Record<string, unknown>>('sc_parents').orderBy('id').get()).map((row) => row.name),
                    ['a', 'b'],
                )
                assert.equal(await schema.hasIndex('sc_parents', 'sc_parents_name_index'), true)
                assert.equal((await schema.foreignKeys('sc_children'))[0]?.foreignTable, 'sc_parents')
                await connection.table('sc_parents').insert({ name: 'd' })
                const last = (await connection.table<Record<string, unknown>>('sc_parents').orderBy('id', 'desc').first())!
                assert.ok(Number(last.id) > 3, 'an id once used is not given again')
                await assert.rejects(connection.table('sc_children').insert({ parent_id: 999 }), QueryError)
            }))

        test('renames and drops indexes and foreign keys', () =>
            unit(async () => {
                await createUsersAndPosts()
                await schema.alter('sc_posts', (table) => {
                    table.renameIndex('sc_posts_user_id_published_at_index', 'sc_posts_by_user')
                })
                assert.equal(await schema.hasIndex('sc_posts', 'sc_posts_by_user'), true)
                await schema.alter('sc_posts', (table) => {
                    table.dropForeign(['user_id'])
                    table.dropIndex('sc_posts_by_user')
                })
                assert.deepEqual(await schema.foreignKeys('sc_posts'), [])
                assert.equal(await schema.hasIndex('sc_posts', ['user_id', 'published_at']), false)
                await schema.alter('sc_users', (table) => {
                    table.dropUnique(['email'])
                })
                assert.equal(await schema.hasIndex('sc_users', ['email']), false)
            }))

        test('full-text indexes, where the database has them', () =>
            unit(async () => {
                await schema.create('sc_articles', (table) => {
                    table.id()
                    table.string('title')
                    table.text('body')
                    table.fullText(['title', 'body'])
                })
                const expected = grammar() !== 'sqlite'
                assert.equal(await schema.hasIndex('sc_articles', 'sc_articles_title_body_fulltext'), expected)
                await connection.table('sc_articles').insert({ title: 'Migrations', body: 'Forward only, in order.' })
                if (expected) {
                    const found = await connection.table('sc_articles').whereFullText(['title', 'body'], 'migrations').count()
                    assert.equal(found, 1)
                }
            }))

        test('renames and drops tables', () =>
            unit(async () => {
                await schema.create('sc_old', (table) => {
                    table.id()
                })
                await schema.rename('sc_old', 'sc_new')
                assert.equal(await schema.hasTable('sc_old'), false)
                assert.equal(await schema.hasTable('sc_new'), true)
                await schema.drop('sc_new')
                assert.equal(await schema.hasTable('sc_new'), false)
                await schema.dropIfExists('sc_new')
                await assert.rejects(schema.drop('sc_new'), QueryError)
            }))

        test('withoutForeignKeyConstraints() lets rows be written in any order', () =>
            unit(async () => {
                await createUsersAndPosts()
                await schema.withoutForeignKeyConstraints(async () => {
                    await connection.table('sc_posts').insert({ id: 1, user_id: 7, title: 'Before its user' })
                    await connection.table('sc_users').insert({ id: 7, email: 'late@example.com' })
                })
                assert.equal(await connection.table('sc_posts').count(), 1)
                if (!mysql()) {
                    await assert.rejects(
                        schema.withoutForeignKeyConstraints(() =>
                            connection.table('sc_posts').insert({ id: 2, user_id: 99, title: 'Never' }),
                        ),
                        'the keys are checked when the work ends',
                    )
                    assert.equal(await connection.table('sc_posts').count(), 1)
                }
            }))

        test('dropAllTables() drops every table and view, whatever references what', () =>
            unit(async () => {
                await createUsersAndPosts()
                await connection.run(sql`create view sc_titles as select title from sc_posts`)
                await schema.dropAllTables()
                assert.deepEqual(await schema.tables(), [])
                await schema.create('sc_users', (table) => {
                    table.id()
                })
            }))

        test('a wrong guess of constrained() names the table to write', () =>
            unit(async () => {
                await assert.rejects(
                    schema.create('sc_products', (table) => {
                        table.id()
                        table.foreignId('category_id').constrained()
                    }),
                    (error: unknown) =>
                        error instanceof SchemaDefinitionError &&
                        /guessed the table "categorys".*\.constrained\('categories'\)/.test(error.message),
                )
                assert.equal(await schema.hasTable('sc_products'), false)
            }))

        test('a transaction around schema changes rolls them back where the database can', () =>
            unit(async () => {
                const attempt = connection.transaction(async () => {
                    await schema.create('sc_temporary', (table) => {
                        table.id()
                    })
                    throw new Error('stop')
                })
                await assert.rejects(attempt, /stop/)
                assert.equal(await schema.hasTable('sc_temporary'), mysql(), 'MySQL commits schema changes as they run')
            }))
    })
}
