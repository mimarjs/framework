// Model declarations without a database: what Model() accepts, the metadata it derives, the relationships read once
// without a row, and each boot check with its message. Reading and writing are in the model conformance suite.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import util from 'node:util'
import {
    belongsTo,
    belongsToMany,
    checkModels,
    column,
    describeModel,
    hasMany,
    hasOne,
    isModel,
    Model,
    ModelDefinitionError,
    type RuntimeModel,
    relationsOf,
} from '../../src/model/index.ts'
import { infoOf } from '../../src/model/model.ts'
import { hydrateRow } from '../../src/model/query.ts'
import { openScope } from '../../src/scope/index.ts'
import { systemClock } from '../../src/support/index.ts'
import { v } from '../../src/validation/index.ts'

const check = (...models: unknown[]) =>
    checkModels(models.map((model, index) => ({ model: model as RuntimeModel, source: `app/models/${index}.ts` })))

class User extends Model('users', {
    id: column.id(),
    name: column.string(),
    password: column.password(),
}) {
    override relations() {
        return { posts: hasMany(() => Post), profile: hasOne(() => Profile) }
    }
}

class Post extends Model('posts', {
    id: column.id(),
    userId: column.foreignId(),
    title: column.string(),
    publishedAt: column.timestamp().nullable(),
    legacy: column.string().named('old_title'),
}) {
    override relations() {
        return { user: belongsTo(() => User), tags: belongsToMany(() => Tag) }
    }

    isPublished(): boolean {
        return this.publishedAt !== null
    }
}

class Profile extends Model('profiles', { id: column.id(), userId: column.foreignId() }) {}

class Tag extends Model('tags', { id: column.id(), name: column.string() }) {}

describe('model declarations', () => {
    test('a model class carries its table and columns; property names map to snake_case columns', () => {
        assert.equal(Post.table, 'posts')
        assert.deepEqual(Object.keys(Post.columns), ['id', 'userId', 'title', 'publishedAt', 'legacy'])
        assert.equal(Post.primaryKey, 'id')
        assert.equal(Post.columns.publishedAt.options.nullable, true)
        assert.equal(Post.columns.legacy.options.name, 'old_title')
        assert.equal(User.columns.password.options.hidden, true)
        assert.ok(isModel(Post))
        assert.ok(!isModel(class {}))
        assert.ok(!isModel(Post.columns))
        const sql = Post.query().where('publishedAt', '<', Temporal.Instant.from('2026-01-01T00:00:00Z'))
        assert.ok(sql)
    })

    test('a column declaration is immutable: each modifier returns a new one', () => {
        const base = column.string()
        const nullable = base.nullable()
        assert.equal(base.options.nullable, false)
        assert.equal(nullable.options.nullable, true)
        assert.equal(column.integer().default().options.hasDefault, true)
        assert.equal(column.uuid().generated().options.generated, 'uuid')
        assert.equal(column.ulid().generated().options.generated, 'ulid')
        assert.equal(column.bigint().asBigInt().options.asBigInt, true)
        assert.deepEqual(column.enum(['a', 'b']).options.values, ['a', 'b'])
        assert.equal(column.timestamps().createdAt.options.generated, 'createdAt')
    })

    test('relations() is read once, without a row', () => {
        const relations = relationsOf(Post as unknown as RuntimeModel)
        assert.deepEqual(Object.keys(relations), ['user', 'tags'])
        assert.equal(relations.user?.kind, 'belongsTo')
        assert.equal(relationsOf(Post as unknown as RuntimeModel), relations, 'the same object, read once')
        assert.deepEqual(relationsOf(Tag as unknown as RuntimeModel), {})
    })

    test('a description gives each column its type and modifiers, and each relationship the columns it joins on', () => {
        const user = describeModel(User as unknown as RuntimeModel)
        assert.deepEqual(user.relations, [
            { name: 'posts', kind: 'hasMany', related: 'Post', keys: 'posts.user_id = users.id' },
            { name: 'profile', kind: 'hasOne', related: 'Profile', keys: 'profiles.user_id = users.id' },
        ])
        assert.deepEqual(user.columns[2], {
            property: 'password',
            column: 'password',
            type: 'password',
            nullable: false,
            default: false,
            hidden: true,
            generated: null,
        })
        const post = describeModel(Post as unknown as RuntimeModel)
        assert.deepEqual(post.relations[1], {
            name: 'tags',
            kind: 'belongsToMany',
            related: 'Tag',
            keys: 'posts.id = posts_tags.post_id, posts_tags.tag_id = tags.id',
        })
        assert.deepEqual(
            post.columns.map((column) => [column.column, column.nullable]),
            [
                ['id', false],
                ['user_id', false],
                ['title', false],
                ['published_at', true],
                ['old_title', false],
            ],
        )
        class Item extends Model('items', {
            id: column.uuid().generated(),
            state: column.enum(['open', 'closed']),
            embedding: column.vector(3),
            total: column.bigint().asBigInt(),
        }) {
            static override primaryKey = 'id'
        }
        const item = describeModel(Item as unknown as RuntimeModel)
        assert.deepEqual(
            item.columns.map((column) => [column.type, column.generated]),
            [
                ['uuid', 'uuid'],
                ['enum(open, closed)', null],
                ['vector(3)', null],
                ['bigint (as bigint)', null],
            ],
        )
        assert.deepEqual(item.hooks, [])
    })

    test('Model() refuses what is not a table and columns', () => {
        assert.throws(() => Model('', {}), { message: "Model() takes the table's name first: class Post extends Model('posts', { … }) {}" })
        assert.throws(() => Model('posts', { title: 'string' } as never), {
            message: "Model('posts') was given title, which is not a column. Declare it with column: title: column.string().",
        })
        assert.throws(() => Model('posts', { id: column.id(), update: column.string() }), {
            message:
                "Model('posts') declares the column update, which is also a method of every row. Name the property differently and keep the column with .named('update').",
        })
        assert.throws(() => Model('posts', { title: column.string(), heading: column.string().named('title') }), {
            message: `Model('posts') declares two properties for the column "title" of "posts": title and heading. Give one of them another column with .named('…').`,
        })
        assert.throws(() => new Post(), ModelDefinitionError)
    })
})

