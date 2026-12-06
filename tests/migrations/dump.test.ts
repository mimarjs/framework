// Schema dumps without a database server: reading a SQLite dump back into statements, finding the tools on PATH, and
// the error when one is missing. Dumping and loading real databases is in the migrator conformance suite.
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { after, describe, test } from 'node:test'
import { DatabaseManager } from 'mimarjs/db'
import { dumpSchema, findExecutable, loadSchema, MissingToolError, sqliteStatements } from '../../src/migrations/index.ts'

const roots: string[] = []

after(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true })
})

function temporary(): string {
    const root = mkdtempSync(join(tmpdir(), 'mimar-dump-'))
    roots.push(root)
    return root
}

describe('schema dumps', () => {
    test("a SQLite dump splits into its statements; a trigger's body stays whole", () => {
        const text = [
            '-- The schema of a SQLite database, written by mimar schema:dump.',
            '',
            'create table "notes" ("id" integer primary key autoincrement not null, "body" text not null default \'a; b\');',
            '',
            '/* a comment; with a semicolon */',
            'create index "notes_body_index" on "notes" ("body");',
            '',
            'create trigger "notes_touch" after update on "notes" begin update "notes" set "body" = \'x;\' where "id" = new."id"; select 1; end;',
            '',
            'insert into "migrations" ("id", "name", "batch", "ran_at") values (1, \'2026_01_01_000000_notes\', 1, \'2026-01-01 00:00:00.000000\');',
            '',
        ].join('\n')
        assert.deepEqual(sqliteStatements(text), [
            'create table "notes" ("id" integer primary key autoincrement not null, "body" text not null default \'a; b\')',
            'create index "notes_body_index" on "notes" ("body")',
            'create trigger "notes_touch" after update on "notes" begin update "notes" set "body" = \'x;\' where "id" = new."id";\nselect 1;\nend',
            'insert into "migrations" ("id", "name", "batch", "ran_at") values (1, \'2026_01_01_000000_notes\', 1, \'2026-01-01 00:00:00.000000\')',
        ])
    })

    test('a SQLite dump loads into an empty database, triggers included', async () => {
        const root = temporary()
        const manager = new DatabaseManager({
            config: { default: 'main', connections: { main: { driver: 'sqlite', database: 'main.sqlite' } } },
            basePath: root,
        })
        const file = join(root, 'dump.sql')
        writeFileSync(
            file,
            [
                'create table "notes" ("id" integer primary key autoincrement not null, "body" text not null, "edits" integer not null default 0);',
                'create trigger "notes_count" after update of "body" on "notes" begin update "notes" set "edits" = "edits" + 1 where "id" = new."id"; end;',
                '',
            ].join('\n'),
        )
        const connection = manager.connection()
        try {
            await loadSchema(connection, file)
            await connection.run({ sql: `insert into notes (body) values ('one')`, bindings: [] })
            await connection.run({ sql: `update notes set body = 'two'`, bindings: [] })
            const { rows } = await connection.run({ sql: 'select edits from notes', bindings: [] })
            assert.equal(Number(rows[0]?.edits), 1, 'the trigger was created')
        } finally {
            await manager.close()
        }
    })

    test('findExecutable() looks through PATH in order', () => {
        const first = temporary()
        const second = temporary()
        // On Windows the extension is spelled as PATHEXT spells it: the file system ignores case, so the path found
        // carries PATHEXT's spelling.
        const name = process.platform === 'win32' ? 'pg_dump.CMD' : 'pg_dump'
        writeFileSync(join(second, name), '')
        chmodSync(join(second, name), 0o755)
        const environment = { PATH: [first, second].join(delimiter), PATHEXT: '.CMD' }
        assert.equal(findExecutable(['pg_dump'], environment), join(second, name))
        assert.equal(findExecutable(['mysqldump'], environment), null)
        assert.equal(findExecutable(['pg_dump'], {}), null)
    })

    test('a missing tool is an error that says what to install', async () => {
        const manager = new DatabaseManager({
            config: {
                default: 'pgsql',
                connections: {
                    pgsql: { url: 'postgres://user:secret@127.0.0.1:5432/app' },
                    mysql: { url: 'mysql://user:secret@127.0.0.1:3306/app' },
                },
            },
            basePath: temporary(),
        })
        await assert.rejects(
            dumpSchema(manager.connection('pgsql'), join(temporary(), 'out.sql'), { environment: { PATH: '' } }),
            (error: unknown) =>
                error instanceof MissingToolError &&
                error.message.startsWith(
                    'Dumping a PostgreSQL schema needs pg_dump, and it is not on PATH. Install the PostgreSQL client tools',
                ) &&
                /apt install postgresql-client/.test(error.message),
        )
        await assert.rejects(
            dumpSchema(manager.connection('mysql'), join(temporary(), 'out.sql'), { environment: { PATH: '' } }),
            (error: unknown) =>
                error instanceof MissingToolError &&
                error.message.startsWith('Dumping a MySQL schema needs mysqldump or mariadb-dump, and none is on PATH.'),
        )
        await manager.close()
    })
})
