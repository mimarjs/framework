// The relationships conformance suite: each kind of relationship loaded with `with()`, `load()` and `loadMany()`, nested
// and constrained, with pivot columns and `ofMany`; one query per relationship, counted on `mimar:db.query`; the error
// for a relationship read but not loaded; `refresh()` loading again what a row had loaded. Then the queries through
// relationships: `has()` and `whereHas()`, `whereBelongsTo()`, the computed `withCount()` columns, `related()` and its
// writes; and the through relationships, which follow a path of others. Each test runs against the database under
// test, over tables the suite creates.
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import { databaseQueryChannel, db, type QueryEvent } from '../../db/index.ts'
import {
    belongsTo,
    belongsToMany,
    checkModels,
    column,
    describeModel,
    hasMany,
    hasManyThrough,
    hasOne,
    hasOneThrough,
    InvalidModelValueError,
    Model,
    ModelDefinitionError,
    RelationNotLoadedError,
    UnknownModelColumnError,
    UnknownRelationError,
} from '../../model/index.ts'
import { schema } from '../../schema/index.ts'
import { type ConformanceDatabase, type Harness, openHarness } from './harness.ts'

const tables = ['rel_posts_rel_tags', 'rel_comments', 'rel_profiles', 'rel_posts', 'rel_tags', 'rel_users'] as const

/** A query or row with its methods untyped, to reach the run-time checks of calls the type checker refuses. */
const untyped = (value: object) =>
    value as unknown as { [method in 'whereBelongsTo' | 'create' | 'attach']: (...args: unknown[]) => Promise<unknown> }

