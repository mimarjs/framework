// Factories and seeders in an application: found in database/factories/ and database/seeders/ at boot, run by db:seed
// and migrate:fresh --seed against the application's own SQLite database, and written by make:factory and make:seeder.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { Application } from 'mimarjs'
import { db } from 'mimarjs/db'
import { createTestApp, type TestApplication } from 'mimarjs/testing'

const framework = join(import.meta.dirname, '..', '..')
const roots: string[] = []
const apps: TestApplication[] = []

after(async () => {
    for (const instance of apps) await instance.app.close()
    for (const root of roots) rmSync(root, { recursive: true, force: true })
})

/** An application folder whose files import mimarjs, and each other as `app/…`. */
function skeleton(files: Record<string, string>): string {
    const root = mkdtempSync(join(tmpdir(), 'mimar-factories-'))
    roots.push(root)
    const manifest = { name: 'app', private: true, type: 'module', exports: { './database/*': './database/*.ts', './*': './app/*.ts' } }
    writeFileSync(join(root, 'package.json'), JSON.stringify(manifest))
    mkdirSync(join(root, 'node_modules'))
    symlinkSync(framework, join(root, 'node_modules', 'mimarjs'), 'junction')
    for (const [path, content] of Object.entries(files)) {
        mkdirSync(join(root, path, '..'), { recursive: true })
        writeFileSync(join(root, path), content)
    }
    return root
}

async function boot(root: string): Promise<TestApplication> {
    const instance = await createTestApp(Application.configure({ basePath: root }).create(), {
        env: { LOG_CHANNEL: 'null', FAKER_SEED: '7' },
    })
    apps.push(instance)
    return instance
}

const files = {
    'app/models/user.ts': `import { Model, column, hasMany } from 'mimarjs/model'
import { Post } from 'app/models/post'

export class User extends Model('users', {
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
`,
    'app/models/post.ts': `import { Model, column, belongsTo } from 'mimarjs/model'
import { User } from 'app/models/user'

export class Post extends Model('posts', {
    id: column.id(),
    userId: column.foreignId(),
    title: column.string(),
    status: column.enum(['draft', 'published']),
    body: column.text().nullable(),
}) {
    override relations() {
        return { user: belongsTo(() => User) }
    }
}
`,
    'database/migrations/2026_01_01_000000_create_users_and_posts.ts': `import { defineMigration, schema } from 'mimarjs/schema'

export default defineMigration(async () => {
    await schema.create('users', (table) => {
        table.id()
        table.string('name')
        table.string('email').unique()
        table.string('password')
        table.boolean('admin').default(false)
    })
    await schema.create('posts', (table) => {
        table.id()
        table.foreignId('user_id').constrained()
        table.string('title')
        table.string('status')
        table.text('body').nullable()
    })
})
`,
    'database/factories/user.ts': `import { defineFactory } from 'mimarjs/factory'
import { User } from 'app/models/user'

export const users = defineFactory(User, (fake) => ({
    name: fake.name(),
    email: fake.unique.email(),
    password: fake.password(),
}))

export const admins = users.state({ admin: true })
`,
    'database/factories/post.ts': `import { defineFactory } from 'mimarjs/factory'
import { Post } from 'app/models/post'

export const posts = defineFactory(Post, (fake) => ({ title: fake.sentence(4), status: 'draft' }))
`,
    'database/seeders/database.ts': `import { defineSeeder, seed } from 'mimarjs/factory'
import { admins } from 'app/database/factories/user'
import demo from 'app/database/seeders/demo'

export default defineSeeder('database', async () => {
    await admins.create({ name: 'Test User', email: 'test@example.com' })
    await seed(demo)
})
`,
    'database/seeders/demo.ts': `import { defineSeeder } from 'mimarjs/factory'
import { posts } from 'app/database/factories/post'

export default defineSeeder('demo', async () => {
    await posts.count(3).create()
})
`,
}

