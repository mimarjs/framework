// What the compiler accepts and refuses for models: rows typed from the column declarations, circular models,
// relationships absent from the row until loaded and present once loaded, column names and values checked in queries
// and writes, read-only columns, writes on the row typed through `this`, hooks typed by their model.
import { Password, type PasswordHash } from '../../src/hash/index.ts'
import {
    belongsTo,
    belongsToMany,
    column,
    hasMany,
    hasOne,
    type Loaded,
    Model,
    type ModelHooks,
    type Query,
} from '../../src/model/index.ts'
import { assertTrue, assertType, type Equal } from '../../src/support/index.ts'

// Circular on purpose: User → Post → User.
class User extends Model('users', {
    id: column.id(),
    name: column.string(),
    email: column.string(),
    password: column.password(),
    role: column.enum(['member', 'admin']).default(),
    balance: column.bigint().asBigInt().default(),
    ...column.timestamps(),
}) {
    override relations() {
        return {
            posts: hasMany(() => Post),
            comments: hasMany(() => Comment),
            latestPost: hasOne(() => Post, { ofMany: 'latest' }),
            roles: belongsToMany(() => Role, { pivot: { columns: ['expires_at'], timestamps: true } }),
        }
    }

    isAdmin(): boolean {
        return this.role === 'admin'
    }
}

class Post extends Model('posts', {
    id: column.id(),
    userId: column.foreignId(),
    editorId: column.foreignId().nullable(),
    title: column.string(),
    body: column.text().nullable(),
    status: column.enum(['draft', 'published']).default(),
    votes: column.integer().default(),
    meta: column.json<{ canonical?: string }>().nullable(),
    publishedAt: column.timestamp().nullable(),
    ...column.timestamps(),
}) {
    static override hooks: ModelHooks<typeof Post> = {
        creating: (values) => ({ ...values, title: values.title.trim() }),
        updating: (post, values) => {
            assertType<boolean>(post.isPublished())
            return values
        },
        deleting: (post) => {
            if (post.isPublished()) throw new Error('Unpublish it first.')
        },
    }

    override relations() {
        return {
            user: belongsTo(() => User),
            editor: belongsTo(() => User),
            reviewer: belongsTo(() => User, { foreignKey: 'editorId' }),
            comments: hasMany(() => Comment),
            tags: belongsToMany(() => Tag),
        }
    }

    isPublished(): boolean {
        return this.publishedAt !== null
    }

    excerpt(length = 80): string {
        return (this.body ?? '').slice(0, length)
    }
}

class Comment extends Model('comments', {
    id: column.id(),
    postId: column.foreignId(),
    userId: column.foreignId(),
    body: column.text(),
    approved: column.boolean().default(),
}) {
    override relations() {
        return {
            post: belongsTo(() => Post),
            user: belongsTo(() => User),
        }
    }
}

class Tag extends Model('tags', {
    id: column.id(),
    name: column.string(),
}) {
    override relations() {
        return { posts: belongsToMany(() => Post) }
    }
}

class Role extends Model('roles', { id: column.id(), name: column.string() }) {}

export const published = (query: Query<typeof Post>) => query.whereNotNull('publishedAt')
export const byAuthor = (query: Query<typeof Post>, userId: number) => query.where('userId', userId)

export async function rows() {
    // The class name is the row type.
    const post = await Post.findOrFail(1)
    assertType<number>(post.id)
    assertType<string | null>(post.body)
    assertType<Temporal.Instant | null>(post.publishedAt)
    assertType<Temporal.Instant>(post.createdAt)
    assertType<{ canonical?: string } | null>(post.meta)
    assertType<boolean>(post.isPublished())
    assertType<string>(post.excerpt())
    const takesPost = (row: Post) => row.title
    takesPost(post)
    assertType<Post | null>(await Post.find(1))
    assertType<Post[]>(await Post.findMany([1, 2]))
    assertType<Post[]>(await Post.all())

    // Enum columns are unions of their values; bigint columns can be read as bigint.
    const user = await User.findOrFail(1)
    assertTrue<Equal<typeof user.role, 'member' | 'admin'>>()
    assertTrue<Equal<typeof user.balance, bigint>>()
    assertTrue<Equal<typeof user.password, PasswordHash>>()

    // Unloaded relationships do not exist on the type.
    // @ts-expect-error — `user` was never loaded
    post.user
    // A function that needs one says so.
    const byline = (row: Post & { user: User }) => `${row.title} by ${row.user.name}`
    // @ts-expect-error — a plain Post has no loaded user
    byline(post)

    // Columns are read-only: a row changes through update().
    // @ts-expect-error — no assign-then-save
    post.title = 'Changed'
}

