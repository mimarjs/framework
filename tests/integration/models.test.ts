// Models in an application: found in app/models/ at boot, checked with the other startup problems, and used from a
// command against the application's own SQLite database.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { Application } from 'mimar'
import { createTestApp, type TestApplication } from 'mimar/testing'

const framework = join(import.meta.dirname, '..', '..')
const roots: string[] = []
const apps: TestApplication[] = []

after(async () => {
    for (const instance of apps) await instance.app.close()
    for (const root of roots) rmSync(root, { recursive: true, force: true })
})

/** An application folder whose files can import mimar. */
function skeleton(files: Record<string, string>): string {
    const root = mkdtempSync(join(tmpdir(), 'mimar-models-'))
    roots.push(root)
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'app', private: true, type: 'module' }))
    mkdirSync(join(root, 'node_modules'))
    symlinkSync(framework, join(root, 'node_modules', 'mimar'), 'junction')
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

const user = `import { Model, column, hasMany } from 'mimar/model'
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

const post = `import { Model, column, belongsTo } from 'mimar/model'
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

const migration = `import { defineMigration, schema } from 'mimar/schema'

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

const command = `import { defineCommand } from 'mimar/console'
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
        assert.ok(instance.app.discovered.includes('model Post (app/models/post.ts)'))
        ;(await instance.command('migrate')).assertSuccessful()
        const result = await instance.command('posts:demo')
        result.assertSuccessful()
        assert.deepEqual(JSON.parse(result.output), { headline: 'HELLO', votes: 2, instance: true })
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