describe('database rules on a model', () => {
    test('a hidden column is only kept out of JSON: unique() and exists() still compare it', () => {
        class Member extends Model('members', { id: column.id(), email: column.string().hidden(), password: column.password() }) {}
        assert.doesNotThrow(() => v.string().unique(Member, 'email'))
        assert.doesNotThrow(() => v.string().exists(Member, 'email'))
        assert.throws(() => v.string().unique(Member, 'password'), {
            code: 'E_INVALID_MODEL_VALUE',
            message: 'unique() compares stored values, and Member.password is hashed.',
        })
    })
})

describe('rows', () => {
    test('rows are wrapped to catch unloaded relationships in local and testing, and left alone in production', () => {
        const read = (environment: string) =>
            openScope(
                { environment, clock: systemClock, timeZone: 'UTC', resolve: () => assert.fail('not used'), report: () => {} },
                'test',
            ).run(() => hydrateRow(infoOf(Post as unknown as RuntimeModel), { id: 1, user_id: 2, title: 'Hello' }, true, undefined))
        for (const environment of ['local', 'testing']) {
            const row = read(environment) as Record<string, unknown>
            assert.throws(() => row.user, {
                message: "Post.user was read but not loaded. Add .with('user') to the query, or call post.load('user').",
            })
            assert.equal(row.title, 'Hello')
            assert.ok(row instanceof Post)
        }
        const production = read('production') as Record<string, unknown>
        assert.equal(production.user, undefined)
        assert.ok(!util.types.isProxy(production), 'no wrapper, and no cost, in production')
    })
})

