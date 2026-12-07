// Models in an application: found in app/models/ at boot, checked with the other startup problems, and used from a
// command against the application's own SQLite database.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { Application } from 'mimarjs'
import { createTestApp, type TestApplication } from 'mimarjs/testing'

const framework = join(import.meta.dirname, '..', '..')
const roots: string[] = []
const apps: TestApplication[] = []

after(async () => {
    for (const instance of apps) await instance.app.close()
    for (const root of roots) rmSync(root, { recursive: true, force: true })
})

/** An application folder whose files can import mimarjs. */
function skeleton(files: Record<string, string>): string {
    const root = mkdtempSync(join(tmpdir(), 'mimar-models-'))
    roots.push(root)
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'app', private: true, type: 'module' }))
    mkdirSync(join(root, 'node_modules'))
    symlinkSync(framework, join(root, 'node_modules', 'mimarjs'), 'junction')
    for (const [path, content] of Object.entries(files)) {
        mkdirSync(join(root, path, '..'), { recursive: true })
        writeFileSync(join(root, path), content)
    }
    return root
}

async function boot(root: string): Promise<TestApplication> {
    const instance = await createTestApp(Application.configure({ basePath: root }).create(), { env: { LOG_CHANNEL: 'null' } })
    apps.push(instance)
    return instance
}

const user = `import { Model, column, hasMany } from 'mimarjs/model'
import { Post } from './post.ts'

export class User extends Model('users', {
    id: column.id(),
    name: column.string(),
    ...column.timestamps(),
}) {
    override relations() {
        return { posts: hasMany(() => Post) }
    }
}
`

const post = `import { Model, column, belongsTo } from 'mimarjs/model'
import { User } from './user.ts'

export class Post extends Model('posts', {
    id: column.id(),
    userId: column.foreignId(),
    title: column.string(),
    votes: column.integer().default(),
    ...column.timestamps(),
}) {
    override relations() {
        return { user: belongsTo(() => User) }
    }

    headline(): string {
        return this.title.toUpperCase()
    }
}
`

const migration = `import { defineMigration, schema } from 'mimarjs/schema'

export default defineMigration(async () => {
    await schema.create('users', (table) => {
        table.id()
        table.string('name')
        table.timestamps()
    })
    await schema.create('posts', (table) => {
        table.id()
        table.foreignId('user_id').constrained()
        table.string('title')
        table.integer('votes').default(0)
        table.timestamps()
    })
})
`

const command = `import { defineCommand } from 'mimarjs/console'
import { Post } from '../../models/post.ts'
import { User } from '../../models/user.ts'

export const demo = defineCommand({
    name: 'posts:demo',
    description: 'Writes and reads a post.',
    async run({ io }) {
        const ada = await User.create({ name: 'Ada' })
        const post = await Post.create({ userId: ada.id, title: 'Hello' })
        await post.increment('votes', 2)
        const found = await Post.query().where('userId', ada.id).firstOrFail()
        io.line(JSON.stringify({ headline: found.headline(), votes: found.votes, instance: found instanceof Post }))
    },
})
`

