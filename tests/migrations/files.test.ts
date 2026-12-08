// Migration files: which names are migrations, what else in the folder is a startup problem, duplicate names across
// folders, and what loading a file checks.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { collectMigrations, InvalidMigrationError, readMigrationDirectory } from '../../src/migrations/index.ts'

const roots: string[] = []

after(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true })
})

/** A folder holding `files` (name → contents). */
function folder(files: Record<string, string>): string {
    const root = mkdtempSync(join(tmpdir(), 'mimar-migration-files-'))
    roots.push(root)
    for (const [name, text] of Object.entries(files)) {
        const path = join(root, name)
        if (name.endsWith('/')) mkdirSync(path, { recursive: true })
        else writeFileSync(path, text)
    }
    return root
}

/** A migration file that needs nothing imported: the brand is all `isMigration()` looks for. */
const migration = "export default { [Symbol.for('mimar.migration')]: true, run: () => {}, transaction: true }\n"

describe('migration files', () => {
    test('collects the files named like migrations, in name order, ignoring dotfiles', () => {
        const root = folder({
            '2026_12_10_093000_create_posts_table.ts': migration,
            '2026_01_02_000000_create_users_table.ts': migration,
            '.gitkeep': '',
        })
        const { sources, problems } = readMigrationDirectory(root, { basePath: root, own: true })
        assert.deepEqual(problems, [])
        assert.deepEqual(
            sources.map((source) => [source.name, source.where, source.own]),
            [
                ['2026_01_02_000000_create_users_table', '2026_01_02_000000_create_users_table.ts', true],
                ['2026_12_10_093000_create_posts_table', '2026_12_10_093000_create_posts_table.ts', true],
            ],
        )
    })

    test("a package's compiled migrations are .js files, named as the .ts ones were; declarations and source maps are skipped", async () => {
        const root = folder({
            '2026_02_01_000000_create_invoices_table.js': migration,
            '2026_02_01_000000_create_invoices_table.d.ts': 'export {}\n',
            '2026_02_01_000000_create_invoices_table.js.map': '{}',
            '2026_02_01_000000_create_invoices_table.d.ts.map': '{}',
            '2026_03_01_000000_create_refunds_table.ts': migration,
        })
        const { sources, problems } = readMigrationDirectory(root, { basePath: root, own: false })
        assert.deepEqual(problems, [])
        assert.deepEqual(
            sources.map((source) => [source.name, source.where]),
            [
                ['2026_02_01_000000_create_invoices_table', '2026_02_01_000000_create_invoices_table.js'],
                ['2026_03_01_000000_create_refunds_table', '2026_03_01_000000_create_refunds_table.ts'],
            ],
        )
        assert.equal((await sources[0]!.load()).transaction, true)
        const both = folder({
            '2026_02_01_000000_create_invoices_table.js': migration,
            '2026_02_01_000000_create_invoices_table.ts': migration,
        })
        const twice = collectMigrations([{ directory: both, own: false }], both)
        assert.equal(twice.sources.length, 1)
        assert.match(twice.problems[0]!, /^Two migrations are named "2026_02_01_000000_create_invoices_table":/)
    })

    test('anything else in the folder is a problem that says how migrations are named', () => {
        const root = folder({
            'create_posts_table.ts': migration,
            '2026_12_10_093000_CreatePosts.ts': migration,
            '2026_02_30_000000_impossible_date.ts': migration,
            '2026_12_10_250000_impossible_time.ts': migration,
            'notes.md': '',
            'old/': '',
        })
        const { sources, problems } = readMigrationDirectory(join(root), { basePath: join(root, '..'), own: true })
        assert.deepEqual(sources, [])
        const folderName = root.split(/[\\/]/).at(-1)
        assert.equal(problems.length, 6)
        assert.ok(
            problems.includes(
                `${folderName}/create_posts_table.ts is not named like a migration. Migration files are named YYYY_MM_DD_HHMMSS_snake_name.ts (2026_12_10_093000_create_posts_table.ts), or .js in a published package; create one with: npx mimar make:migration create_posts_table`,
            ),
        )
        assert.ok(
            problems.some((problem) => problem.startsWith(`${folderName}/2026_12_10_093000_CreatePosts.ts is not named like a migration`)),
        )
        assert.ok(
            problems.includes(
                `${folderName}/2026_02_30_000000_impossible_date.ts starts with a date and time that do not exist (2026-02-30 000000).`,
            ),
        )
        assert.ok(
            problems.some((problem) =>
                problem.startsWith(`${folderName}/2026_12_10_250000_impossible_time.ts starts with a date and time`),
            ),
        )
        assert.ok(problems.some((problem) => problem.startsWith(`${folderName}/notes.md is not named like a migration`)))
        assert.ok(
            problems.includes(
                `${folderName}/old/ is a folder inside the migrations folder. Migrations are files directly in ${folderName}/.`,
            ),
        )
    })

    test('a missing folder has no migrations and no problem', () => {
        assert.deepEqual(readMigrationDirectory(join(tmpdir(), 'mimar-no-such-folder'), { basePath: tmpdir(), own: true }), {
            sources: [],
            problems: [],
        })
    })

    test("a package's migrations interleave with the application's by name; a name used twice is a problem", () => {
        const app = folder({ '2026_01_01_000000_a.ts': migration, '2026_03_01_000000_c.ts': migration })
        const vendor = folder({ '2026_02_01_000000_b.ts': migration, '2026_03_01_000000_c.ts': migration })
        const { sources, problems } = collectMigrations(
            [
                { directory: app, own: true },
                { directory: vendor, own: false },
                { directory: app, own: true },
            ],
            app,
        )
        assert.deepEqual(
            sources.map((source) => [source.name, source.own]),
            [
                ['2026_01_01_000000_a', true],
                ['2026_02_01_000000_b', false],
                ['2026_03_01_000000_c', true],
            ],
        )
        assert.equal(problems.length, 1, 'the same folder listed twice is not a duplicate')
        assert.match(
            problems[0]!,
            /^Two migrations are named "2026_03_01_000000_c":\n {2}2026_03_01_000000_c\.ts\n {2}.*2026_03_01_000000_c\.ts\n/,
        )
    })

    test('loading imports the file and checks its default export', async () => {
        const root = folder({
            '2026_01_01_000000_good.ts': migration,
            '2026_01_02_000000_named.ts': migration.replace('export default', 'export const addPosts ='),
            '2026_01_03_000000_empty.ts': 'export const nothing = 1\n',
        })
        const { sources } = readMigrationDirectory(root, { basePath: root, own: true })
        const [good, named, empty] = sources
        assert.equal((await good!.load()).transaction, true)
        await assert.rejects(
            named!.load(),
            (error: unknown) =>
                error instanceof InvalidMigrationError &&
                error.message ===
                    '2026_01_02_000000_named.ts exports its migration as "addPosts". A migration is the file\'s default export: export default defineMigration(async () => { … }).',
        )
        await assert.rejects(
            empty!.load(),
            /2026_01_03_000000_empty\.ts does not export a migration\. Write it as: export default defineMigration/,
        )
    })
})