describe('factories and seeders in an application', () => {
    test('they are found at boot; db:seed runs the database seeder, or the one named, in one transaction', async () => {
        const instance = await boot(skeleton(files))
        assert.deepEqual(
            instance.app.discovered.find((item) => item.kind === 'factory' && item.name === 'User'),
            { kind: 'factory', name: 'User', source: 'database/factories/user.ts users' },
        )
        assert.deepEqual(
            instance.app.discovered.find((item) => item.kind === 'factory' && item.name === 'Post'),
            { kind: 'factory', name: 'Post', source: 'database/factories/post.ts posts' },
        )
        assert.deepEqual(
            instance.app.discovered.find((item) => item.kind === 'seeder' && item.name === 'database'),
            { kind: 'seeder', name: 'database', source: 'database/seeders/database.ts default' },
        )
        assert.deepEqual(
            instance.app.seeders.map((seeder) => seeder.name),
            ['database', 'demo'],
        )
        ;(await instance.command('migrate')).assertSuccessful()
        const seeded = await instance.command('db:seed')
        seeded
            .assertSuccessful()
            .assertOutputContains('  database ...')
            .assertOutputContains('  demo ...')
            .assertOutputContains('Seeded the database with 2 seeders')
        const counted = await instance.app.scope(async () => ({
            users: await db.table('users').count(),
            admins: await db.table('users').where('admin', true).pluck('email'),
        }))
        assert.deepEqual(counted, { users: 4, admins: ['test@example.com'] }, 'the test user, and a parent for each of the three posts')
        ;(await instance.command('db:seed demo')).assertSuccessful().assertOutputContains('Seeded the database with the demo seeder')
        ;(await instance.command('db:seed missing'))
            .assertExitCode(1)
            .assertErrorOutputContains(
                'No seeder is named "missing". The seeders are: database, demo. Make one: npx mimar make:seeder missing',
            )
        const failed = await instance.command('db:seed')
        failed.assertFailed()
        assert.equal(await instance.app.scope(() => db.table('users').count()), 7, 'the failed run (a duplicate email) left nothing behind')
    })

    test('migrate:fresh --seed rebuilds the database, then seeds it', async () => {
        const instance = await boot(skeleton(files))
        ;(await instance.command('migrate')).assertSuccessful()
        ;(await instance.command('db:seed')).assertSuccessful()
        const fresh = await instance.command('migrate:fresh --seed')
        fresh.assertSuccessful().assertOutputContains('Ran 1 migration').assertOutputContains('Seeded the database with 2 seeders')
        assert.equal(await instance.app.scope(() => db.table('users').count()), 4)
    })

    test('two factories for one model, or two seeders of one name, stop the application at boot', async () => {
        const root = skeleton({
            ...files,
            'database/factories/staff.ts': `import { defineFactory } from 'mimarjs/factory'
import { User } from 'app/models/user'

export const staff = defineFactory(User, (fake) => ({ name: fake.name(), email: fake.email(), password: fake.password() }))
`,
            'database/seeders/again.ts': `import { defineSeeder } from 'mimarjs/factory'

export const demo = defineSeeder('demo', () => {})
`,
        })
        await assert.rejects(boot(root), (error: Error) => {
            assert.match(
                error.message,
                /Two seeders are named "demo":\n\s+database\/seeders\/again\.ts demo\n\s+database\/seeders\/demo\.ts default/,
            )
            assert.match(
                error.message,
                /Two factories are defined for User:\n\s+database\/factories\/staff\.ts staff\n\s+database\/factories\/user\.ts users/,
            )
            return true
        })
    })

    test('make:factory fills a definition from the model; make:seeder writes a seeder db:seed runs', async () => {
        const root = skeleton({ ...files, 'database/factories/post.ts': '', 'database/seeders/database.ts': '' })
        rmSync(join(root, 'database/factories/post.ts'))
        rmSync(join(root, 'database/seeders/database.ts'))
        rmSync(join(root, 'database/seeders/demo.ts'))
        const instance = await boot(root)
        ;(await instance.command('make:factory Post'))
            .assertSuccessful()
            .assertOutputContains('Created database/factories/post.ts')
            .assertOutputContains('Use it: await posts.create(), or posts.count(3).create()')
        assert.equal(
            readFileSync(join(root, 'database/factories/post.ts'), 'utf8'),
            `import { defineFactory } from 'mimarjs/factory'
import { Post } from 'app/models/post'

export const posts = defineFactory(Post, (fake) => ({
    title: fake.sentence(4),
    status: fake.pick(['draft', 'published']),
}))
`,
        )
        ;(await instance.command('make:factory Post'))
            .assertExitCode(1)
            .assertErrorOutputContains('database/factories/post.ts already exists')
        ;(await instance.command('make:factory Comment')).assertSuccessful().assertOutputContains('No model is named Comment yet')
        assert.match(readFileSync(join(root, 'database/factories/comment.ts'), 'utf8'), /import \{ Comment \} from 'app\/models\/comment'/)
        rmSync(join(root, 'database/factories/comment.ts'))
        ;(await instance.command('make:seeder DemoContentSeeder'))
            .assertSuccessful()
            .assertOutputContains('Created database/seeders/demo-content.ts')
            .assertOutputContains('Run it: npx mimar db:seed demo-content')
        ;(await instance.command('make:seeder database')).assertSuccessful().assertOutputContains('Run it: npx mimar db:seed\n')
        writeFileSync(
            join(root, 'database/seeders/database.ts'),
            readFileSync(join(root, 'database/seeders/database.ts'), 'utf8')
                .replace(
                    "import { defineSeeder } from 'mimarjs/factory'",
                    "import { defineSeeder } from 'mimarjs/factory'\nimport { posts } from 'app/database/factories/post'",
                )
                .replace('    //', '    await posts.count(2).create()'),
        )
        const again = await boot(root)
        ;(await again.command('migrate')).assertSuccessful()
        ;(await again.command('db:seed')).assertSuccessful()
        assert.equal(await again.app.scope(() => db.table('posts').count()), 2)
    })

    test('make:factory fills a date column with fake.pastDate()', async () => {
        const event = `import { column, Model } from 'mimarjs/model'

export class Event extends Model('events', {
    id: column.id(),
    startsOn: column.date(),
}) {}
`
        const root = skeleton({ ...files, 'app/models/event.ts': event })
        const instance = await boot(root)
        ;(await instance.command('make:factory Event')).assertSuccessful()
        assert.match(readFileSync(join(root, 'database/factories/event.ts'), 'utf8'), /\n {4}startsOn: fake\.pastDate\(\),\n/)
    })
})
