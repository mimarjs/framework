// What the compiler accepts and refuses for models: rows typed from the column declarations, circular models,
// relationships absent from the row until loaded, column names and values checked in queries and writes, read-only
// columns, writes on the row typed through `this`, hooks typed by their model.
import { Password, type PasswordHash } from '../../src/hash/index.ts'
import { belongsTo, belongsToMany, column, hasMany, Model, type ModelHooks, type Query } from '../../src/model/index.ts'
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
