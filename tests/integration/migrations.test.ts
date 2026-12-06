// The migration commands in an application on SQLite: make:migration, migrate, migrate:status, migrate:fresh,
// db:wipe and schema:dump. Migrations are found when the application boots, so each step after a file changes boots a
// new one, as each `mimar` command does.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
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

/** An application folder whose migrations can import mimarjs. */
function skeleton(): string {
    const root = mkdtempSync(join(tmpdir(), 'mimar-migrations-'))
    roots.push(root)
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'app', private: true, type: 'module' }))
    mkdirSync(join(root, 'node_modules'))
    symlinkSync(framework, join(root, 'node_modules', 'mimarjs'), 'junction')
    mkdirSync(join(root, 'database', 'migrations'), { recursive: true })
    return root
}

async function boot(root: string, env: Record<string, string> = {}): Promise<TestApplication> {
    const instance = await createTestApp(Application.configure({ basePath: root }).create(), { env: { LOG_CHANNEL: 'null', ...env } })
    apps.push(instance)
    instance.clock.freeze(Temporal.Instant.from('2026-12-10T09:30:00Z'))
    return instance
}

const migrations = (root: string) => readdirSync(join(root, 'database', 'migrations')).sort()

function migration(root: string, name: string, body: string): void {
    writeFileSync(
        join(root, 'database', 'migrations', `${name}.ts`),
        `import { db, sql } from 'mimarjs/db'\nimport { defineMigration, schema } from 'mimarjs/schema'\n\nexport default defineMigration(async () => {\n${body}\n})\n`,
    )
}