describe('model boot checks', () => {
    test('well-declared models have no problems', () => {
        assert.deepEqual(check(User, Post, Profile, Tag), [])
    })

    test('a getter, a setter, a constructor, fields and private members are each reported', () => {
        class WithGetter extends Model('a', { id: column.id(), publishedAt: column.timestamp().nullable() }) {
            get isPublished(): boolean {
                return this.publishedAt !== null
            }
        }
        class WithSetter extends Model('b', { id: column.id(), title: column.string() }) {
            set heading(value: string) {
                void value
            }
        }
        class WithConstructor extends Model('c', { id: column.id() }) {
            // biome-ignore lint/complexity/noUselessConstructor: the check under test looks for a constructor
            constructor() {
                super()
            }
        }
        class WithFields extends Model('d', { id: column.id() }) {
            cache = new Map<string, string>()
            label = 'x'
        }
        class WithPrivate extends Model('e', { id: column.id() }) {
            #secret(): string {
                return 'x'
            }
            reveal(): string {
                return this.#secret()
            }
        }
        assert.deepEqual(check(WithGetter, WithSetter, WithConstructor, WithFields, WithPrivate), [
            'WithGetter declares a getter `isPublished`. Getters are not sent to the browser, so page types would be wrong. Make it a method: isPublished() { ... }',
            'WithSetter declares a setter `heading`. A row changes through update(): withSetter.update({ heading }). Remove the setter.',
            'WithConstructor declares a constructor. Rows are made by the framework without calling it, so it would never run. Remove it; compute values in methods.',
            'WithFields declares the fields `cache`, `label`. Rows are made without running field initializers, so they would be missing on every row. Use a method instead, or a column for stored values.',
            'WithPrivate declares the private member #secret. Rows are made without the constructor, which installs private members, so using it on a row would throw. Use an ordinary method.',
        ])
    })

    test('a relations() that reads this, and a static relations, are reported', () => {
        class ReadsThis extends Model('a', { id: column.id(), userId: column.foreignId() }) {
            override relations() {
                return { [this.table()]: belongsTo(() => User) }
            }
            table(): string {
                return 'user'
            }
        }
        class StaticRelations extends Model('b', { id: column.id() }) {
            static relations = { user: belongsTo(() => User) }
        }
        assert.deepEqual(check(ReadsThis, StaticRelations), [
            'ReadsThis.relations() reads `this`. It is called once at boot, without a row, so it must only return the map: relations() { return { user: belongsTo(() => User) } }',
            'StaticRelations has a static `relations`. Relationships are declared in an instance method: override relations() { return { user: belongsTo(() => User) } }',
        ])
    })

    test('a relationship named like a column or a method, or whose key is missing, is reported', () => {
        class Comment extends Model('comments', { id: column.id(), body: column.text(), authorId: column.foreignId() }) {
            override relations() {
                return {
                    body: belongsTo(() => User),
                    excerpt: belongsTo(() => User),
                    user: belongsTo(() => User),
                    replies: hasMany(() => Tag),
                    links: belongsToMany(() => Comment),
                }
            }
            excerpt(): string {
                return this.body.slice(0, 10)
            }
        }
        assert.deepEqual(check(Comment), [
            'Comment.relations() declares body: belongsTo(() => User), and body is also a column of Comment. Rename the relationship.',
            'Comment.relations() declares excerpt: belongsTo(() => User), and excerpt is also a method of Comment. Rename one of them.',
            "Comment.relations() declares user: belongsTo(() => User), which reads userId on Comment, and Comment has no such column. Its columns are: id, body, authorId. Declare userId on Comment, or name the key: belongsTo(() => User, { foreignKey: '…' }).",
            "Comment.relations() declares replies: hasMany(() => Tag), which reads commentId on Tag, and Tag has no such column. Its columns are: id, name. Declare commentId on Tag, or name the key: hasMany(() => Tag, { foreignKey: '…' }).",
            "Comment.relations() declares links: belongsToMany(() => Comment), which joins comments to itself, so the pivot table's keys cannot be derived. Name them: belongsToMany(() => Comment, { pivot: { table: '…', foreignKey: '…', relatedKey: '…' } }).",
        ])
    })

    test('a hidden or missing primary key, and two models of one table, are reported', () => {
        class HiddenKey extends Model('a', { id: column.id().hidden() }) {}
        class NoKey extends Model('b', { code: column.string() }) {}
        class Article extends Model('posts', { id: column.id() }) {}
        assert.deepEqual(check(HiddenKey, NoKey, Post, Article), [
            'HiddenKey hides its primary key id. The key names the row in URLs and forms: remove .hidden().',
            `NoKey has no column for its primary key "id". Declare it (id: column.id()), or name another key: static override primaryKey = 'uuid'.`,
            'Two models declare the table "posts": Post (app/models/2.ts) and Article (app/models/3.ts). A table has one model.',
        ])
    })

    test('a relationship whose function does not return a model is reported', () => {
        class Broken extends Model('a', { id: column.id(), userId: column.foreignId() }) {
            override relations() {
                return { user: belongsTo(() => ({ table: 'users' })) }
            }
        }
        assert.deepEqual(check(Broken), ['Broken.relations() declares user, and its function does not return a model class.'])
    })
})
