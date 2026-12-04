// The factories conformance suite: rows made by factories through their models, with states, sequences and overrides;
// the parents of `belongsTo` relationships made by registered factories, given with `for()`, or reused with
// `recycle()`; children with `has()` and pivot rows with `attach()`; the same rows from the same seed; and seeders,
// which run once per run and, through `runSeeder()`, in one transaction. Each test runs against the database under
// test, over tables the suite creates.
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import { db } from '../../db/index.ts'
import { defineFactory, defineSeeder, Faker, runSeeder, seed } from '../../factory/index.ts'
import { belongsTo, belongsToMany, column, hasMany, Model } from '../../model/index.ts'
import { schema } from '../../schema/index.ts'
import { type ConformanceDatabase, type Harness, openHarness } from './harness.ts'

const tables = ['fac_posts_fac_tags', 'fac_comments', 'fac_posts', 'fac_tags', 'fac_images', 'fac_galleries', 'fac_users'] as const

/** Runs the factories conformance suite: `testFactories('postgres', { connection: { url } })`. */
export function testFactories(name: string, options: ConformanceDatabase): void {
    describe(`factories: ${name}`, () => {
        class User extends Model('fac_users', {
            id: column.id(),
            name: column.string(),
            email: column.string(),
            password: column.password(),
            admin: column.boolean().default(),
        }) {
            override relations() {
                return { posts: hasMany(() => Post) }
            }
        }

        class Post extends Model('fac_posts', {
            id: column.id(),
            userId: column.foreignId(),
            editorId: column.foreignId().nullable(),
            title: column.string(),
            slug: column.string(),
            status: column.enum(['draft', 'published']),
            publishedAt: column.timestamp().nullable(),
        }) {
            override relations() {
                return {
                    user: belongsTo(() => User),
                    editor: belongsTo(() => User),
                    comments: hasMany(() => Comment),
                    tags: belongsToMany(() => Tag, { pivot: { columns: ['note'] } }),
                }
            }
        }

        class Comment extends Model('fac_comments', {
            id: column.id(),
            postId: column.foreignId(),
            userId: column.foreignId(),
            body: column.text(),
        }) {
            override relations() {
                return { post: belongsTo(() => Post), user: belongsTo(() => User) }
            }
        }

        class Tag extends Model('fac_tags', { id: column.id(), name: column.string() }) {}

        class Gallery extends Model('fac_galleries', { id: column.id(), title: column.string() }) {}

        class Image extends Model('fac_images', { id: column.id(), galleryId: column.foreignId(), path: column.string() }) {
            override relations() {
                return { gallery: belongsTo(() => Gallery) }
            }
        }

        const users = defineFactory(User, (fake) => ({
            name: fake.name(),
            email: fake.unique.email(),
            password: fake.password(),
        }))
        const posts = defineFactory(Post, (fake) => ({
            title: fake.sentence(4),
            slug: fake.unique.slug(),
            status: 'draft',
        }))
        const published = posts.state((fake) => ({ status: 'published', publishedAt: fake.past('30 days') }))
        const comments = defineFactory(Comment, (fake) => ({ body: fake.paragraph(1) }))
        const tags = defineFactory(Tag, (fake) => ({ name: fake.unique.word() }))
        const images = defineFactory(Image, (fake) => ({ path: `${fake.slug(2)}.png` }))

        let harness: Harness
        const unit = <T>(work: () => Promise<T>) => harness.unit(work)

        before(async () => {
            harness = await openHarness(options, 'factories')
            for (const factory of [users, posts, comments, tags]) assert.equal(harness.factories.add(factory, 'the suite'), null)
            await unit(async () => {
                for (const table of tables) await schema.dropIfExists(table)
                await schema.create('fac_users', (table) => {
                    table.id()
                    table.string('name')
                    table.string('email').unique()
                    table.string('password')
                    table.boolean('admin').default(false)
                })
                await schema.create('fac_posts', (table) => {
                    table.id()
                    table.foreignId('user_id')
                    table.foreignId('editor_id').nullable()
                    table.string('title')
                    table.string('slug').unique()
                    table.string('status')
                    table.timestamp('published_at').nullable()
                })
                await schema.create('fac_comments', (table) => {
                    table.id()
                    table.foreignId('post_id')
                    table.foreignId('user_id')
                    table.text('body')
                })
                await schema.create('fac_tags', (table) => {
                    table.id()
                    table.string('name').unique()
                })
                await schema.create('fac_posts_fac_tags', (table) => {
                    table.foreignId('post_id')
                    table.foreignId('tag_id')
                    table.string('note').nullable()
                })
                await schema.create('fac_galleries', (table) => {
                    table.id()
                    table.string('title')
                })
                await schema.create('fac_images', (table) => {
                    table.id()
                    table.foreignId('gallery_id')
                    table.string('path')
                })
            })
        })

        beforeEach(async () => {
            harness.faker = new Faker(7)
            await unit(async () => {
                for (const table of tables) await db.table(table).all().delete()
            })
        })

        after(async () => {
            await unit(async () => {
                for (const table of tables) await schema.dropIfExists(table)
            })
            assert.deepEqual(harness.reported, [])
            await harness.close()
        })

        const counts = async () =>
            Object.fromEntries(await Promise.all(tables.map(async (table) => [table, await db.table(table).count()] as const)))

        test('create() inserts through the model and returns rows; count() makes an array; make() inserts nothing', async () => {
            await unit(async () => {
                const ada = await users.create({ name: 'Ada' })
                assert.ok(ada instanceof User)
                assert.equal(ada.name, 'Ada')
                assert.match(ada.email, /^[a-z]+\.[a-z]+@example\.(com|org|net)$/)
                assert.equal(ada.admin, false, 'a column with a database default is read back')
                assert.equal(typeof ada.id, 'number')
                const many = await users.count(3).create()
                assert.equal(many.length, 3)
                assert.ok(many.every((row) => row instanceof User))
                assert.deepEqual(await users.count(0).create(), [])
                const made = users.make({ name: 'Grace' })
                assert.equal(made.name, 'Grace')
                assert.equal(typeof made.password, 'string')
                assert.equal(users.count(2).make().length, 2)
                assert.equal(await User.query().count(), 4)
            })
        })

        test('states, then the sequence, then the values given apply over the definition, in that order', async () => {
            await unit(async () => {
                const ada = await users.create()
                const rows = await published
                    .state({ title: 'From the state' })
                    .sequence((index) => ({ slug: `post-${index + 1}` }))
                    .count(3)
                    .create({ userId: ada.id })
                assert.deepEqual(
                    rows.map((row) => [row.title, row.slug, row.status, row.publishedAt !== null]),
                    [
                        ['From the state', 'post-1', 'published', true],
                        ['From the state', 'post-2', 'published', true],
                        ['From the state', 'post-3', 'published', true],
                    ],
                )
                const cycled = await posts
                    .sequence({ status: 'draft' }, { status: 'published' })
                    .count(3)
                    .create({ userId: ada.id, title: 'Given' })
                assert.deepEqual(
                    cycled.map((row) => [row.status, row.title]),
                    [
                        ['draft', 'Given'],
                        ['published', 'Given'],
                        ['draft', 'Given'],
                    ],
                )
                const past = rows[0]!.publishedAt!
                assert.ok(Temporal.Instant.compare(past, harness.clock.now()) <= 0)
                assert.ok(Temporal.Instant.compare(past, harness.clock.now().subtract({ hours: 24 * 30 })) >= 0)
            })
        })

        test('a belongsTo left out gets a parent from its model’s registered factory; a nullable one stays null', async () => {
            await unit(async () => {
                const comment = await comments.create()
                const post = await Post.findOrFail(comment.postId)
                assert.equal(post.editorId, null, 'a nullable foreign key is left null')
                assert.ok(await User.find(post.userId))
                assert.ok(await User.find(comment.userId))
                assert.deepEqual(await counts(), {
                    fac_posts_fac_tags: 0,
                    fac_comments: 1,
                    fac_posts: 1,
                    fac_tags: 0,
                    fac_images: 0,
                    fac_galleries: 0,
                    fac_users: 2,
                })
                await comments.count(2).create()
                assert.equal(await Post.query().count(), 3, 'each row gets its own parent')
                await assert.rejects(images.create(), {
                    code: 'E_FACTORY',
                    message:
                        "The Image factory needs Image.galleryId: the values leave it out, and Gallery has no factory in database/factories/. Pass a parent with .for('gallery', row), set galleryId, or define a factory for Gallery.",
                })
                const gallery = await Gallery.create({ title: 'Trips' })
                assert.equal((await images.create({ galleryId: gallery.id })).galleryId, gallery.id)
            })
        })

        test('for() takes a row, or a factory that makes one parent for all the rows', async () => {
            await unit(async () => {
                const ada = await users.create({ name: 'Ada' })
                const mine = await posts.for('user', ada).count(2).create()
                assert.deepEqual(
                    mine.map((post) => post.userId),
                    [ada.id, ada.id],
                )
                const before = await User.query().count()
                const shared = await posts
                    .for('user', users.state({ name: 'Grace' }))
                    .for('editor', ada)
                    .count(3)
                    .create()
                assert.equal(await User.query().count(), before + 1, 'one parent for the three posts')
                assert.equal(new Set(shared.map((post) => post.userId)).size, 1)
                assert.equal((await User.findOrFail(shared[0]!.userId)).name, 'Grace')
                assert.deepEqual(
                    shared.map((post) => post.editorId),
                    [ada.id, ada.id, ada.id],
                )
            })
        })

        test('has() makes children for each row; attach() links rows through the pivot, with its values', async () => {
            await unit(async () => {
                const [first, second] = await posts
                    .has('comments', comments.count(2))
                    .attach('tags', tags.count(2), { note: 'seeded' })
                    .count(2)
                    .create()
                for (const post of [first!, second!]) {
                    const loaded = await post.load('comments', 'tags')
                    assert.equal(loaded.comments.length, 2)
                    assert.ok(loaded.comments.every((comment) => comment.postId === post.id))
                    assert.deepEqual(
                        loaded.tags.map((tag) => tag.pivot.note),
                        ['seeded', 'seeded'],
                    )
                }
                const news = await Tag.create({ name: 'news' })
                const linked = await posts.attach('tags', [news]).create()
                assert.deepEqual((await linked.related('tags').pluck('name')).sort(), ['news'])
                assert.equal(await Tag.query().count(), 5)
            })
        })

        test('recycle() reuses rows as parents, in the factories that make parents and children too', async () => {
            await unit(async () => {
                const ada = await users.create({ name: 'Ada' })
                const before = await User.query().count()
                const post = await posts.recycle(ada).has('comments', comments.count(2)).create()
                assert.equal(post.userId, ada.id)
                const written = await post.related('comments').get()
                assert.deepEqual(
                    written.map((comment) => comment.userId),
                    [ada.id, ada.id],
                )
                const comment = await comments.recycle([ada]).create()
                assert.equal(comment.userId, ada.id)
                assert.equal((await Post.findOrFail(comment.postId)).userId, ada.id, 'the parent made for the comment recycles too')
                assert.equal(await User.query().count(), before, 'no user was made')
            })
        })

        test('the same seed makes the same rows; unique values hold within the run', async () => {
            await unit(async () => {
                harness.faker = new Faker(2026)
                const first = await users.count(5).create()
                await db.table('fac_users').all().delete()
                harness.faker = new Faker(2026)
                const second = await users.count(5).create()
                assert.deepEqual(
                    first.map((user) => [user.name, user.email]),
                    second.map((user) => [user.name, user.email]),
                )
                harness.faker = new Faker(9)
                const many = await tags.count(150).create()
                assert.equal(new Set(many.map((tag) => tag.name)).size, 150, 'more tags than words: the rest are numbered')
            })
        })

        test('seed() runs a seeder at most once per run; runSeeder() runs one in a transaction', async () => {
            const ran: string[] = []
            const people = defineSeeder('people', async () => {
                ran.push('people')
                await users.count(2).create()
            })
            const content = defineSeeder('content', async () => {
                ran.push('content')
                await seed(people)
                await posts.count(2).create()
            })
            const database = defineSeeder('database', async () => {
                ran.push('database')
                await seed(people)
                await seed(content)
            })
            await unit(async () => {
                assert.deepEqual(await runSeeder(database), ['database', 'people', 'content'])
                assert.deepEqual(ran, ['database', 'people', 'content'])
                assert.equal(await User.query().count(), 4, 'two people, and the parents of two posts')
                assert.equal(await Post.query().count(), 2)
                const failing = defineSeeder('failing', async () => {
                    await users.create({ name: 'Left behind?' })
                    throw new Error('seeding failed')
                })
                await assert.rejects(runSeeder(failing), { message: 'seeding failed' })
                assert.equal(await User.query().where('name', 'Left behind?').count(), 0, 'rolled back')
                assert.deepEqual(await seed(people), ['people'], 'outside a run, seed() starts one')
            })
        })
    })
}
