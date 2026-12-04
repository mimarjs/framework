// The relationships conformance suite: each kind of relationship loaded with `with()`, `load()` and `loadMany()`, nested
// and constrained, with pivot columns and `ofMany`; one query per relationship, counted on `mimar:db.query`; the error
// for a relationship read but not loaded; `refresh()` loading again what a row had loaded. Each test runs against the
// database under test, over tables the suite creates.
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import { databaseQueryChannel, db, type QueryEvent } from '../../db/index.ts'
import {
    belongsTo,
    belongsToMany,
    column,
    hasMany,
    hasOne,
    InvalidModelValueError,
    Model,
    RelationNotLoadedError,
    UnknownRelationError,
} from '../../model/index.ts'
import { schema } from '../../schema/index.ts'
import { type ConformanceDatabase, type Harness, openHarness } from './harness.ts'

const tables = ['rel_posts_rel_tags', 'rel_comments', 'rel_profiles', 'rel_posts', 'rel_tags', 'rel_users'] as const

/** Runs the relationships conformance suite: `testRelationships('postgres', { connection: { url } })`. */
export function testRelationships(name: string, options: ConformanceDatabase): void {
    describe(`relationships: ${name}`, () => {
        class User extends Model('rel_users', {
            id: column.id(),
            name: column.string(),
        }) {
            override relations() {
                return {
                    posts: hasMany(() => Post),
                    profile: hasOne(() => Profile),
                    latestPost: hasOne(() => Post, { ofMany: 'latest' }),
                    firstPost: hasOne(() => Post, { ofMany: 'oldest' }),
                    topPost: hasOne(() => Post, { ofMany: { max: 'votes' } }),
                }
            }

            shout(): string {
                return this.name.toUpperCase()
            }
        }

        class Profile extends Model('rel_profiles', {
            id: column.id(),
            userId: column.foreignId(),
            bio: column.string(),
        }) {}

        class Post extends Model('rel_posts', {
            id: column.id(),
            userId: column.foreignId(),
            editorId: column.foreignId().nullable(),
            title: column.string(),
            votes: column.integer().default(),
        }) {
            override relations() {
                return {
                    user: belongsTo(() => User),
                    editor: belongsTo(() => User),
                    comments: hasMany(() => Comment),
                    approvedComments: hasMany(() => Comment, { foreignKey: 'postId', scope: (query) => query.where('approved', true) }),
                    tags: belongsToMany(() => Tag, { pivot: { columns: ['note'], timestamps: true } }),
                }
            }
        }

        class Comment extends Model('rel_comments', {
            id: column.id(),
            postId: column.foreignId(),
            userId: column.foreignId(),
            body: column.string(),
            approved: column.boolean().default(),
        }) {
            override relations() {
                return { post: belongsTo(() => Post), user: belongsTo(() => User) }
            }
        }

        class Tag extends Model('rel_tags', { id: column.id(), name: column.string() }) {
            override relations() {
                return { posts: belongsToMany(() => Post) }
            }
        }

        let harness: Harness
        const unit = <T>(work: () => Promise<T>) => harness.unit(work)

        /** What `work` returns, and the statements it ran. */
        const counted = async <T>(work: () => Promise<T>): Promise<[T, number]> => {
            let count = 0
            const subscriber = { start: (_event: QueryEvent) => void count++ }
            databaseQueryChannel.subscribe(subscriber)
            try {
                return [await work(), count]
            } finally {
                databaseQueryChannel.unsubscribe(subscriber)
            }
        }

        /** Ada wrote two posts, Grace one; Ada's first has two comments (one approved) and two tags. */
        const seed = async () => {
            const ada = await User.create({ name: 'Ada' })
            const grace = await User.create({ name: 'Grace' })
            await User.create({ name: 'Linus' })
            await Profile.create({ userId: ada.id, bio: 'Countess' })
            const first = await Post.create({ userId: ada.id, editorId: grace.id, title: 'First', votes: 5 })
            const second = await Post.create({ userId: ada.id, title: 'Second', votes: 9 })
            const third = await Post.create({ userId: grace.id, title: 'Third', votes: 1 })
            await Comment.create({ postId: first.id, userId: grace.id, body: 'Nice', approved: true })
            await Comment.create({ postId: first.id, userId: ada.id, body: 'Thanks' })
            const news = await Tag.create({ name: 'news' })
            const math = await Tag.create({ name: 'math' })
            await db.table('rel_posts_rel_tags').insert([
                { post_id: first.id, tag_id: news.id, note: 'lead' },
                { post_id: first.id, tag_id: math.id, note: null },
                { post_id: third.id, tag_id: news.id, note: 'short' },
            ])
            return { ada, grace, first, second, third, news, math }
        }

        before(async () => {
            harness = await openHarness(options, 'relationships')
            await unit(async () => {
                for (const table of tables) await schema.dropIfExists(table)
                await schema.create('rel_users', (table) => {
                    table.id()
                    table.string('name')
                })
                await schema.create('rel_profiles', (table) => {
                    table.id()
                    table.foreignId('user_id')
                    table.string('bio')
                })
                await schema.create('rel_posts', (table) => {
                    table.id()
                    table.foreignId('user_id')
                    table.foreignId('editor_id').nullable()
                    table.string('title')
                    table.integer('votes').default(0)
                })
                await schema.create('rel_comments', (table) => {
                    table.id()
                    table.foreignId('post_id')
                    table.foreignId('user_id')
                    table.string('body')
                    table.boolean('approved').default(false)
                })
                await schema.create('rel_tags', (table) => {
                    table.id()
                    table.string('name')
                })
                await schema.create('rel_posts_rel_tags', (table) => {
                    table.foreignId('post_id')
                    table.foreignId('tag_id')
                    table.string('note').nullable()
                    table.timestamp('created_at').nullable()
                    table.timestamp('updated_at').nullable()
                })
            })
        })

        beforeEach(async () => {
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

        test('belongsTo, hasOne and hasMany load with one query each, and match each row its own', async () => {
            await unit(async () => {
                const { ada, grace } = await seed()
                const [posts, queries] = await counted(() => Post.query().with('user', 'editor', 'comments').orderBy('id').get())
                assert.equal(queries, 4, 'the posts, then one query per relationship')
                assert.deepEqual(
                    posts.map((post) => [post.title, post.user.name, post.editor?.name ?? null, post.comments.map((each) => each.body)]),
                    [
                        ['First', 'Ada', 'Grace', ['Nice', 'Thanks']],
                        ['Second', 'Ada', null, []],
                        ['Third', 'Grace', null, []],
                    ],
                )
                assert.ok(posts[0]!.user instanceof User)
                assert.equal(posts[0]!.user.shout(), 'ADA', 'related rows keep their methods')
                assert.notEqual(posts[1]!.comments, posts[2]!.comments, 'each row has its own array')
                const [users] = await counted(() => User.query().with('profile', 'posts').orderBy('id').get())
                assert.deepEqual(
                    users.map((user) => [user.name, user.profile?.bio ?? null, user.posts.length]),
                    [
                        ['Ada', 'Countess', 2],
                        ['Grace', null, 1],
                        ['Linus', null, 0],
                    ],
                )
                assert.equal((await User.query().with('posts').findOrFail(grace.id)).posts[0]!.title, 'Third')
                assert.equal((await Post.query().with('user').where('userId', ada.id).count()) > 0, true)
            })
        })

        test('no query is made for a relationship no row has a key for', async () => {
            await unit(async () => {
                await seed()
                const [posts, queries] = await counted(() => Post.query().with('editor').where('editorId', null).get())
                assert.equal(queries, 1)
                assert.ok(posts.every((post) => post.editor === null))
                const [none, empty] = await counted(() => Post.query().with('user', 'comments').where('title', 'Missing').get())
                assert.deepEqual(none, [])
                assert.equal(empty, 1)
            })
        })

        test('paths load nested relationships, one query per relationship on the path', async () => {
            await unit(async () => {
                await seed()
                const [posts, queries] = await counted(() => Post.query().with('comments.user', 'user').orderBy('id').get())
                assert.equal(queries, 4, 'posts, comments, their users, the posts’ users')
                assert.deepEqual(
                    posts[0]!.comments.map((comment) => `${comment.body} by ${comment.user.name}`),
                    ['Nice by Grace', 'Thanks by Ada'],
                )
                const [deep, deepQueries] = await counted(() => Post.query().with('comments.user.posts').orderBy('id').first())
                assert.equal(deepQueries, 4)
                assert.deepEqual(
                    deep!.comments.map((comment) => comment.user.posts.map((post) => post.title)),
                    [['Third'], ['First', 'Second']],
                )
                assert.throws(() => Post.query().with('comments.user.posts.user' as never), {
                    message:
                        "with() was given \"comments.user.posts.user\", 4 relationships deep. Paths go at most 3 deep; load deeper ones in a callback: with('comments', (query) => query.with('user.posts.user')).",
                })
                const [callback, callbackQueries] = await counted(() =>
                    Post.query()
                        .with('comments', (comments) => comments.with('user.posts.user'))
                        .orderBy('id')
                        .first(),
                )
                assert.equal(callbackQueries, 5)
                assert.equal(callback!.comments[0]!.user.posts[0]!.user.name, 'Grace')
            })
        })

        test('a constraint narrows a relationship’s query; a declared scope always applies', async () => {
            await unit(async () => {
                const { first } = await seed()
                const post = await Post.query()
                    .with('comments', (comments) => comments.where('approved', false).orderBy('id'))
                    .findOrFail(first.id)
                assert.deepEqual(
                    post.comments.map((comment) => comment.body),
                    ['Thanks'],
                )
                const scoped = await Post.query().with('approvedComments').findOrFail(first.id)
                assert.deepEqual(
                    scoped.approvedComments.map((comment) => comment.body),
                    ['Nice'],
                )
                const narrowed = await Post.query()
                    .with('approvedComments', (comments) => comments.where('body', 'Thanks'))
                    .findOrFail(first.id)
                assert.deepEqual(narrowed.approvedComments, [], 'the constraint narrows the scope, it does not replace it')
                const later = await Post.query()
                    .with('comments')
                    .with('comments', (comments) => comments.where('body', 'Nice'))
                    .findOrFail(first.id)
                assert.equal(later.comments.length, 1, 'the later with() of a relationship wins')
                const picked = await Post.query()
                    .with('comments', (comments) => comments.select('postId', 'body'))
                    .findOrFail(first.id)
                assert.deepEqual(
                    picked.comments.map((comment) => ({ ...comment })),
                    [
                        { postId: first.id, body: 'Nice' },
                        { postId: first.id, body: 'Thanks' },
                    ],
                )
                await assert.rejects(
                    Post.query()
                        .with('comments', (comments) => comments.select('body'))
                        .findOrFail(first.id),
                    {
                        message:
                            'The rows loaded for comments have no postId, which matches them to their parents. A constraint that selects columns must select postId too.',
                    },
                )
                await assert.rejects(
                    Post.query()
                        .with('comments', () => 'not a query' as never)
                        .get(),
                    { message: 'The function given to with() for comments must return the query it was given, with its clauses added.' },
                )
            })
        })

        test('belongsToMany joins through the pivot table and reads the pivot columns asked for', async () => {
            await unit(async () => {
                const { first, third, news } = await seed()
                const [posts, queries] = await counted(() => Post.query().with('tags').orderBy('id').get())
                assert.equal(queries, 2)
                assert.deepEqual(
                    posts.map((post) => post.tags.map((tag) => tag.name).sort()),
                    [['math', 'news'], [], ['news']],
                )
                const lead = posts[0]!.tags.find((tag) => tag.name === 'news')!
                assert.ok(lead instanceof Tag)
                assert.equal(lead.pivot.note, 'lead')
                assert.equal(lead.pivot.created_at, null)
                assert.equal(Number((lead.pivot as Record<string, unknown>).post_id), first.id)
                assert.deepEqual(Object.keys(lead).sort(), ['id', 'name', 'pivot'], 'no pivot column is left on the row')
                assert.notEqual(
                    posts[0]!.tags.find((tag) => tag.name === 'news'),
                    posts[2]!.tags[0],
                    'a row per parent',
                )
                const tag = await Tag.query().with('posts').findOrFail(news.id)
                assert.deepEqual(tag.posts.map((post) => post.id).sort(), [first.id, third.id].sort())
                assert.ok(!('pivot' in tag.posts[0]!), 'a relationship that asks for no pivot column has no pivot')
                const constrained = await Post.query()
                    .with('tags', (tags) => tags.where('name', 'math'))
                    .findOrFail(first.id)
                assert.deepEqual(
                    constrained.tags.map((each) => each.name),
                    ['math'],
                    'the constraint names the related model’s columns, written with its table',
                )
            })
        })

        test('hasOne with ofMany keeps one related row per parent', async () => {
            await unit(async () => {
                await seed()
                const [users, queries] = await counted(() => User.query().with('latestPost', 'firstPost', 'topPost').orderBy('id').get())
                assert.equal(queries, 4)
                assert.deepEqual(
                    users.map((user) => [user.latestPost?.title ?? null, user.firstPost?.title ?? null, user.topPost?.title ?? null]),
                    [
                        ['Second', 'First', 'Second'],
                        ['Third', 'Third', 'Third'],
                        [null, null, null],
                    ],
                )
                const constrained = await User.query()
                    .with('latestPost', (posts) => posts.where('votes', '<', 9))
                    .orderBy('id')
                    .first()
                assert.equal(constrained!.latestPost?.title, 'First', 'the constraint applies before the latest is chosen')
            })
        })

        test('load() and loadMany() load onto rows already read, and refresh() loads them again', async () => {
            await unit(async () => {
                const { first } = await seed()
                const post = await Post.findOrFail(first.id)
                const [loaded, queries] = await counted(() => post.load('user', 'comments.user'))
                assert.equal(queries, 3)
                assert.equal(loaded, post, 'the same row, returned')
                assert.equal(loaded.comments[1]!.user.name, 'Ada')
                const approved = await post.load('comments', (comments) => comments.where('approved', true))
                assert.equal(approved.comments.length, 1)
                const posts = await Post.query().orderBy('id').get()
                const [many, manyQueries] = await counted(() => Post.loadMany(posts, 'user', 'tags'))
                assert.equal(manyQueries, 2)
                assert.equal(many, posts)
                assert.deepEqual(
                    many.map((each) => each.user.name),
                    ['Ada', 'Ada', 'Grace'],
                )
                await assert.rejects(Post.loadMany([{ id: 1 }] as never, 'user'), InvalidModelValueError)
                const withUser = await Post.query().with('user', 'comments').findOrFail(first.id)
                await Comment.create({ postId: first.id, userId: first.userId, body: 'More' })
                await User.query().where('id', first.userId).update({ name: 'Ada L.' })
                const updated = await withUser.update({ title: 'Updated' })
                assert.equal(updated.comments.length, 2, 'a write keeps what was loaded, as it was')
                const [refreshed, refreshQueries] = await counted(() => withUser.refresh())
                assert.equal(refreshQueries, 3, 'the row, then each relationship it had loaded')
                assert.equal(refreshed.user.name, 'Ada L.')
                assert.equal(refreshed.comments.length, 3)
            })
        })

        test('every read that returns rows loads their relationships; cursor() refuses', async () => {
            await unit(async () => {
                const { first } = await seed()
                assert.equal((await Post.query().with('user').find(first.id))!.user.name, 'Ada')
                assert.equal((await Post.query().with('user').where('id', first.id).sole()).user.name, 'Ada')
                assert.equal((await Post.query().with('user').findMany([first.id]))[0]!.user.name, 'Ada')
                const pages: string[][] = []
                const [, chunkQueries] = await counted(() =>
                    Post.query()
                        .with('user')
                        .chunkById(2, (rows) => void pages.push(rows.map((row) => row.user.name))),
                )
                assert.deepEqual(pages, [['Ada', 'Ada'], ['Grace']])
                assert.equal(chunkQueries, 4, 'each page, and its users')
                const names: string[] = []
                for await (const post of Post.query().with('user').lazyById(2)) names.push(post.user.name)
                assert.deepEqual(names, ['Ada', 'Ada', 'Grace'])
                assert.throws(() => Post.query().with('user').cursor(), {
                    message:
                        "cursor() reads one Post at a time, so it cannot load relationships with them. Use lazyById(), which reads a page at a time and loads each page's relationships with one query each.",
                })
            })
        })

        test('reading a relationship that was not loaded throws in testing; JSON includes what was loaded', async () => {
            await unit(async () => {
                const { first } = await seed()
                const post = await Post.findOrFail(first.id)
                assert.throws(() => (post as unknown as { comments: unknown }).comments, RelationNotLoadedError)
                assert.throws(() => (post as unknown as { user: unknown }).user, {
                    message: "Post.user was read but not loaded. Add .with('user') to the query, or call post.load('user').",
                })
                assert.equal('user' in post, false, 'asking whether it is loaded does not throw')
                assert.equal({ ...post }.title, 'First', 'nor does copying the columns')
                const created = await Post.create({ userId: first.userId, title: 'New' })
                assert.throws(() => (created as unknown as { user: unknown }).user, RelationNotLoadedError)
                const loaded = await Post.query().with('user', 'tags').findOrFail(first.id)
                const json = JSON.parse(JSON.stringify(loaded)) as { user: { name: string }; tags: { pivot: { note: string } }[] }
                assert.equal(json.user.name, 'Ada')
                assert.ok(json.tags.some((tag) => tag.pivot.note === 'lead'))
                assert.ok(!('comments' in json))
            })
        })

        test('unknown relationships are refused when the query is built', async () => {
            await unit(async () => {
                assert.throws(() => Post.query().with('coments' as never), {
                    message: 'Post has no relationship "coments". Its relationships are: user, editor, comments, approvedComments, tags.',
                })
                assert.throws(() => Post.query().with('comments.author' as never), UnknownRelationError)
                assert.throws(() => Profile.query().with('user' as never), {
                    message:
                        'Profile has no relationship "user": it declares none. Declare them in relations(): override relations() { return { user: belongsTo(() => User) } }',
                })
                assert.throws(() => Post.query().with('comments.user' as never, ((query: unknown) => query) as never), {
                    message:
                        "with() constrains one relationship of Post, not the path \"comments.user\". Constrain the last one inside a callback: with('comments', (query) => query.with('user', …)).",
                })
                assert.throws(() => Post.query().with(5 as never), InvalidModelValueError)
            })
        })
    })
}