describe('migration commands', () => {
    test('make:migration names the file with the time, and guesses the table from the name', async () => {
        const root = skeleton()
        const instance = await boot(root)
        ;(await instance.command('make:migration create_posts_table'))
            .assertSuccessful()
            .assertOutputContains('Created database/migrations/2026_12_10_093000_create_posts_table.ts')
            .assertOutputContains('Run it: npx mimar migrate')
        assert.equal(
            readFileSync(join(root, 'database', 'migrations', '2026_12_10_093000_create_posts_table.ts'), 'utf8'),
            [
                "import { defineMigration, schema } from 'mimarjs/schema'",
                '',
                'export default defineMigration(async () => {',
                "    await schema.create('posts', (table) => {",
                '        table.id()',
                '        table.timestamps()',
                '    })',
                '})',
                '',
            ].join('\n'),
        )
        ;(await instance.command('make:migration create_posts_table'))
            .assertExitCode(1)
            .assertErrorOutputContains(
                'database/migrations/2026_12_10_093000_create_posts_table.ts already exists: a migration of that name was made this second. Run the command again.',
            )
        instance.clock.travel('1 second')
        ;(await instance.command('make:migration AddSlugToPostsTable')).assertSuccessful()
        assert.match(
            readFileSync(join(root, 'database', 'migrations', '2026_12_10_093001_add_slug_to_posts_table.ts'), 'utf8'),
            /schema\.alter\('posts'/,
        )
        instance.clock.travel('1 second')
        ;(await instance.command('make:migration backfill_slugs --table=posts')).assertSuccessful()
        assert.match(
            readFileSync(join(root, 'database', 'migrations', '2026_12_10_093002_backfill_slugs.ts'), 'utf8'),
            /schema\.alter\('posts'/,
        )
        instance.clock.travel('1 second')
        ;(await instance.command('make:migration backfill_titles')).assertSuccessful()
        assert.match(
            readFileSync(join(root, 'database', 'migrations', '2026_12_10_093003_backfill_titles.ts'), 'utf8'),
            /defineMigration\(async \(\) => \{\n {4}\/\/\n\}\)/,
        )
        ;(await instance.command('make:migration create_tags --create=labels --table=tags'))
            .assertExitCode(1)
            .assertErrorOutputContains('A migration is --create or --table, not both.')
        // The files the generator wrote are migrations the next boot accepts.
        const next = await boot(root)
        assert.equal(next.app.migrations.length, 4)
    })

    test('migrate runs the pending migrations, and migrate:status lists them', async () => {
        const root = skeleton()
        migration(
            root,
            '2026_01_01_000000_create_posts_table',
            "    await schema.create('posts', (table) => {\n        table.id()\n        table.string('title')\n    })",
        )
        migration(
            root,
            '2026_01_02_000000_add_slug_to_posts_table',
            "    await schema.alter('posts', (table) => {\n        table.string('slug').nullable()\n    })",
        )
        let instance = await boot(root)
        ;(await instance.command('migrate:status'))
            .assertSuccessful()
            .assertOutputContains('The migrations table does not exist yet: no migration has run on "default".')
            .assertOutputContains('2026_01_01_000000_create_posts_table')
        const ran = await instance.command('migrate')
        ran.assertSuccessful().assertOutputContains('Running migrations.').assertOutputContains('Ran 2 migrations (batch 1).')
        assert.match(ran.output, /^ {2}2026_01_01_000000_create_posts_table \.+ \d+\.\d\dms DONE$/m)
        ;(await instance.command('migrate')).assertSuccessful().assertOutputContains('Nothing to migrate.')
        ;(await instance.command('migrate:status --pending')).assertSuccessful().assertOutputContains('Nothing to migrate.')

        migration(root, '2026_01_03_000000_create_tags_table', "    await schema.create('tags', (table) => {\n        table.id()\n    })")
        instance = await boot(root)
        const status = await instance.command('migrate:status --json')
        status.assertSuccessful()
        const report = JSON.parse(status.output) as { migrations: { name: string; state: string; batch: number | null }[] }
        assert.deepEqual(
            report.migrations.map((entry) => [entry.name, entry.state, entry.batch]),
            [
                ['2026_01_01_000000_create_posts_table', 'ran', 1],
                ['2026_01_02_000000_add_slug_to_posts_table', 'ran', 1],
                ['2026_01_03_000000_create_tags_table', 'pending', null],
            ],
        )
        ;(await instance.command('migrate:status --pending')).assertExitCode(1).assertOutputContains('2026_01_03_000000_create_tags_table')
        ;(await instance.command('migrate')).assertSuccessful().assertOutputContains('Ran 1 migration (batch 2).')
        const table = await instance.command('migrate:status')
        assert.match(table.output, /2026_01_03_000000_create_tags_table\s+2\s+Ran/)
    })

    test('a failed migration is reported with exit code 1, and the run stops there', async () => {
        const root = skeleton()
        migration(root, '2026_01_01_000000_create_posts_table', "    await schema.create('posts', (table) => {\n        table.id()\n    })")
        migration(
            root,
            '2026_01_02_000000_broken',
            "    await schema.create('half', (table) => {\n        table.id()\n    })\n    await db.execute(sql`insert into nowhere (id) values (1)`)",
        )
        const instance = await boot(root)
        const result = await instance.command('migrate')
        result
            .assertExitCode(1)
            .assertErrorOutputContains('The migration 2026_01_02_000000_broken failed: ')
            .assertErrorOutputContains('Its changes were rolled back')
            .assertErrorOutputContains('The migration before it in this run is applied and recorded.')
            .assertErrorOutputContains('Fix database/migrations/2026_01_02_000000_broken.ts, then run: npx mimar migrate')
        ;(await instance.command('migrate:status --pending')).assertExitCode(1).assertOutputContains('2026_01_02_000000_broken')
    })

    test('migrate:fresh and db:wipe drop every table; in production they ask for --force', async () => {
        const root = skeleton()
        migration(
            root,
            '2026_01_01_000000_create_posts_table',
            "    await schema.create('posts', (table) => {\n        table.id()\n    })\n    await db.table('posts').insert({ id: 1 })",
        )
        const instance = await boot(root)
        ;(await instance.command('migrate')).assertSuccessful()
        ;(await instance.command('migrate:fresh')).assertSuccessful().assertOutputContains('Ran 1 migration (batch 1).')
        ;(await instance.command('db:wipe')).assertSuccessful().assertOutputContains('Dropped every table and view of "default".')
        ;(await instance.command('migrate:status')).assertOutputContains('The migrations table does not exist yet')

        const production = await boot(root, { APP_ENV: 'production', APP_DEBUG: 'false' })
        for (const command of ['migrate', 'migrate:fresh', 'db:wipe']) {
            ;(await production.command(command))
                .assertExitCode(1)
                .assertErrorOutputContains('The application is in production. Run again with --force to go ahead.')
        }
        ;(await production.command('migrate --force')).assertSuccessful().assertOutputContains('Ran 1 migration (batch 1).')
    })

    test('schema:dump --prune squashes the migrations; migrate loads the dump into an empty database', async () => {
        const root = skeleton()
        migration(
            root,
            '2026_01_01_000000_create_posts_table',
            "    await schema.create('posts', (table) => {\n        table.id()\n        table.string('title')\n    })",
        )
        migration(
            root,
            '2026_01_02_000000_add_slug_to_posts_table',
            "    await schema.alter('posts', (table) => {\n        table.string('slug').nullable().unique()\n    })",
        )
        let instance = await boot(root)
        ;(await instance.command('schema:dump'))
            .assertExitCode(1)
            .assertErrorOutputContains(
                'The migrations table does not exist on "default", so there is nothing to dump. Run npx mimar migrate first.',
            )
        ;(await instance.command('migrate')).assertSuccessful()
        ;(await instance.command('schema:dump --prune'))
            .assertSuccessful()
            .assertOutputContains('Dumped the schema of "default" to database/schema/default-schema.sql.')
            .assertOutputContains('Deleted 2 migration files the dump covers.')
        assert.deepEqual(migrations(root), [])
        const dump = readFileSync(join(root, 'database', 'schema', 'default-schema.sql'), 'utf8')
        assert.match(dump, /create unique index "posts_slug_unique"/i)
        assert.match(dump, /'2026_01_02_000000_add_slug_to_posts_table'/)

        migration(root, '2026_01_03_000000_create_tags_table', "    await schema.create('tags', (table) => {\n        table.id()\n    })")
        instance = await boot(root)
        ;(await instance.command('migrate:status --json')).assertSuccessful().assertOutputContains('"2026_01_03_000000_create_tags_table"')
        assert.doesNotMatch((await instance.command('migrate:status')).output, /file missing/, 'pruned migrations are covered by the dump')
        ;(await instance.command('db:wipe')).assertSuccessful()
        const loaded = await instance.command('migrate')
        loaded
            .assertSuccessful()
            .assertOutputContains('Loading the schema dump database/schema/default-schema.sql.')
            .assertOutputContains('2026_01_03_000000_create_tags_table')
            .assertOutputContains('Ran 1 migration (batch 2).')
        assert.ok(existsSync(join(root, 'database', 'database.sqlite')))
    })

    test('a file in database/migrations that is not a migration stops the application at boot', async () => {
        const root = skeleton()
        writeFileSync(join(root, 'database', 'migrations', 'create_posts_table.ts'), '')
        await assert.rejects(boot(root), /database\/migrations\/create_posts_table\.ts is not named like a migration/)
    })
})