export async function queries() {
    const popular = await Post.query().where('votes', '>', 100).whereNotNull('publishedAt').latest('publishedAt').limit(10).get()
    assertType<Post[]>(popular)
    assertType<Post | null>(await Post.query().where('status', 'published').first())
    assertType<Post>(await Post.query().scope(published).scope(byAuthor, 1).firstOrFail())
    // @ts-expect-error — the scope's argument is a number
    Post.query().scope(byAuthor, 'ada')
    // @ts-expect-error — unknown column
    Post.query().where('vots', 1)
    // @ts-expect-error — wrong value type
    Post.query().where('votes', 'many')
    // @ts-expect-error — unknown column
    Post.query().orderBy('created')
    // @ts-expect-error — the database name is not the property
    Post.query().whereNull('published_at')
    User.query().where('role', 'admin')
    // @ts-expect-error — not one of the enum's values
    User.query().where('role', 'owner')
    Post.query().where('publishedAt', '<', Temporal.Now.instant())
    // @ts-expect-error — a timestamp column compares with Temporal.Instant, not Date
    Post.query().where('publishedAt', '<', new Date())
    Post.query().where('editorId', null)
    Post.query().whereIn('status', ['draft', 'published'])
    // @ts-expect-error — not one of the enum's values
    Post.query().whereIn('status', ['archived'])
    Post.query().where((query) => query.where('votes', '>', 1).orWhereNull('body'))
    Post.query().when(true, (query) => query.where('votes', 1))

    // Terminals are typed by the column.
    assertType<string[]>(await Post.query().pluck('title'))
    assertType<Temporal.Instant | null>(await Post.query().value('publishedAt'))
    assertType<number | null>(await Post.query().max('votes'))
    assertType<number>(await Post.query().sum('votes'))
    // @ts-expect-error — a sum needs a numeric column
    await Post.query().sum('title')

    // Choosing columns narrows the result to them, as plain objects.
    const picked = await Post.query().select('id', 'title').get()
    assertTrue<Equal<(typeof picked)[number], { readonly id: number; readonly title: string }>>()
    // @ts-expect-error — not selected
    picked[0]?.body

    // Query-builder writes are typed, and skip hooks.
    await Post.query().where('status', 'draft').update({ votes: 0 })
    // @ts-expect-error — wrong value type
    await Post.query().where('status', 'draft').update({ votes: 'none' })
    await Post.query().where('id', 1).increment('votes', 2)
    // @ts-expect-error — not a numeric column
    await Post.query().where('id', 1).increment('title')
}

export async function writes(post: Post) {
    // `create` requires exactly the NOT NULL columns without a default.
    assertType<Post>(await Post.create({ userId: 1, title: 'Hello' }))
    await Post.create({ userId: 1, title: 'Hello', body: null, votes: 3, publishedAt: Temporal.Now.instant(), meta: { canonical: '/a' } })
    // @ts-expect-error — title is required
    await Post.create({ userId: 1 })
    // @ts-expect-error — unknown column: mass assignment of an undeclared key is impossible
    await Post.create({ userId: 1, title: 'Hello', isAdmin: true })
    // @ts-expect-error — not one of the enum's values
    await Post.create({ userId: 1, title: 'Hello', status: 'archived' })

    // A password column takes a Password (hashed on write) or a hash, never a plain string.
    await User.create({ name: 'Ada', email: 'ada@example.com', password: new Password('secret') })
    // @ts-expect-error — a plain string is not a password
    await User.create({ name: 'Ada', email: 'ada@example.com', password: 'secret' })

    // Writes are on the row and return it, typed with what it already has.
    const loaded = post as Post & { user: User }
    const updated = await loaded.update({ title: 'New title' })
    assertType<User>(updated.user)
    await post.update({ votes: 3, publishedAt: null })
    // @ts-expect-error — wrong type
    await post.update({ votes: 'ten' })
    // @ts-expect-error — unknown column
    await post.update({ isAdmin: true })
    // @ts-expect-error — the column is not nullable
    await post.update({ title: null })
    await post.increment('votes')
    await post.increment('votes', 5)
    await post.decrement('votes', 2)
    // @ts-expect-error — `title` is not a number
    await post.increment('title')
    assertType<User>((await loaded.refresh()).user)
    await post.delete()

    // The class has no row writes.
    await Post.destroy([1, 2, 3])
    // @ts-expect-error — writes on a row are its own methods
    await Post.update(post, { title: 'x' })

    // firstOrCreate and updateOrCreate need, between them, what create needs.
    const [found, created] = await Post.firstOrCreate({ title: 'Hello' }, { userId: 1 })
    assertType<Post>(found)
    assertType<boolean>(created)
    // @ts-expect-error — userId is still required
    await Post.firstOrCreate({ title: 'Hello' })
    // @ts-expect-error — unknown column in the attributes
    await Post.firstOrCreate({ slug: 'hello' }, { userId: 1, title: 'Hello' })
    assertType<Post>(await Post.updateOrCreate({ userId: 1, title: 'Hello' }))
    await Tag.firstOrCreate({ name: 'news' })

    // Bulk writes on the class.
    await Post.insertMany([
        { userId: 1, title: 'One' },
        { userId: 1, title: 'Two' },
    ])
    await Post.upsert([{ userId: 1, title: 'One' }], 'title', ['votes'])
    // @ts-expect-error — unknown column
    await Post.upsert([{ userId: 1, title: 'One' }], 'slug')
}