/** Runs the relationships conformance suite: `testRelationships('postgres', { connection: { url } })`. */
export function testRelationships(name: string, options: ConformanceDatabase): void {
    describe(`relationships: ${name}`, () => {
        class User extends Model('rel_users', {
            id: column.id(),
            mentorId: column.foreignId().nullable(),
            name: column.string(),
        }) {
            override relations() {
                return {
                    mentor: belongsTo(() => User),
                    mentees: hasMany(() => User, { foreignKey: 'mentorId' }),
                    posts: hasMany(() => Post),
                    profile: hasOne(() => Profile),
                    latestPost: hasOne(() => Post, { ofMany: 'latest' }),
                    firstPost: hasOne(() => Post, { ofMany: 'oldest' }),
                    topPost: hasOne(() => Post, { ofMany: { max: 'votes' } }),
                    popularPosts: hasMany(() => Post, { scope: (query) => query.where('votes', '>', 6) }),
                    postComments: hasManyThrough(() => Comment, 'posts.comments'),
                    approvedPostComments: hasManyThrough(() => Comment, 'posts.approvedComments'),
                    popularPostComments: hasManyThrough(() => Comment, 'popularPosts.comments'),
                    postTags: hasManyThrough(() => Tag, 'posts.tags'),
                    menteePosts: hasManyThrough(() => Post, 'mentees.posts'),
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
                return { post: belongsTo(() => Post), user: belongsTo(() => User), author: hasOneThrough(() => User, 'post.user') }
            }
        }

        class Tag extends Model('rel_tags', { id: column.id(), name: column.string() }) {
            override relations() {
                return { posts: belongsToMany(() => Post), commenters: hasManyThrough(() => User, 'posts.comments.user') }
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
                    table.foreignId('mentor_id').nullable()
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
                assert.throws(() => Post.query().with('comments.writer' as never), UnknownRelationError)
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

        test('has(), whereHas() and doesntHave() filter by related rows, in the one query', async () => {
            await unit(async () => {
                const { ada, grace } = await seed()
                const titles = async (query: { get(): Promise<{ title: string }[]> }) => (await query.get()).map((post) => post.title)
                const [withComments, queries] = await counted(() => titles(Post.query().has('comments').orderBy('id')))
                assert.deepEqual(withComments, ['First'])
                assert.equal(queries, 1, 'an exists subquery, not a query of its own')
                assert.deepEqual(await titles(Post.query().doesntHave('comments').orderBy('id')), ['Second', 'Third'])
                assert.deepEqual(await titles(Post.query().has('comments', '>=', 2)), ['First'])
                assert.deepEqual(await titles(Post.query().has('comments', '>', 2)), [])
                assert.deepEqual(
                    await titles(Post.query().has('comments', '<', 2).orderBy('id')),
                    ['Second', 'Third'],
                    'a count of zero is counted',
                )
                assert.deepEqual(await titles(Post.query().has('comments', '=', 0).orderBy('id')), ['Second', 'Third'])
                assert.deepEqual(
                    await titles(Post.query().whereHas('comments', (comments) => comments.where('approved', true).where('body', 'Nice'))),
                    ['First'],
                )
                assert.deepEqual(await titles(Post.query().whereHas('comments', (comments) => comments.where('body', 'Nope'))), [])
                assert.deepEqual(
                    await titles(
                        Post.query()
                            .whereDoesntHave('comments', (comments) => comments.where('approved', true))
                            .orderBy('id'),
                    ),
                    ['Second', 'Third'],
                )
                assert.deepEqual(await titles(Post.query().whereHas('comments', undefined, '>=', 2)), ['First'])
                // belongsTo, a nullable one, belongsToMany and hasOne.
                assert.deepEqual(await titles(Post.query().whereHas('user', (users) => users.where('name', 'Grace'))), ['Third'])
                assert.deepEqual(await titles(Post.query().has('editor')), ['First'])
                assert.deepEqual(await titles(Post.query().doesntHave('editor').orderBy('id')), ['Second', 'Third'])
                assert.deepEqual(await titles(Post.query().has('tags').orderBy('id')), ['First', 'Third'])
                assert.deepEqual(await titles(Post.query().whereHas('tags', (tags) => tags.where('name', 'math'))), ['First'])
                assert.deepEqual(await titles(Post.query().has('tags', '>=', 2)), ['First'])
                const names = async (query: { get(): Promise<{ name: string }[]> }) => (await query.get()).map((user) => user.name)
                assert.deepEqual(await names(User.query().has('profile')), ['Ada'])
                assert.deepEqual(await names(User.query().has('posts', '>=', 2)), ['Ada'])
                assert.deepEqual(await names(User.query().doesntHave('posts')), ['Linus'])
                // A path is nested conditions; the constraint and the count apply to the last relationship.
                assert.deepEqual(await names(User.query().has('posts.comments')), ['Ada'])
                assert.deepEqual(
                    await names(
                        User.query()
                            .whereHas('posts.tags', (tags) => tags.where('name', 'news'))
                            .orderBy('id'),
                    ),
                    ['Ada', 'Grace'],
                )
                assert.deepEqual(await names(User.query().whereHas('posts.comments', (comments) => comments.where('approved', true))), [
                    'Ada',
                ])
                assert.deepEqual(await names(User.query().has('posts.tags', '>=', 2)), ['Ada'])
                // or, and a declared scope.
                assert.deepEqual(await titles(Post.query().where('title', 'Second').orHas('tags').orderBy('id')), [
                    'First',
                    'Second',
                    'Third',
                ])
                assert.deepEqual(await titles(Post.query().has('comments').orDoesntHave('tags').orderBy('id')), ['First', 'Second'])
                assert.deepEqual(await titles(Post.query().has('approvedComments')), ['First'])
                assert.deepEqual(
                    await titles(Post.query().whereHas('approvedComments', (comments) => comments.where('body', 'Thanks'))),
                    [],
                    'the scope applies inside the subquery too',
                )
                // A model related to itself: the subquery reads its table under another name.
                await grace.update({ mentorId: ada.id })
                assert.deepEqual(await names(User.query().has('mentees')), ['Ada'])
                assert.deepEqual(await names(User.query().has('mentor')), ['Grace'])
                assert.deepEqual(await names(User.query().whereHas('mentees', (users) => users.where('name', 'Grace'))), ['Ada'])
                assert.deepEqual(await names(User.query().has('mentees.mentees')), [])
                await User.query().where('name', 'Linus').update({ mentorId: grace.id })
                assert.deepEqual(await names(User.query().has('mentees.mentees')), ['Ada'])
                assert.deepEqual(await names(User.query().doesntHave('mentor').orderBy('id')), ['Ada'])
                // Mistakes.
                assert.throws(() => Post.query().has('coments' as never), UnknownRelationError)
                assert.throws(() => Post.query().has('comments', '>=', -1), {
                    message: 'has() counts related rows with a whole number of 0 or more, not -1.',
                })
                assert.throws(
                    () =>
                        Post.query()
                            .whereHas('comments', (() => 'no') as never)
                            .toSql(),
                    {
                        message:
                            'The function given to whereHas() for comments must return the query it was given, with its clauses added.',
                    },
                )
            })
        })

        test('whereBelongsTo() finds the belongsTo relationship from the rows given', async () => {
            await unit(async () => {
                const { ada, grace, first, news } = await seed()
                assert.equal(await Comment.query().whereBelongsTo(first).count(), 2)
                assert.deepEqual(await Comment.query().whereBelongsTo(grace).pluck('body'), ['Nice'])
                assert.deepEqual(await Post.query().whereBelongsTo(grace, 'editor').pluck('title'), ['First'])
                assert.equal(await Post.query().whereBelongsTo([ada, grace], 'user').count(), 3)
                assert.equal(await Post.query().where('title', 'Nope').orWhereBelongsTo(grace, 'user').count(), 1)
                assert.equal(
                    await Post.query()
                        .whereBelongsTo([] as (typeof ada)[], 'user')
                        .count(),
                    0,
                )
                assert.throws(() => untyped(Post.query()).whereBelongsTo(ada), {
                    message: "Post has 2 belongsTo relationships to User: user, editor. Name the one to use: whereBelongsTo(row, 'user').",
                })
                assert.throws(() => untyped(Post.query()).whereBelongsTo(news), {
                    message:
                        'Post has no belongsTo relationship to Tag, so whereBelongsTo() cannot match the row. Pass a row of a model Post belongs to, or name the relationship.',
                })
                assert.throws(() => Post.query().whereBelongsTo(ada, 'comments' as never), {
                    message: 'whereBelongsTo() takes a belongsTo relationship, and Post.comments is a hasMany.',
                })
                assert.throws(() => untyped(Post.query()).whereBelongsTo(news, 'user'), {
                    message: 'whereBelongsTo() was given a row that is not a User, the model Post.user points at.',
                })
                assert.throws(() => untyped(Post.query()).whereBelongsTo([]), {
                    message:
                        "whereBelongsTo() was given no rows, so it cannot tell which relationship to use. Name it: whereBelongsTo(users, 'user').",
                })
            })
        })

        test('withCount(), withExists() and withSum() add computed columns in the one query', async () => {
            await unit(async () => {
                const { ada, grace, first } = await seed()
                const [posts, queries] = await counted(() =>
                    Post.query().withCount('comments', 'tags').withExists('editor').orderBy('id').get(),
                )
                assert.equal(queries, 1)
                assert.deepEqual(
                    posts.map((post) => [post.title, post.commentsCount, post.tagsCount, post.editorExists]),
                    [
                        ['First', 2, 2, true],
                        ['Second', 0, 0, false],
                        ['Third', 0, 1, false],
                    ],
                )
                assert.ok(posts[0] instanceof Post, 'the rows are still instances')
                assert.deepEqual(
                    (
                        await Post.query()
                            .withCount('comments', (comments) => comments.where('approved', true))
                            .orderBy('id')
                            .get()
                    ).map((post) => post.commentsCount),
                    [1, 0, 0],
                )
                assert.deepEqual(
                    (await Post.query().withCount('approvedComments').orderBy('id').get()).map((post) => post.approvedCommentsCount),
                    [1, 0, 0],
                )
                const users = await User.query().withSum('posts', 'votes').withExists('profile').orderBy('id').get()
                assert.deepEqual(
                    users.map((user) => [user.name, user.postsSumVotes, user.profileExists]),
                    [
                        ['Ada', 14, true],
                        ['Grace', 1, false],
                        ['Linus', 0, false],
                    ],
                    'a sum over no rows is 0',
                )
                assert.deepEqual(
                    (
                        await User.query()
                            .withSum('posts', 'votes', (posts) => posts.where('votes', '>', 5))
                            .orderBy('id')
                            .get()
                    ).map((user) => user.postsSumVotes),
                    [9, 0, 0],
                )
                const picked = await Post.query().select('id', 'title').withCount('comments').orderBy('id').get()
                assert.deepEqual(
                    picked.map((post) => ({ ...post })),
                    [
                        { id: first.id, title: 'First', commentsCount: 2 },
                        { id: picked[1]!.id, title: 'Second', commentsCount: 0 },
                        { id: picked[2]!.id, title: 'Third', commentsCount: 0 },
                    ],
                    'beside chosen columns, a plain object',
                )
                const [loaded, loadedQueries] = await counted(() => Post.query().with('user').withCount('comments').findOrFail(first.id))
                assert.equal(loadedQueries, 2)
                assert.deepEqual([loaded.user.name, loaded.commentsCount], ['Ada', 2])
                await grace.update({ mentorId: ada.id })
                assert.deepEqual(
                    (await User.query().withCount('mentees').orderBy('id').get()).map((user) => user.menteesCount),
                    [1, 0, 0],
                )
                assert.throws(() => Post.query().withCount('user' as never), {
                    message:
                        "withCount() aggregates a relationship of many rows, and Post.user is a belongsTo, of one. Use withExists('user').",
                })
                assert.throws(() => User.query().withSum('posts', 'vote' as never), UnknownModelColumnError)
                assert.throws(() => Post.query().withCount('comments.user' as never), InvalidModelValueError)
            })
        })

        test('related() is a query of the related rows, limited to the row', async () => {
            await unit(async () => {
                const { ada, first, second, news } = await seed()
                assert.deepEqual(await first.related('comments').orderBy('id').pluck('body'), ['Nice', 'Thanks'])
                assert.deepEqual(await first.related('comments').where('approved', true).pluck('body'), ['Nice'])
                assert.deepEqual(await first.related('approvedComments').pluck('body'), ['Nice'], 'with its declared scope')
                assert.equal((await first.related('user').first())?.name, 'Ada')
                assert.equal(await second.related('editor').first(), null, 'a null foreign key finds nothing')
                assert.equal(await ada.related('posts').count(), 2)
                assert.deepEqual(await ada.related('latestPost').pluck('title'), ['Second'], 'ofMany picks the one row')
                assert.deepEqual(await ada.related('firstPost').pluck('title'), ['First'])
                assert.deepEqual(await ada.related('topPost').pluck('title'), ['Second'])
                const tags = await first.related('tags').orderBy('name').get()
                assert.deepEqual(
                    tags.map((tag) => tag.name),
                    ['math', 'news'],
                )
                assert.ok(tags[1] instanceof Tag)
                assert.equal(tags[1]!.pivot.note, 'lead')
                assert.deepEqual(Object.keys(tags[1]!).sort(), ['id', 'name', 'pivot'])
                assert.equal(await first.related('tags').where('name', 'news').count(), 1)
                assert.deepEqual(await news.related('posts').orderBy('id').pluck('title'), ['First', 'Third'])
                const [withUsers, queries] = await counted(() => first.related('comments').with('user').orderBy('id').get())
                assert.equal(queries, 2)
                assert.deepEqual(
                    withUsers.map((comment) => comment.user.name),
                    ['Grace', 'Ada'],
                )
                assert.throws(() => first.related('coments' as never), UnknownRelationError)
            })
        })

        test('create() through a hasMany or hasOne sets the foreign key from the row', async () => {
            await unit(async () => {
                const { ada, grace, first, second } = await seed()
                const comment = await first.related('comments').create({ userId: ada.id, body: 'More' })
                assert.ok(comment instanceof Comment)
                assert.equal(comment.postId, first.id)
                assert.equal(await first.related('comments').count(), 3)
                // Profile declares no belongsTo back, so the type asks for the key; it must be the user's.
                const profile = await grace.related('profile').create({ userId: grace.id, bio: 'Admiral' })
                assert.equal(profile.userId, grace.id)
                const mentee = await ada.related('mentees').create({ name: 'Mary' })
                assert.equal(mentee.mentorId, ada.id, 'a key the declaration names')
                await first.related('comments').create({ postId: first.id, userId: ada.id, body: 'Same key' })
                await assert.rejects(first.related('comments').create({ postId: second.id, userId: ada.id, body: 'Elsewhere' }), {
                    message: `post.related('comments').create() sets postId to the Post's key, ${first.id}, and was given ${second.id}.`,
                })
                await assert.rejects(untyped(first.related('tags')).create({ name: 'x' }), {
                    message:
                        "post.related('tags').create() is for hasMany and hasOne relationships, and Post.tags is a belongsToMany. To link rows, use post.related('tags').attach(…).",
                })
                await assert.rejects(untyped(first.related('user')).create({}), {
                    message: "post.related('user').create() is for hasMany and hasOne relationships, and Post.user is a belongsTo.",
                })
            })
        })

        test('attach(), detach(), sync() and toggle() write the pivot table', async () => {
            await unit(async () => {
                const { first, second, news, math } = await seed()
                const science = await Tag.create({ name: 'science' })
                const tagNames = async (post: typeof first) => (await post.related('tags').orderBy('name').get()).map((tag) => tag.name)
                await second.related('tags').attach([news.id, math])
                assert.deepEqual(await tagNames(second), ['math', 'news'])
                const [linked] = await second.related('tags').where('name', 'news').get()
                assert.notEqual(linked!.pivot.created_at, null, 'the pivot keeps timestamps, so attach fills them')
                await second.related('tags').attach(science, { note: 'new' })
                assert.equal((await second.related('tags').where('name', 'science').first())?.pivot.note, 'new')
                assert.equal(await second.related('tags').detach([math.id]), 1)
                assert.deepEqual(await tagNames(second), ['news', 'science'])
                assert.equal(await second.related('tags').detach(), 2)
                assert.deepEqual(await tagNames(second), [])
                assert.deepEqual(await tagNames(first), ['math', 'news'], 'only the row’s own links change')

                const keys = (changes: object) =>
                    Object.fromEntries(
                        Object.entries(changes as Record<string, unknown[]>).map(([name, list]) => [name, list.map(Number).sort()]),
                    )
                const synced = await first.related('tags').sync(
                    new Map([
                        [news.id, { note: 'lead' }],
                        [science.id, { note: 'sci' }],
                    ]),
                )
                assert.deepEqual(keys(synced), { attached: [science.id], detached: [math.id], updated: [] })
                assert.deepEqual(await tagNames(first), ['news', 'science'])
                const changed = await first.related('tags').sync(new Map([[news.id, { note: 'top' }]]))
                assert.deepEqual(keys(changed), { attached: [], detached: [science.id], updated: [news.id] })
                assert.equal((await first.related('tags').first())?.pivot.note, 'top')
                assert.deepEqual(keys(await first.related('tags').sync([news.id, news.id])), { attached: [], detached: [], updated: [] })
                assert.deepEqual(keys(await first.related('tags').sync([])), { attached: [], detached: [news.id], updated: [] })
                assert.deepEqual(await tagNames(first), [])

                assert.deepEqual(keys(await first.related('tags').toggle([news, math.id])), {
                    attached: [math.id, news.id].sort(),
                    detached: [],
                })
                assert.deepEqual(keys(await first.related('tags').toggle([math.id, science.id])), {
                    attached: [science.id],
                    detached: [math.id],
                })
                assert.deepEqual(await tagNames(first), ['news', 'science'])

                await assert.rejects(untyped(first.related('comments')).attach([1]), {
                    message:
                        "post.related('comments').attach() is for belongsToMany relationships, and Post.comments is a hasMany. To add a row, use post.related('comments').create({ … }).",
                })
                await assert.rejects(first.related('tags').attach([first] as never), {
                    message: "post.related('tags').attach() takes keys of Tag rows, or the rows themselves, not object.",
                })
                await assert.rejects(first.related('tags').attach([1], 'note' as never), InvalidModelValueError)
            })
        })

        test('a through relationship follows the relationships it names, with one query', async () => {
            await unit(async () => {
                const { ada, grace, news } = await seed()
                const [users, queries] = await counted(() => User.query().with('postComments', 'postTags').orderBy('id').get())
                assert.equal(queries, 3)
                assert.deepEqual(
                    users.map((user) => [
                        user.name,
                        user.postComments.map((each) => each.body).sort(),
                        user.postTags.map((each) => each.name).sort(),
                    ]),
                    [
                        ['Ada', ['Nice', 'Thanks'], ['math', 'news']],
                        ['Grace', [], ['news']],
                        ['Linus', [], []],
                    ],
                )
                const reached = users[0]!.postComments[0]!
                assert.ok(reached instanceof Comment)
                assert.deepEqual(
                    Object.keys(reached).sort(),
                    ['approved', 'body', 'id', 'postId', 'userId'],
                    'no column of the path is left on the row',
                )
                // belongsTo on the way, and one row.
                const comments = await Comment.query().with('author').orderBy('id').get()
                assert.deepEqual(
                    comments.map((comment) => comment.author?.name ?? null),
                    ['Ada', 'Ada'],
                )
                // Three deep, starting through a pivot table.
                const tag = await Tag.query().with('commenters').findOrFail(news.id)
                assert.deepEqual(tag.commenters.map((user) => user.name).sort(), ['Ada', 'Grace'])
                // The model a path passes through twice: each table on the way has its own alias.
                await grace.update({ mentorId: ada.id })
                const mentors = await User.query().with('menteePosts').orderBy('id').get()
                assert.deepEqual(
                    mentors.map((user) => user.menteePosts.map((post) => post.title)),
                    [['Third'], [], []],
                )
                // The scopes of the relationships on the way apply, as does a constraint.
                const scoped = await User.query().with('popularPostComments', 'approvedPostComments').findOrFail(ada.id)
                assert.deepEqual(scoped.popularPostComments, [], 'only Second has more than 6 votes, and it has no comments')
                assert.deepEqual(
                    scoped.approvedPostComments.map((comment) => comment.body),
                    ['Nice'],
                )
                const constrained = await User.query()
                    .with('postComments', (query) => query.where('approved', false))
                    .findOrFail(ada.id)
                assert.deepEqual(
                    constrained.postComments.map((comment) => comment.body),
                    ['Thanks'],
                )
                assert.deepEqual((await ada.load('postTags')).postTags.map((each) => each.name).sort(), ['math', 'news'])
            })
        })

        test('through relationships in has(), withCount() and related()', async () => {
            await unit(async () => {
                const { ada, grace } = await seed()
                const names = async (query: { get(): Promise<{ name: string }[]> }) => (await query.get()).map((user) => user.name)
                assert.deepEqual(await names(User.query().has('postComments')), ['Ada'])
                assert.deepEqual(
                    await names(
                        User.query()
                            .whereHas('postTags', (tags) => tags.where('name', 'news'))
                            .orderBy('id'),
                    ),
                    ['Ada', 'Grace'],
                )
                assert.deepEqual(await names(User.query().has('approvedPostComments')), ['Ada'])
                assert.deepEqual(await names(User.query().has('popularPostComments')), [])
                assert.deepEqual(
                    (await User.query().withCount('postComments', 'postTags').orderBy('id').get()).map((user) => [
                        user.postCommentsCount,
                        user.postTagsCount,
                    ]),
                    [
                        [2, 2],
                        [0, 1],
                        [0, 0],
                    ],
                )
                assert.deepEqual(
                    (await Tag.query().withCount('commenters').orderBy('name').get()).map((tag) => [tag.name, tag.commentersCount]),
                    [
                        ['math', 2],
                        ['news', 2],
                    ],
                )
                assert.equal(await Comment.query().has('author').count(), 2)
                assert.deepEqual(await ada.related('postComments').orderBy('id').pluck('body'), ['Nice', 'Thanks'])
                assert.equal(await ada.related('postComments').where('approved', true).count(), 1)
                const [comment] = await Comment.query().orderBy('id').get()
                assert.equal((await comment!.related('author').first())?.name, 'Ada')
                await grace.update({ mentorId: ada.id })
                assert.deepEqual(await names(User.query().has('menteePosts')), ['Ada'])
                assert.deepEqual(
                    (await User.query().withCount('menteePosts').orderBy('id').get()).map((user) => user.menteePostsCount),
                    [1, 0, 0],
                )
                await assert.rejects(untyped(ada.related('postComments')).create({ body: 'x' }), {
                    message:
                        "user.related('postComments').create() is for hasMany and hasOne relationships, and User.postComments is a hasManyThrough.",
                })
            })
        })

        test("fromRoute() through related() finds only the row's own related rows: another's is a 404", async () => {
            await unit(async () => {
                const { ada, grace, first, third, math } = await seed()
                const routed = <P extends Record<string, string>>(params: P) => ({ params })
                assert.equal((await ada.related('posts').fromRoute(routed({ post: String(first.id) }), 'post')).title, 'First')
                await assert.rejects(ada.related('posts').fromRoute(routed({ post: String(third.id) }), 'post'), {
                    code: 'E_MODEL_NOT_FOUND',
                    status: 404,
                })
                assert.equal((await grace.related('posts').fromRoute(routed({ post: String(third.id) }), 'post')).title, 'Third')
                // Through a pivot table, and through a path of relationships.
                assert.equal((await first.related('tags').fromRoute(routed({ tag: String(math.id) }), 'tag')).name, 'math')
                await assert.rejects(third.related('tags').fromRoute(routed({ tag: String(math.id) }), 'tag'), { status: 404 })
                const [comment] = await first.related('comments').get()
                const id = String(comment?.id)
                assert.equal((await ada.related('postComments').fromRoute(routed({ comment: id }), 'comment')).id, comment?.id)
                await assert.rejects(grace.related('postComments').fromRoute(routed({ comment: id }), 'comment'), { status: 404 })
            })
        })

        test('a through relationship’s path is checked', async () => {
            await unit(async () => {
                class Odd extends Model('rel_users', { id: column.id(), mentorId: column.foreignId().nullable(), name: column.string() }) {
                    override relations() {
                        return {
                            posts: hasMany(() => Post, { foreignKey: 'userId' }),
                            short: hasManyThrough(() => Post, 'posts'),
                            unknown: hasManyThrough(() => Comment, 'posts.remarks'),
                            elsewhere: hasManyThrough(() => Comment, 'posts.user'),
                            nested: hasManyThrough(() => User, 'posts.comments.author'),
                        }
                    }
                }
                assert.deepEqual(checkModels([{ model: Odd, source: 'test' }]), [
                    'Odd.short follows "posts". A through relationship follows two or three relationships the model declares: hasManyThrough(() => Post, \'environments.deployments\').',
                    'Odd.unknown follows "posts.remarks", and Post has no relationship "remarks".',
                    'Odd.elsewhere follows "posts.user", which reaches User, and it is declared to reach Comment.',
                    'Odd.nested follows "posts.comments.author", and Comment.author is itself a through relationship. Follow the relationships it follows.',
                ])
                assert.throws(() => Odd.query().has('short'), ModelDefinitionError)
                assert.deepEqual(
                    describeModel(User).relations.find((relation) => relation.name === 'postComments'),
                    { name: 'postComments', kind: 'hasManyThrough', related: 'Comment', keys: 'through posts.comments' },
                )
            })
        })
    })
}