describe('models in an application', () => {
    test('models in app/models are found at boot and work from a command', async () => {
        const root = skeleton({
            'app/models/user.ts': user,
            'app/models/post.ts': post,
            'app/console/commands/demo.ts': command,
            'database/migrations/2026_01_01_000000_create_users_and_posts.ts': migration,
        })
        const instance = await boot(root)
        assert.deepEqual(
            instance.app.models.map((model) => model.name),
            ['Post', 'User'],
        )
        assert.deepEqual(
            instance.app.discovered.find((item) => item.kind === 'model' && item.name === 'Post'),
            { kind: 'model', name: 'Post', source: 'app/models/post.ts' },
        )
        const migrated = await instance.command('migrate')
        migrated.assertSuccessful()
        assert.equal(migrated.errorOutput, '', 'no warning: the models match their tables')
        ;(await instance.command('model:check')).assertSuccessful().assertOutputContains('The 2 models match their tables.')
        const result = await instance.command('posts:demo')
        result.assertSuccessful()
        assert.deepEqual(JSON.parse(result.output), { headline: 'HELLO', votes: 2, instance: true })
    })

    test('model:show describes a model: its table, columns, relationships and hooks', async () => {
        const root = skeleton({
            'app/models/user.ts': user,
            'app/models/post.ts': post
                .replace(
                    '    override relations() {',
                    '    static override hooks: ModelHooks<typeof Post> = {\n        creating: (values) => values,\n    }\n\n    override relations() {',
                )
                .replace(
                    "import { Model, column, belongsTo } from 'mimarjs/model'",
                    "import { Model, column, belongsTo, type ModelHooks } from 'mimarjs/model'",
                ),
        })
        const instance = await boot(root)
        const shown = await instance.command('model:show Post')
        shown.assertSuccessful()
        assert.equal(
            shown.output,
            [
                '  Post',
                '  ───────────  ──────────────────',
                '  Table        posts',
                '  Primary key  id',
                '  File         app/models/post.ts',
                '  Hooks        creating',
                '',
                '  Property   Column      Type       Modifiers',
                '  ─────────  ──────────  ─────────  ─────────────────────',
                '  id         id          id         default',
                '  userId     user_id     foreignId',
                '  title      title       string',
                '  votes      votes       integer    default',
                '  createdAt  created_at  timestamp  generated (createdAt)',
                '  updatedAt  updated_at  timestamp  generated (updatedAt)',
                '',
                '  Relationship  Kind       Model  Keys',
                '  ────────────  ─────────  ─────  ────────────────────────',
                '  user          belongsTo  User   posts.user_id = users.id',
                '',
            ].join('\n'),
        )
        const json = await instance.command('model:show users --json')
        json.assertSuccessful()
        const described = JSON.parse(json.output) as Record<string, unknown>
        assert.equal(described.name, 'User')
        assert.equal(described.file, 'app/models/user.ts')
        assert.deepEqual(described.relations, [{ name: 'posts', kind: 'hasMany', related: 'Post', keys: 'posts.user_id = users.id' }])
        assert.deepEqual(described.hooks, [])
        assert.deepEqual((described.columns as unknown[])[1], {
            property: 'name',
            column: 'name',
            type: 'string',
            nullable: false,
            default: false,
            hidden: false,
            generated: null,
        })
        ;(await instance.command('model:show Comment'))
            .assertExitCode(1)
            .assertErrorOutputContains('No model is named "Comment". The models are: Post, User.')
    })

    test('model:check names each difference between a model and its table, and migrate warns about it', async () => {
        const root = skeleton({
            'app/models/user.ts': user,
            'app/models/post.ts': post.replace(
                '    title: column.string(),\n',
                '    title: column.string(),\n    summary: column.text().nullable(),\n',
            ),
            'database/migrations/2026_01_01_000000_create_users_and_posts.ts': migration,
        })
        const instance = await boot(root)
        ;(await instance.command('model:check'))
            .assertExitCode(1)
            .assertErrorOutputContains('Post: the table "posts" does not exist. Create it in a migration, or name the model\'s table.')
            .assertErrorOutputContains('User: the table "users" does not exist.')
            .assertOutputContains('2 differences between the models and the database.')
        const missing = 'Post.summary: the table "posts" has no column "summary".'
        ;(await instance.command('migrate')).assertSuccessful().assertErrorOutputContains(missing)
        ;(await instance.command('model:check'))
            .assertExitCode(1)
            .assertErrorOutputContains(missing)
            .assertOutputContains('1 difference between the models and the database.')
        const json = await instance.command('model:check --json')
        json.assertExitCode(1)
        assert.deepEqual(JSON.parse(json.output), [{ model: 'Post', table: 'posts', property: 'summary', message: missing }])
    })

    test('a model problem, and a file that declares no model, stop the application at boot', async () => {
        const root = skeleton({
            'app/models/post.ts': post.replace('headline(): string {', 'get headline(): string {'),
            'app/models/user.ts': user,
            'app/models/helpers.ts': 'export const answer = 42\n',
        })
        await assert.rejects(boot(root), (error: Error) => {
            assert.match(error.message, /app\/models\/helpers\.ts exports no model\. Each file in app\/models\/ declares one/)
            assert.match(error.message, /Post declares a getter `headline`\. Getters are not sent to the browser/)
            return true
        })
    })
})
