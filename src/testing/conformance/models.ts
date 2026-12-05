// The model conformance suite: rows read as instances of their class, every write on the class and on the row, the
// values of each column type, defaults read back after an insert, `updatedAt`, hooks and their transaction. Each test
// runs against the database under test; the models are declared here, over tables the suite creates.
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import { inspect } from 'node:util'
import { db, sql } from '../../db/index.ts'
import { Password } from '../../hash/index.ts'
import { toWire } from '../../http/index.ts'
import { formatJson, formatText, redact } from '../../log/index.ts'
import { anyone, input, v, ValidationError } from '../../validation/index.ts'
import {
    column,
    compareModels,
    InvalidModelValueError,
    Model,
    type ModelHooks,
    ModelNotFoundError,
    type Query,
    UnknownModelColumnError,
} from '../../model/index.ts'
import { schema } from '../../schema/index.ts'
import { type ConformanceDatabase, type Harness, openHarness } from './harness.ts'

const start = Temporal.Instant.from('2026-12-10T09:30:00.123456Z')

/** Runs the model conformance suite: `testModels('postgres', { connection: { url } })`. */
export function testModels(name: string, options: ConformanceDatabase): void {
    describe(`models: ${name}`, () => {
        class Author extends Model('model_authors', {
            id: column.id(),
            name: column.string(),
            email: column.string(),
            password: column.password(),
            secret: column.encrypted<{ pin: string }>().nullable(),
            balance: column.bigint().asBigInt().default(),
            ...column.timestamps(),
        }) {
            greeting(): string {
                return `Hello, ${this.name}`
            }
        }

        /** What the hooks of `Article` do in the current test. */
        const behaviour: {
            creating: ((values: Record<string, unknown>) => unknown) | undefined
            updating: ((row: object, values: Record<string, unknown>) => unknown) | undefined
            deleting: ((row: object) => unknown) | undefined
            calls: string[]
        } = { creating: undefined, updating: undefined, deleting: undefined, calls: [] }

        class Article extends Model('model_articles', {
            id: column.id(),
            authorId: column.foreignId(),
            title: column.string(),
            slug: column.string(),
            body: column.text().nullable(),
            status: column.enum(['draft', 'published']).default(),
            votes: column.integer().default(),
            rating: column.decimal().nullable(),
            featured: column.boolean().default(),
            meta: column.json<{ canonical?: string; tags?: string[] }>().nullable(),
            publishedOn: column.date().nullable(),
            publishedAt: column.timestamp().nullable(),
            ...column.timestamps(),
        }) {
            static override hooks: ModelHooks<typeof Article> = {
                creating: (values) => {
                    behaviour.calls.push('creating')
                    return behaviour.creating?.(values) as typeof values | undefined
                },
                updating: (row, values) => {
                    behaviour.calls.push('updating')
                    return behaviour.updating?.(row, values) as typeof values | undefined
                },
                deleting: (row) => {
                    behaviour.calls.push('deleting')
                    return behaviour.deleting?.(row)
                },
            }

            isPublished(): boolean {
                return this.publishedAt !== null
            }
        }

        class Badge extends Model('model_badges', {
            uuid: column.uuid().generated(),
            label: column.string(),
        }) {
            static override primaryKey = 'uuid'
        }

        /** The same table, found in routes by its label. */
        class LabelledBadge extends Model('model_badges', {
            uuid: column.uuid().generated(),
            label: column.string(),
        }) {
            static override primaryKey = 'uuid'
            static override routeKey = 'label'
        }

        /** A request as fromRoute() reads it: its route parameters. */
        const routed = <P extends Record<string, string>>(params: P) => ({ params })

        const published = (query: Query<typeof Article>) => query.where('status', 'published')
        const byAuthor = (query: Query<typeof Article>, authorId: number) => query.where('authorId', authorId)

        let harness: Harness
        const unit = <T>(work: () => Promise<T>) => harness.unit(work)

        const author = () => Author.create({ name: 'Ada', email: 'ada@example.com', password: new Password('secret') })
        const article = (authorId: number, values: Partial<{ title: string; slug: string; votes: number }> = {}) =>
            Article.create({
                authorId,
                title: values.title ?? 'Hello',
                slug: values.slug ?? 'hello',
                ...(values.votes === undefined ? {} : { votes: values.votes }),
            })

        before(async () => {
            harness = await openHarness(options, 'models')
            await unit(async () => {
                for (const table of ['model_articles', 'model_authors', 'model_badges']) await schema.dropIfExists(table)
                await schema.create('model_authors', (table) => {
                    table.id()
                    table.string('name')
                    table.string('email').unique()
                    table.string('password')
                    table.text('secret').nullable()
                    table.bigInteger('balance').default(0)
                    table.timestamps()
                })
                await schema.create('model_articles', (table) => {
                    table.id()
                    table.foreignId('author_id')
                    table.string('title')
                    table.string('slug').unique()
                    table.text('body').nullable()
                    table.enum('status', ['draft', 'published']).default('draft')
                    table.integer('votes').default(0)
                    table.decimal('rating', 8, 2).nullable()
                    table.boolean('featured').default(false)
                    table.json('meta').nullable()
                    table.date('published_on').nullable()
                    table.timestamp('published_at').nullable()
                    table.timestamps()
                })
                await schema.create('model_badges', (table) => {
                    table.uuid('uuid').primary()
                    table.string('label')
                })
            })
        })

        beforeEach(async () => {
            behaviour.creating = undefined
            behaviour.updating = undefined
            behaviour.deleting = undefined
            behaviour.calls = []
            harness.clock.travelBack()
            harness.clock.freeze(start)
            await unit(async () => {
                for (const table of ['model_articles', 'model_authors', 'model_badges']) await db.table(table).all().delete()
            })
        })

        after(async () => {
            await unit(async () => {
                for (const table of ['model_articles', 'model_authors', 'model_badges']) await schema.dropIfExists(table)
            })
            assert.deepEqual(harness.reported, [])
            await harness.close()
        })

        test('rows are instances of their class, with its methods; JSON leaves out hidden columns', async () => {
            await unit(async () => {
                const created = await author()
                const found = await Author.findOrFail(created.id)
                assert.ok(found instanceof Author)
                assert.equal(found.greeting(), 'Hello, Ada')
                assert.equal(found.email, 'ada@example.com')
                const json = JSON.parse(JSON.stringify(found)) as Record<string, unknown>
                assert.deepEqual(Object.keys(json).sort(), ['balance', 'createdAt', 'email', 'id', 'name', 'updatedAt'])
                assert.equal(json.balance, '0', 'a bigint is written to JSON as a string')
                const written = await article(created.id)
                assert.ok((await Article.query().where('authorId', created.id).firstOrFail()) instanceof Article)
                assert.equal(written.isPublished(), false)
            })
        })

        test('create fills the timestamps and reads back the database defaults', async () => {
            await unit(async () => {
                const ada = await author()
                const created = await article(ada.id)
                assert.equal(typeof created.id, 'number')
                assert.equal(created.status, 'draft')
                assert.equal(created.votes, 0)
                assert.equal(created.featured, false)
                assert.equal(created.body, null)
                assert.equal(created.rating, null)
                assert.equal(created.publishedAt, null)
                assert.ok(created.createdAt.equals(start))
                assert.ok(created.updatedAt.equals(start))
                assert.equal(ada.balance, 0n)
                const stored = await Article.findOrFail(created.id)
                assert.deepEqual({ ...stored }, { ...created })
            })
        })

        test('each column type round-trips as its declared type', async () => {
            await unit(async () => {
                const ada = await Author.create({
                    name: 'Ada',
                    email: 'ada@example.com',
                    password: new Password('secret'),
                    secret: { pin: '1234' },
                    balance: 2n ** 60n,
                })
                const created = await Article.create({
                    authorId: ada.id,
                    title: 'Types',
                    slug: 'types',
                    status: 'published',
                    rating: '12.50',
                    featured: true,
                    meta: { canonical: '/types', tags: ['a', 'b'] },
                    publishedOn: Temporal.PlainDate.from('2026-03-01'),
                    publishedAt: Temporal.Instant.from('2026-03-01T12:00:00.654321Z'),
                })
                const found = await Article.findOrFail(created.id)
                assert.equal(found.status, 'published')
                // SQLite keeps a decimal as a number, so trailing zeros are lost there.
                assert.equal(found.rating, harness.connection.grammar.name === 'sqlite' ? '12.5' : '12.50')
                assert.equal(found.featured, true)
                assert.deepEqual(found.meta, { canonical: '/types', tags: ['a', 'b'] })
                assert.ok(found.publishedOn?.equals('2026-03-01'))
                assert.ok(found.publishedAt?.equals('2026-03-01T12:00:00.654321Z'))
                const reread = await Author.findOrFail(ada.id)
                assert.equal(reread.balance, 2n ** 60n)
                assert.deepEqual(reread.secret, { pin: '1234' })
                const raw = await db.selectOne<{ password: string; secret: string }>(sql`select password, secret from model_authors`)
                assert.match(raw?.password ?? '', /^\$argon2id\$/, 'the password is stored hashed')
                assert.doesNotMatch(raw?.secret ?? '', /1234/, 'the secret is stored encrypted')
                assert.equal(reread.password, raw?.password)
            })
        })

        test('a generated key is filled on create and finds the row', async () => {
            await unit(async () => {
                const badge = await Badge.create({ label: 'First' })
                assert.match(badge.uuid, /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
                assert.equal((await Badge.findOrFail(badge.uuid)).label, 'First')
                const updated = await badge.update({ label: 'Second' })
                assert.equal(updated, badge)
                assert.equal((await Badge.findOrFail(badge.uuid)).label, 'Second')
            })
        })

        test('update writes the keys given, changes the row in place, and maintains updatedAt', async () => {
            await unit(async () => {
                const created = await article((await author()).id)
                harness.clock.travel('1 minute')
                const returned = await created.update({ title: 'New title', publishedAt: start })
                assert.equal(returned, created, 'the same object')
                assert.equal(created.title, 'New title')
                assert.ok(created.publishedAt?.equals(start))
                assert.ok(created.updatedAt.equals(start.add({ minutes: 1 })))
                assert.ok(created.createdAt.equals(start))
                const stored = await Article.findOrFail(created.id)
                assert.equal(stored.title, 'New title')
                assert.equal(stored.slug, 'hello')
                assert.ok(stored.updatedAt.equals(start.add({ minutes: 1 })))
                harness.clock.travel('1 minute')
                await created.update({})
                assert.ok(created.updatedAt.equals(start.add({ minutes: 1 })), 'nothing to write: nothing written')
            })
        })

        test('a row keeps what was added to it when it is written', async () => {
            await unit(async () => {
                const created = await article((await author()).id)
                Object.defineProperty(created, 'comments', { value: ['loaded'], enumerable: true, writable: true })
                await created.update({ title: 'Kept' })
                await created.increment('votes')
                await created.refresh()
                assert.deepEqual((created as unknown as { comments: string[] }).comments, ['loaded'])
            })
        })

        test('increment and decrement run in the database and read the new value back', async () => {
            await unit(async () => {
                const created = await article((await author()).id)
                await Article.query().where('id', created.id).update({ votes: 10 })
                harness.clock.travel('1 minute')
                assert.equal(await created.increment('votes'), created)
                assert.equal(created.votes, 11, 'the value is read back, not added in memory')
                assert.ok(created.updatedAt.equals(start.add({ minutes: 1 })))
                await created.decrement('votes', 3)
                assert.equal(created.votes, 8)
                assert.equal((await Article.findOrFail(created.id)).votes, 8)
                await assert.rejects(created.increment('title' as 'votes'), (error: unknown) => {
                    assert.ok(error instanceof InvalidModelValueError)
                    assert.equal(
                        error.message,
                        'Article.increment() takes a numeric column, and title is not one. The numeric columns are: id, authorId, votes, rating',
                    )
                    return true
                })
            })
        })

        test('refresh reads the row again', async () => {
            await unit(async () => {
                const created = await article((await author()).id)
                await Article.query().where('id', created.id).update({ title: 'Changed elsewhere' })
                assert.equal(await created.refresh(), created)
                assert.equal(created.title, 'Changed elsewhere')
            })
        })

        test('delete removes the row; the object stays readable, and refuses later writes', async () => {
            await unit(async () => {
                const created = await article((await author()).id)
                await created.delete()
                assert.equal(await Article.find(created.id), null)
                assert.equal(created.title, 'Hello')
                await assert.rejects(created.update({ title: 'Again' }), (error: unknown) => {
                    assert.ok(error instanceof ModelNotFoundError)
                    assert.equal(error.status, 404)
                    assert.equal(error.message, `Article ${created.id} was deleted by delete(), so update() cannot write it.`)
                    return true
                })
                await assert.rejects(created.refresh(), ModelNotFoundError)
            })
        })

        test('a write on a row deleted elsewhere is ModelNotFoundError', async () => {
            await unit(async () => {
                const created = await article((await author()).id)
                await Article.query().where('id', created.id).delete()
                await assert.rejects(created.update({ title: 'Gone' }), (error: unknown) => {
                    assert.ok(error instanceof ModelNotFoundError)
                    assert.equal(error.message, `No Article has the key ${created.id}.`)
                    return true
                })
                await assert.rejects(created.increment('votes'), ModelNotFoundError)
                await assert.rejects(created.refresh(), ModelNotFoundError)
            })
        })

        test('reading: find, findMany, firstOrFail, sole, pluck, value, scopes and chosen columns', async () => {
            await unit(async () => {
                const ada = await author()
                const one = await article(ada.id, { title: 'One', slug: 'one', votes: 5 })
                const two = await article(ada.id, { title: 'Two', slug: 'two', votes: 50 })
                await two.update({ status: 'published' })
                assert.equal((await Article.find(one.id))?.title, 'One')
                assert.equal(await Article.find(one.id + two.id + 1000), null)
                await assert.rejects(Article.findOrFail(0), (error: unknown) => {
                    assert.ok(error instanceof ModelNotFoundError)
                    assert.equal(error.message, 'No Article has the key 0.')
                    return true
                })
                assert.deepEqual((await Article.findMany([one.id, two.id])).map((row) => row.title).sort(), ['One', 'Two'])
                assert.deepEqual(await Article.findMany([]), [])
                assert.equal((await Article.all()).length, 2)
                assert.equal((await Article.query().scope(published).scope(byAuthor, ada.id).sole()).title, 'Two')
                await assert.rejects(Article.query().where('votes', '>', 1000).firstOrFail(), (error: unknown) => {
                    assert.ok(error instanceof ModelNotFoundError)
                    assert.equal(error.message, 'No Article matches the query.')
                    return true
                })
                await assert.rejects(Article.query().where('votes', '>', 1000).sole(), ModelNotFoundError)
                assert.deepEqual(await Article.query().orderBy('votes').pluck('title'), ['One', 'Two'])
                assert.ok(((await Article.query().latest('votes').value('createdAt')) as Temporal.Instant).equals(start))
                assert.equal(await Article.query().max('votes'), 50)
                assert.equal(await Article.query().whereNull('publishedAt').count(), 2)
                const picked = await Article.query().select('id', 'title').orderBy('id').get()
                assert.deepEqual(picked, [
                    { id: one.id, title: 'One' },
                    { id: two.id, title: 'Two' },
                ])
                assert.ok(!(picked[0] instanceof Article), 'chosen columns are plain objects')
                const rows: string[] = []
                for await (const row of Article.query().orderBy('id').cursor()) rows.push((row as Article).title)
                assert.deepEqual(rows, ['One', 'Two'])
                await Article.query().chunkById(1, (page) => {
                    assert.ok(page[0] instanceof Article)
                })
            })
        })

        test('an unknown column or an invalid value is refused before any statement runs', async () => {
            await unit(async () => {
                const ada = await author()
                await assert.rejects(
                    Article.create({ authorId: ada.id, title: 'x', slug: 'x', isAdmin: true } as never),
                    (error: unknown) => {
                        assert.ok(error instanceof UnknownModelColumnError)
                        assert.equal(
                            error.message,
                            'Article has no column "isAdmin". Its columns are: id, authorId, title, slug, body, status, votes, rating, featured, meta, publishedOn, publishedAt, createdAt, updatedAt',
                        )
                        return true
                    },
                )
                await assert.rejects(ada.update({ admin: true } as never), UnknownModelColumnError)
                await assert.rejects(Article.create({ authorId: ada.id, title: 'x', slug: 'x', status: 'archived' as 'draft' }), {
                    message: 'Article.status is one of "draft", "published", not "archived".',
                })
                await assert.rejects(Author.create({ name: 'B', email: 'b@example.com', password: 'plain' as never }), {
                    message:
                        'Author.password takes a Password, which is hashed before it is stored, or a password hash. Wrap the text: new Password(text). A plain string is refused so that no password is stored as it was typed.',
                })
                await assert.rejects(Article.create({ authorId: ada.id, title: null as never, slug: 'x' }), {
                    message: 'Article.title cannot be null: the column is not nullable. If it may be empty, declare it with .nullable().',
                })
                assert.equal(await Article.query().count(), 0)
            })
        })

        test('firstOrCreate and updateOrCreate find by their attributes, or create', async () => {
            await unit(async () => {
                const ada = await author()
                const [created, isNew] = await Article.firstOrCreate({ slug: 'hello' }, { authorId: ada.id, title: 'Hello' })
                assert.equal(isNew, true)
                const [found, again] = await Article.firstOrCreate({ slug: 'hello' }, { authorId: ada.id, title: 'Other' })
                assert.equal(again, false)
                assert.equal(found.id, created.id)
                assert.equal(found.title, 'Hello')
                const updated = await Article.updateOrCreate({ slug: 'hello' }, { authorId: ada.id, title: 'Updated' })
                assert.equal(updated.id, created.id)
                assert.equal(updated.title, 'Updated')
                const fresh = await Article.updateOrCreate({ slug: 'fresh' }, { authorId: ada.id, title: 'Fresh' })
                assert.notEqual(fresh.id, created.id)
                assert.equal(await Article.query().count(), 2)
            })
        })

        test('destroy deletes by key, one row at a time so that hooks run', async () => {
            await unit(async () => {
                const ada = await author()
                const one = await article(ada.id, { slug: 'one' })
                const two = await article(ada.id, { slug: 'two' })
                behaviour.calls = []
                assert.equal(await Article.destroy([one.id, two.id, 0]), 2)
                assert.deepEqual(behaviour.calls, ['deleting', 'deleting'])
                assert.equal(await Article.query().count(), 0)
            })
        })

        test('insertMany and upsert write many rows without hooks; upsert keeps createdAt', async () => {
            await unit(async () => {
                const ada = await author()
                behaviour.calls = []
                assert.equal(
                    await Article.insertMany([
                        { authorId: ada.id, title: 'One', slug: 'one' },
                        { authorId: ada.id, title: 'Two', slug: 'two' },
                    ]),
                    2,
                )
                assert.deepEqual(behaviour.calls, [])
                const one = await Article.query().where('slug', 'one').firstOrFail()
                assert.ok(one.createdAt.equals(start))
                harness.clock.travel('1 hour')
                await Article.upsert(
                    [
                        { authorId: ada.id, title: 'One again', slug: 'one' },
                        { authorId: ada.id, title: 'Three', slug: 'three' },
                    ],
                    'slug',
                )
                const again = await Article.query().where('slug', 'one').firstOrFail()
                assert.equal(again.title, 'One again')
                assert.ok(again.createdAt.equals(start), 'createdAt is not overwritten')
                assert.ok(again.updatedAt.equals(start.add({ hours: 1 })))
                assert.deepEqual(await Article.query().orderBy('slug').pluck('slug'), ['one', 'three', 'two'])
                await Article.upsert([{ authorId: ada.id, title: 'Ignored', slug: 'two', votes: 7 }], ['slug'], ['votes'])
                const two = await Article.query().where('slug', 'two').firstOrFail()
                assert.equal(two.title, 'Two', 'only the columns named are updated')
                assert.equal(two.votes, 7)
                assert.deepEqual(behaviour.calls, [])
            })
        })

        test('hooks change the values, refuse writes, and run inside the write’s transaction', async () => {
            await unit(async () => {
                const ada = await author()
                behaviour.creating = (values) => {
                    assert.equal(db.inTransaction(), true)
                    return { ...values, title: String(values.title).toUpperCase() }
                }
                const created = await article(ada.id)
                assert.equal(created.title, 'HELLO')
                assert.equal((await Article.findOrFail(created.id)).title, 'HELLO')

                behaviour.updating = (_row, values) => ({ ...values, body: 'from the hook' })
                await created.update({ title: 'Changed' })
                assert.equal(created.body, 'from the hook')

                behaviour.updating = () => {
                    throw new Error('Refused.')
                }
                await assert.rejects(created.update({ title: 'Never' }), { message: 'Refused.' })
                assert.equal(created.title, 'Changed')
                assert.equal((await Article.findOrFail(created.id)).title, 'Changed')

                behaviour.deleting = () => {
                    throw new Error('Unpublish it first.')
                }
                await assert.rejects(created.delete(), { message: 'Unpublish it first.' })
                assert.notEqual(await Article.find(created.id), null)

                // The hook's own writes roll back with the insert.
                behaviour.creating = async (values) => {
                    await db.table('model_authors').insert({
                        name: 'From the hook',
                        email: 'hook@example.com',
                        password: '$argon2id$x',
                        created_at: start,
                        updated_at: start,
                    })
                    return values
                }
                await assert.rejects(article(ada.id, { slug: 'hello' }))
                assert.equal(await db.table('model_authors').where('email', 'hook@example.com').count(), 0)
            })
        })

        test('query writes skip the hooks, but convert values and maintain updatedAt', async () => {
            await unit(async () => {
                const ada = await author()
                const created = await article(ada.id)
                behaviour.updating = () => {
                    throw new Error('Not called.')
                }
                harness.clock.travel('1 minute')
                assert.equal(
                    await Article.query()
                        .where('id', created.id)
                        .update({ title: 'Bulk', meta: { canonical: '/bulk' } }),
                    1,
                )
                const stored = await Article.findOrFail(created.id)
                assert.equal(stored.title, 'Bulk')
                assert.deepEqual(stored.meta, { canonical: '/bulk' })
                assert.ok(stored.updatedAt.equals(start.add({ minutes: 1 })))
                await Author.query()
                    .where('id', ada.id)
                    .update({ password: new Password('changed') })
                assert.match((await Author.findOrFail(ada.id)).password, /^\$argon2id\$/)
                await assert.rejects(Article.query().update({ title: 'All' }), { code: 'E_UNSCOPED_WRITE' })
            })
        })

        test('hidden columns are not enumerable: JSON, toWire, spreading, log lines and inspect leave them out', async () => {
            await unit(async () => {
                const created = await Author.create({
                    name: 'Ada',
                    email: 'ada@example.com',
                    password: new Password('secret'),
                    secret: { pin: '4321' },
                })
                const found = await Author.findOrFail(created.id)
                const changed = await (await Author.findOrFail(created.id)).update({
                    password: new Password('other'),
                    secret: { pin: '8765' },
                })
                const partial = await Author.query().select('id', 'name').firstOrFail()
                const chosen = await Author.query().select('id', 'password', 'secret').firstOrFail()
                assert.match(found.password, /^\$argon2id\$/, 'the row still reads a hidden column')
                assert.deepEqual(found.secret, { pin: '4321' })
                assert.deepEqual(chosen.secret, { pin: '8765' })
                const visible = ['balance', 'createdAt', 'email', 'id', 'name', 'updatedAt']
                for (const [label, row] of [
                    ['created', created],
                    ['found', found],
                    ['updated', changed],
                    ['chosen columns', chosen],
                ] as const) {
                    const leaks = (text: string) => /argon2id|4321|8765/.test(text)
                    assert.equal(leaks(JSON.stringify(row)), false, `${label}: JSON`)
                    assert.equal(leaks(JSON.stringify(toWire({ author: row, list: [row] }))), false, `${label}: toWire`)
                    const spread = JSON.stringify({ ...row }, (_key, value: unknown) => (typeof value === 'bigint' ? String(value) : value))
                    assert.equal(leaks(spread), false, `${label}: spread`)
                    assert.equal(leaks(inspect(row, { depth: 5 })), false, `${label}: inspect`)
                    const record = {
                        time: start,
                        level: 'info' as const,
                        message: 'signed in',
                        context: redact({ author: row }, new Set()) as Record<string, unknown>,
                        scope: {},
                        channel: 'test',
                    }
                    assert.equal(leaks(formatJson(record)) || leaks(formatText(record, false)), false, `${label}: log line`)
                    assert.deepEqual(
                        Object.keys(row).filter((key) => key === 'password' || key === 'secret'),
                        [],
                        `${label}: keys`,
                    )
                }
                assert.deepEqual(Object.keys(toWire(found) as object).sort(), visible)
                assert.deepEqual(Object.keys(found.toJSON()).sort(), visible)
                // Refreshing reads the hidden columns again, still hidden.
                const refreshed = await found.refresh()
                assert.deepEqual(refreshed.secret, { pin: '8765' })
                assert.equal(Object.keys(refreshed).includes('secret'), false)
                assert.deepEqual(Object.keys(partial).sort(), ['id', 'name'])
            })
        })

        test('fromRoute() finds the row a route parameter names, and anything else is a 404', async () => {
            await unit(async () => {
                const ada = await author()
                const hello = await article(ada.id)
                await Article.query().where('id', hello.id).update({ status: 'published' })
                const draft = await article(ada.id, { title: 'Draft', slug: 'draft' })
                const found = await Article.fromRoute(routed({ article: String(hello.id) }), 'article')
                assert.ok(found instanceof Article)
                assert.equal(found.id, hello.id)
                assert.equal((await Article.fromRoute(routed({ article: 'draft' }), 'article', 'slug')).id, draft.id)
                assert.equal(
                    (
                        await Article.query()
                            .scope(published)
                            .fromRoute(routed({ article: 'hello' }), 'article', 'slug')
                    ).id,
                    hello.id,
                )
                await assert.rejects(
                    Article.query()
                        .scope(published)
                        .fromRoute(routed({ article: 'draft' }), 'article', 'slug'),
                    {
                        code: 'E_MODEL_NOT_FOUND',
                        status: 404,
                        message: 'No Article has slug "draft".',
                    },
                )
                await assert.rejects(Article.fromRoute(routed({ article: '987654' }), 'article'), {
                    status: 404,
                    message: 'No Article has the key 987654.',
                })
                for (const value of ['abc', '1.5', '99999999999999999999', ''])
                    await assert.rejects(Article.fromRoute(routed({ article: value }), 'article'), { status: 404 }, value)
                // A UUID key, malformed or not.
                const gold = await Badge.create({ label: 'gold' })
                assert.equal((await Badge.fromRoute(routed({ badge: gold.uuid }), 'badge')).label, 'gold')
                await assert.rejects(Badge.fromRoute(routed({ badge: 'not-a-uuid' }), 'badge'), { status: 404 })
                // routeKey changes the default column.
                assert.equal((await LabelledBadge.fromRoute(routed({ badge: 'gold' }), 'badge')).uuid, gold.uuid)
                await assert.rejects(LabelledBadge.fromRoute(routed({ badge: gold.uuid }), 'badge'), {
                    message: `No LabelledBadge has label "${gold.uuid}".`,
                })
            })
        })

        test('fromRoute() names the mistakes', async () => {
            await unit(async () => {
                await assert.rejects(Article.fromRoute(routed({ post: '1', comment: '2' }), 'article' as never), {
                    code: 'E_INVALID_MODEL_VALUE',
                    message: 'Article.fromRoute(): the request has no route parameter "article". Its parameters are: post, comment.',
                })
                await assert.rejects(Article.fromRoute(routed({}), 'article' as never), {
                    message: 'Article.fromRoute(): the request has no route parameter "article". Its route has none.',
                })
                await assert.rejects(Article.fromRoute(null as never, 'article' as never), {
                    message:
                        "Article.fromRoute() takes the request first, then the parameter's name: Article.fromRoute(request, 'article').",
                })
                await assert.rejects(Article.fromRoute(routed({ article: '1' }), 'article', 'nope' as never), UnknownModelColumnError)
                await assert.rejects(Article.fromRoute(routed({ article: '1' }), 'article', 'publishedAt'), {
                    message: 'Article.fromRoute() finds a row by a key or a text column, and publishedAt is a timestamp column.',
                })
                await assert.rejects(Author.fromRoute(routed({ author: 'x' }), 'author', 'password'), {
                    message: 'Author.fromRoute() finds a row by a key or a text column, and password is hidden.',
                })
            })
        })

        test('unique() and exists() ask the database, inside the ambient transaction', async () => {
            await unit(async () => {
                const errors = async (form: { validate(data: unknown): Promise<unknown> }, data: unknown) => {
                    try {
                        await form.validate(data)
                        return {}
                    } catch (error) {
                        if (error instanceof ValidationError) return { ...error.errors }
                        throw error
                    }
                }
                const ada = await author()
                const grace = await Author.create({ name: 'Grace', email: 'grace@example.com', password: new Password('x') })
                await article(ada.id, { slug: 'ada-post' })
                const signUp = input({ email: v.string().required().unique(Author, 'email'), mentor: v.number().exists(Author) }).authorize(
                    anyone,
                )
                assert.deepEqual(await errors(signUp, { email: 'linus@example.com', mentor: ada.id }), {})
                assert.deepEqual(await errors(signUp, { email: 'ada@example.com', mentor: 987654 }), {
                    email: ['The email has already been taken.'],
                    mentor: ['The selected mentor is invalid.'],
                })
                // The row being updated may keep its value; another row may not take it.
                const profile = (row: Author) => input({ email: v.string().unique(Author, 'email', { ignore: row }) }).authorize(anyone)
                assert.deepEqual(await errors(profile(ada), { email: 'ada@example.com' }), {})
                assert.deepEqual(await errors(profile(grace), { email: 'ada@example.com' }), {
                    email: ['The email has already been taken.'],
                })
                const byKey = input({ email: v.string().unique(Author, 'email', { ignore: grace.id }) }).authorize(anyone)
                assert.deepEqual(await errors(byKey, { email: 'grace@example.com' }), {})
                // A constraint narrows the rows; a value that cannot be the column's fails without a database error.
                const own = (authorId: number) =>
                    input({ slug: v.string().exists(Article, 'slug', (query) => query.where('authorId', authorId)) }).authorize(anyone)
                assert.deepEqual(await errors(own(ada.id), { slug: 'ada-post' }), {})
                assert.deepEqual(await errors(own(grace.id), { slug: 'ada-post' }), { slug: ['The selected slug is invalid.'] })
                const anyKey = input({ author: v.string().exists(Author) }).authorize(anyone)
                assert.deepEqual(await errors(anyKey, { author: String(ada.id) }), {})
                assert.deepEqual(await errors(anyKey, { author: 'abc' }), { author: ['The selected author is invalid.'] })
                const badge = await Badge.create({ label: 'gold' })
                const badges = input({ badge: v.string().exists(Badge) }).authorize(anyone)
                assert.deepEqual(await errors(badges, { badge: badge.uuid }), {})
                assert.deepEqual(await errors(badges, { badge: 'not-a-uuid' }), { badge: ['The selected badge is invalid.'] })
                // A row created in the transaction counts inside it, and not once it is rolled back.
                const fresh = input({ email: v.string().unique(Author, 'email') }).authorize(anyone)
                await assert.rejects(
                    db.transaction(async () => {
                        await Author.create({ name: 'Linus', email: 'linus@example.com', password: new Password('x') })
                        assert.deepEqual(await errors(fresh, { email: 'linus@example.com' }), {
                            email: ['The email has already been taken.'],
                        })
                        throw new Error('roll back')
                    }),
                    { message: 'roll back' },
                )
                assert.deepEqual(await errors(fresh, { email: 'linus@example.com' }), {})
            })
        })

        test('a database rule names a column of the model, and never a hashed or encrypted one', () => {
            assert.throws(() => v.string().unique(Author, 'mail' as never), UnknownModelColumnError)
            assert.throws(() => v.string().unique(Author, 'password'), {
                code: 'E_INVALID_MODEL_VALUE',
                message: 'unique() compares stored values, and Author.password is hashed.',
            })
            assert.throws(() => v.string().exists(Author, 'secret' as never), {
                code: 'E_INVALID_MODEL_VALUE',
                message: 'exists() compares stored values, and Author.secret is encrypted.',
            })
        })

        test('the models match their tables, and each difference from a table is named', async () => {
            class Drifted extends Model('model_drifted', {
                id: column.id(),
                title: column.string(),
                note: column.string().nullable(),
                views: column.integer(),
                flag: column.boolean(),
            }) {}
            class Ghost extends Model('model_ghosts', { id: column.id() }) {}
            await unit(async () => {
                assert.deepEqual(await compareModels([Author, Article, Badge, LabelledBadge]), [])
                await schema.dropIfExists('model_drifted')
                await schema.create('model_drifted', (table) => {
                    table.id()
                    table.string('note')
                    table.integer('views').nullable()
                    table.string('flag')
                })
                try {
                    const drift = await compareModels([Drifted, Ghost])
                    assert.deepEqual(
                        drift.map(({ model, table, property }) => `${model} ${table} ${property}`),
                        [
                            'Drifted model_drifted title',
                            'Drifted model_drifted note',
                            'Drifted model_drifted views',
                            'Drifted model_drifted flag',
                            'Ghost model_ghosts null',
                        ],
                    )
                    assert.deepEqual(
                        drift.map((difference) => difference.message),
                        [
                            'Drifted.title: the table "model_drifted" has no column "title".',
                            'Drifted.note is nullable() in the model, and the column "note" is NOT NULL: writing null fails.',
                            'Drifted.views is not nullable in the model, and the column "views" accepts NULL: a null read from it breaks the type. Add .nullable(), or make the column NOT NULL.',
                            drift[3]?.message,
                            'Ghost: the table "model_ghosts" does not exist. Create it in a migration, or name the model\'s table.',
                        ],
                    )
                    assert.match(
                        drift[3]?.message ?? '',
                        /^Drifted\.flag is declared column\.boolean\(\), which reads a boolean, and the column "flag" is \S.*\.$/,
                    )
                } finally {
                    await schema.dropIfExists('model_drifted')
                }
            })
        })

        test('new Model() is refused: rows come from the database', () => {
            assert.throws(() => new Article(), {
                message:
                    'Article rows come from the database: Article.create({ … }) inserts one and Article.find(id) reads one. new Article() is not supported.',
            })
        })
    })
}
