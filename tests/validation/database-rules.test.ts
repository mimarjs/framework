// `unique()` and `exists()` without a database: a stand-in model answers the presence protocol from memory, which is
// all validation sees of a model. The rules run after the field's own checks and only when those passed; they are
// declared against a column the model checks; and loading validation loads nothing of the database layer.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { anyone, input, ValidationError } from '../../src/validation/input.ts'
import { type Presence, type PresenceOptions, presenceKey } from '../../src/validation/presence.ts'
import { type AnyRule, v } from '../../src/validation/rules.ts'

/** A model as validation sees one: it answers for its columns, here from a list of rows. */
function standIn(rows: Record<string, unknown>[], columns: readonly string[]) {
    const asked: { column: string; value: unknown; options: PresenceOptions }[] = []
    // biome-ignore lint/complexity/noStaticOnlyClass: a stand-in for a model class, which validation sees only through its statics
    class Users {
        static readonly table = 'users'
        static readonly columns = Object.fromEntries(columns.map((column) => [column, {}]))
        static [presenceKey](column: string | undefined, helper: string): Presence {
            const name = column ?? 'id'
            if (!columns.includes(name)) throw new Error(`${helper}: Users has no column "${name}".`)
            return {
                column: name,
                async exists(value, options) {
                    asked.push({ column: name, value, options })
                    const ignored = options.ignore as { id?: unknown } | number | undefined
                    const key = typeof ignored === 'object' ? ignored?.id : ignored
                    return rows.some((row) => row[name] === value && row.id !== key)
                },
            }
        }
    }
    return { Users: Users as never, asked }
}

async function errors(shape: Record<string, AnyRule>, data: unknown): Promise<Record<string, readonly string[]>> {
    try {
        await input(shape).authorize(anyone).validate(data)
        return {}
    } catch (error) {
        if (error instanceof ValidationError) return { ...error.errors }
        throw error
    }
}

describe('database rules', () => {
    const rows = [
        { id: 1, email: 'ada@example.com', team: 3 },
        { id: 2, email: 'grace@example.com', team: 4 },
    ]

    test("unique() fails for a value a row holds, except the row it ignores, with Laravel's message", async () => {
        const { Users, asked } = standIn(rows, ['id', 'email', 'team'])
        assert.deepEqual(await errors({ email: v.string().unique(Users, 'email' as never) }, { email: 'new@example.com' }), {})
        assert.deepEqual(await errors({ email: v.string().unique(Users, 'email' as never) }, { email: 'ada@example.com' }), {
            email: ['The email has already been taken.'],
        })
        const ada = rows[0]
        assert.deepEqual(
            await errors({ email: v.string().unique(Users, 'email' as never, { ignore: ada as never }) }, { email: 'ada@example.com' }),
            {},
        )
        assert.deepEqual(await errors({ email: v.string().unique(Users, 'email' as never, { ignore: 2 }) }, { email: 'ada@example.com' }), {
            email: ['The email has already been taken.'],
        })
        const where = (query: never) => query
        await errors({ email: v.string().unique(Users, 'email' as never, { where: where as never }) }, { email: 'x@example.com' })
        assert.equal(asked.at(-1)?.options.constrain, where)
    })

    test('exists() passes for a value a row holds, in the primary key by default', async () => {
        const { Users, asked } = standIn(rows, ['id', 'email', 'team'])
        assert.deepEqual(await errors({ user: v.number().exists(Users) }, { user: 2 }), {})
        assert.deepEqual(await errors({ user: v.number().exists(Users) }, { user: 9 }), { user: ['The selected user is invalid.'] })
        assert.deepEqual(
            asked.map((each) => each.column),
            ['id', 'id'],
        )
        assert.deepEqual(await errors({ team: v.number().exists(Users, 'team' as never) }, { team: 4 }), {})
        assert.deepEqual(
            await errors(
                {
                    team: v
                        .number()
                        .exists(Users, 'team' as never)
                        .message('No such team.'),
                },
                { team: 5 },
            ),
            { team: ['No such team.'] },
        )
    })

    test("the queries run after the field's own checks, and only when they passed", async () => {
        const { Users, asked } = standIn(rows, ['id', 'email'])
        const rule = v
            .string()
            .unique(Users, 'email' as never)
            .email()
            .max(40)
        assert.deepEqual(await errors({ email: rule }, { email: 'not an email' }), {
            email: ['The email field must be a valid email address.'],
        })
        assert.deepEqual(await errors({ email: rule }, { email: '' }), {})
        assert.equal(asked.length, 0, 'no query for a value that failed, or for a blank one')
        assert.deepEqual(await errors({ email: rule }, { email: 'ada@example.com' }), { email: ['The email has already been taken.'] })
        assert.equal(asked.length, 1)
        assert.deepEqual(await errors({ email: rule.required() }, {}), { email: ['The email field is required.'] })
        assert.equal(asked.length, 1)
    })

    test('the model checks the column when the rule is declared; anything but a model is refused', () => {
        const { Users } = standIn(rows, ['id', 'email'])
        assert.throws(() => v.string().unique(Users, 'emial' as never), { message: 'unique(): Users has no column "emial".' })
        assert.throws(() => v.number().exists({} as never), {
            code: 'E_INVALID_RULE',
            message: "exists() takes a model class first: v.string().exists(User, 'email'). Database rules are answered by models.",
        })
        assert.throws(() => v.string().unique(Users, 5 as never), {
            message: 'unique() takes the name of a column second, or nothing for the primary key.',
        })
        assert.throws(() => v.string().unique(Users, 'email' as never, { where: 'x' as never }), { code: 'E_INVALID_RULE' })
        assert.throws(() => v.number().exists(Users, 'id' as never, 'x' as never), { code: 'E_INVALID_RULE' })
    })

    test('loading validation loads nothing of the database layer', () => {
        const script = `
            import { registerHooks } from 'node:module'
            const loaded = []
            registerHooks({ resolve: (specifier, context, next) => { const result = next(specifier, context); loaded.push(result.url); return result } })
            await import(${JSON.stringify(pathToFileURL(join(import.meta.dirname, '..', '..', 'src', 'validation', 'index.ts')).href)})
            const database = loaded.filter((url) => /\\/src\\/(db|model|schema)\\//.test(url))
            process.stdout.write(JSON.stringify({ total: loaded.length, database }))
        `
        const result = spawnSync(process.execPath, ['--conditions=mimar-source', '--input-type=module', '-e', script], { encoding: 'utf8' })
        assert.equal(result.status, 0, result.stderr)
        const { total, database } = JSON.parse(result.stdout) as { total: number; database: string[] }
        assert.ok(total > 5, 'the hook saw the modules load')
        assert.deepEqual(database, [])
    })
})