export function hooks() {
    class Note extends Model('notes', { id: column.id(), body: column.text() }) {
        static override hooks: ModelHooks<typeof Note> = {
            // @ts-expect-error — a hook returns the model's values, with their types
            creating: (values) => ({ ...values, body: 5 }),
        }
    }
    void Note
}

export async function loading(post: Post, posts: Post[]) {
    // `with` adds the relationships to the result type; the rest stay absent.
    const loaded = await Post.query().with('user', 'comments').firstOrFail()
    assertType<User>(loaded.user)
    assertType<Comment[]>(loaded.comments)
    assertType<boolean>(loaded.user.isAdmin())
    assertType<boolean>(loaded.isPublished())
    // @ts-expect-error — tags was not loaded
    loaded.tags
    // A nullable foreign key gives a nullable relationship; a named foreign key is honoured.
    const withEditor = await Post.query().with('editor', 'reviewer').firstOrFail()
    assertTrue<Equal<typeof withEditor.editor, User | null>>()
    assertTrue<Equal<typeof withEditor.reviewer, User | null>>()
    // hasOne is nullable, ofMany included.
    const user = await User.query().with('latestPost').firstOrFail()
    assertTrue<Equal<typeof user.latestPost, Post | null>>()

    // Paths, up to three deep.
    const nested = await Post.query().with('comments.user', 'user').get()
    assertType<string>(nested[0]!.comments[0]!.user.name)
    assertType<string>(nested[0]!.user.email)
    // @ts-expect-error — comments.post was not loaded
    nested[0]!.comments[0]!.post
    const deep = await Post.query().with('comments.user.posts').firstOrFail()
    assertType<Post[]>(deep.comments[0]!.user.posts)
    // @ts-expect-error — four deep: load deeper ones in a callback
    Post.query().with('comments.user.posts.user')
    // @ts-expect-error — no such relationship
    Post.query().with('coments')
    // @ts-expect-error — no such nested relationship
    Post.query().with('comments.author')
    // @ts-expect-error — a model that declares no relationships has none
    Role.query().with('users')

    // A constraint on the related query; what it loads in turn is in the type.
    const constrained = await Post.query()
        .with('comments', (comments) => comments.where('approved', true).latest('id'))
        .firstOrFail()
    assertType<Comment[]>(constrained.comments)
    const callback = await Post.query()
        .with('comments', (comments) => comments.with('user.posts'))
        .firstOrFail()
    assertType<Post[]>(callback.comments[0]!.user.posts)
    // @ts-expect-error — the constraint's query is the related model's: unknown column
    Post.query().with('comments', (comments) => comments.where('aproved', true))
    // @ts-expect-error — one relationship is constrained, not a path
    Post.query().with('comments.user', (users) => users)

    // Pivot columns, when asked for, are on each row's `pivot`.
    const withRoles = await User.query().with('roles').firstOrFail()
    assertType<unknown>(withRoles.roles[0]!.pivot.expires_at)
    assertType<unknown>(withRoles.roles[0]!.pivot.created_at)
    // @ts-expect-error — tags declares no pivot columns
    loaded.load('tags').then((row) => row.tags[0]!.pivot)

    // A row writes keep what it has loaded.
    const updated = await loaded.update({ title: 'New title' })
    assertType<User>(updated.user)
    assertType<Comment[]>(updated.comments)
    assertType<User>((await loaded.refresh()).user)

    // `load` adds relationships to a row already read, through `this`.
    const later = await post.load('tags')
    assertType<Tag[]>(later.tags)
    const more = await loaded.load('tags', 'comments.user')
    assertType<User>(more.user)
    assertType<Tag[]>(more.tags)
    assertType<string>(more.comments[0]!.user.name)
    const approved = await post.load('comments', (comments) => comments.where('approved', true))
    assertType<Comment[]>(approved.comments)
    // @ts-expect-error — no such relationship
    await post.load('coments')
    const inFunction = (row: Post) => row.load('user')
    assertType<Promise<Post & { readonly user: User }>>(inFunction(post))

    // `loadMany` loads onto rows already read.
    const many = await Post.loadMany(posts, 'user', 'tags')
    assertType<User>(many[0]!.user)
    assertType<Tag[]>(many[0]!.tags)
    // @ts-expect-error — no such relationship
    await Post.loadMany(posts, 'coments')

    // A function says which relationships it needs; `Loaded` spells a long list.
    const byline = (row: Loaded<Post, 'user' | 'comments.user'>) => `${row.title} by ${row.user.name}, ${row.comments[0]?.user.name}`
    byline(await Post.query().with('user', 'comments.user').firstOrFail())
    // @ts-expect-error — comments were loaded without their users
    byline(loaded)
}
