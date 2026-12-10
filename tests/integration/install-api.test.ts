// install:api in a new application folder shaped like the starter: it writes the token files, mounts routes/api.ts in
// bootstrap/app.ts, and the result passes tsc and Biome and its own tests. Then what it does when it has run before,
// when bootstrap/app.ts reads otherwise, and without a User model.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, describe, test } from 'node:test'
import { Application } from 'mimarjs'
import { generateKey } from 'mimarjs/crypt'
import { createTestApp } from 'mimarjs/testing'

const framework = join(import.meta.dirname, '..', '..')
const roots: string[] = []

after(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true, maxRetries: 10 })
})

const bootstrap = [
    "import { Application } from 'mimarjs'",
    "import { User } from 'app/models/user'",
    "import web from 'app/routes/web'",
    '',
    `export const app = Application.configure({ basePath: \`\${import.meta.dirname}/..\` })`,
    '    .withAuth((auth) => {',
    '        auth.session(User)',
    '    })',
    '    .withRouting((routing) => {',
    "        routing.web(web).health('/up')",
    '    })',
    '    .create()',
    '',
    "declare module 'mimarjs' {",
    '    interface Register {',
    '        user: User',
    '    }',
    '}',
    '',
].join('\n')

/** A new application folder with the starter's files that install:api and its tests use. */
function skeleton(change: Record<string, string | null> = {}): string {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'mimar-install-api-')))
    roots.push(root)
    const files: Record<string, string | null> = {
        'package.json': JSON.stringify({
            name: 'app',
            private: true,
            type: 'module',
            exports: {
                './bootstrap/*': './bootstrap/*.ts',
                './database/*': './database/*.ts',
                './routes/*': './routes/*.ts',
                './tests/*': './tests/*.ts',
                './*': './app/*.ts',
            },
        }),
        'tsconfig.json': JSON.stringify({
            compilerOptions: {
                target: 'es2024',
                lib: ['es2024', 'esnext.temporal'],
                module: 'nodenext',
                moduleResolution: 'nodenext',
                customConditions: ['mimar-source'],
                strict: true,
                exactOptionalPropertyTypes: true,
                noUncheckedIndexedAccess: true,
                noImplicitOverride: true,
                erasableSyntaxOnly: true,
                verbatimModuleSyntax: true,
                allowImportingTsExtensions: true,
                noEmit: true,
                skipLibCheck: true,
                types: ['node'],
                typeRoots: [join(framework, 'node_modules', '@types')],
            },
            include: ['main.ts', 'app', 'bootstrap', 'database', 'routes', 'tests'],
        }),
        'main.ts': "import { app } from 'app/bootstrap/app'\n\nawait app.run()\n",
        'bootstrap/app.ts': bootstrap,
        'routes/web.ts': "import type { Router } from 'mimarjs/routing'\n\nexport default (_route: Router) => {}\n",
        'app/models/user.ts': [
            "import { column, Model } from 'mimarjs/model'",
            '',
            "export class User extends Model('users', {",
            '    id: column.id(),',
            '    name: column.string(),',
            '    email: column.string(),',
            '    password: column.password(),',
            '    ...column.timestamps(),',
            '}) {}',
            '',
        ].join('\n'),
        'database/migrations/2026_01_01_000000_create_users_table.ts': [
            "import { defineMigration, schema } from 'mimarjs/schema'",
            '',
            'export default defineMigration(async () => {',
            "    await schema.create('users', (table) => {",
            '        table.id()',
            "        table.string('name')",
            "        table.string('email').unique()",
            "        table.string('password')",
            '        table.timestamps()',
            '    })',
            '})',
            '',
        ].join('\n'),
        'database/factories/user.ts': [
            "import { defineFactory } from 'mimarjs/factory'",
            "import { Password } from 'mimarjs/hash'",
            "import { User } from 'app/models/user'",
            '',
            'export const users = defineFactory(User, (fake) => ({',
            '    name: fake.name(),',
            '    email: fake.unique.email().toLowerCase(),',
            "    password: new Password('secret-password'),",
            '}))',
            '',
        ].join('\n'),
        'tests/setup.ts': [
            "import { defineTests } from 'mimarjs/testing'",
            "import { app } from 'app/bootstrap/app'",
            '',
            "export const test = defineTests(app, { env: { LOG_CHANNEL: 'null', HASH_COST: 'low' }, refreshDatabase: true })",
            '',
        ].join('\n'),
        ...change,
    }
    for (const [file, text] of Object.entries(files)) {
        if (text === null) continue
        mkdirSync(dirname(join(root, file)), { recursive: true })
        writeFileSync(join(root, file), text)
    }
    mkdirSync(join(root, 'node_modules'))
    symlinkSync(framework, join(root, 'node_modules', 'mimarjs'), 'junction')
    return root
}

async function installApi(root: string, flags = '') {
    const instance = await createTestApp(Application.configure({ basePath: root }).create(), { env: { LOG_CHANNEL: 'null' } })
    try {
        return await instance.command(`install:api${flags}`)
    } finally {
        await instance.app.close()
    }
}

function read(root: string, file: string): string {
    return readFileSync(join(root, file), 'utf8')
}

function migrations(root: string): string[] {
    return readdirSync(join(root, 'database/migrations')).filter((file) => file.endsWith('_create_api_tokens_table.ts'))
}

/** Runs `mimar test` in the application, as `npm test` does, and resolves with its exit code and output. */
function mimarTest(root: string): Promise<{ code: number | null; output: string }> {
    const env: NodeJS.ProcessEnv = { ...process.env, APP_ENV: 'local', APP_KEY: generateKey() }
    delete env.NODE_TEST_CONTEXT
    const child = spawn(process.execPath, ['--conditions=mimar-source', join(root, 'main.ts'), 'test'], {
        cwd: root,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
    })
    let output = ''
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
        output += chunk
    })
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
        output += chunk
    })
    return new Promise((resolve) => child.once('close', (code) => resolve({ code, output })))
}

describe('install:api', () => {
    test('writes the token files and mounts routes/api.ts; the result passes tsc, Biome and its own tests', async () => {
        const root = skeleton()
        const result = await installApi(root)
        result.assertSuccessful()
        const [migration] = migrations(root)
        assert.ok(migration !== undefined)
        assert.equal(
            result.output,
            [
                'Created app/models/api-token.ts',
                `Created database/migrations/${migration}`,
                'Created app/http/middleware/api-token.ts',
                'Created app/http/handlers/api/tokens.ts',
                'Created app/http/handlers/api/user.ts',
                'Created routes/api.ts',
                'Created tests/feature/api/tokens.test.ts',
                'Created tests/feature/api/user.test.ts',
                'Mounted routes/api.ts under /api in bootstrap/app.ts',
                'Next: npx mimar migrate. POST /api/tokens with an email, a password and a deviceName answers with a token; send it as Authorization: Bearer <token>.',
                '',
            ].join('\n'),
        )
        assert.equal(
            read(root, 'bootstrap/app.ts'),
            bootstrap
                .replace("import web from 'app/routes/web'", "import api from 'app/routes/api'\nimport web from 'app/routes/web'")
                .replace('routing.web(web)', 'routing.web(web).api(api)'),
        )

        const tsc = spawnSync(
            process.execPath,
            [join(framework, 'node_modules', 'typescript', 'bin', 'tsc'), '--noEmit', '-p', join(root, 'tsconfig.json')],
            { encoding: 'utf8' },
        )
        assert.equal(tsc.status, 0, `tsc found errors in the application:\n${tsc.stdout}${tsc.stderr}`)
        const written = ['app/models/api-token.ts', 'app/http', 'routes/api.ts', 'tests/feature', `database/migrations/${migration}`]
        const biome = spawnSync(
            process.execPath,
            [
                join(framework, 'node_modules', '@biomejs', 'biome', 'bin', 'biome'),
                'check',
                `--config-path=${framework}`,
                '--error-on-warnings',
                '--colors=off',
                ...written.map((path) => join(root, path)),
            ],
            { encoding: 'utf8' },
        )
        assert.equal(biome.status, 0, `Biome would change the written files:\n${biome.stdout}${biome.stderr}`)

        const { code, output } = await mimarTest(root)
        assert.equal(code, 0, output)
        assert.match(output, /pass 6/)
        assert.match(output, /fail 0/)
    })

    test("with the starter kits' two-factor columns, the token route asks for a code too; the result passes tsc, Biome and its tests", async () => {
        const root = skeleton({
            'app/models/user.ts': [
                "import { column, Model } from 'mimarjs/model'",
                '',
                "export class User extends Model('users', {",
                '    id: column.id(),',
                '    name: column.string(),',
                '    email: column.string(),',
                '    password: column.password(),',
                '    twoFactorSecret: column.encrypted().nullable(),',
                '    twoFactorRecoveryCodes: column.encrypted<string[]>().nullable(),',
                '    twoFactorConfirmedAt: column.timestamp().nullable(),',
                '    ...column.timestamps(),',
                '}) {}',
                '',
            ].join('\n'),
            'database/migrations/2026_01_01_000001_add_two_factor_columns_to_users_table.ts': [
                "import { defineMigration, schema } from 'mimarjs/schema'",
                '',
                'export default defineMigration(async () => {',
                "    await schema.alter('users', (table) => {",
                "        table.text('two_factor_secret').nullable()",
                "        table.text('two_factor_recovery_codes').nullable()",
                "        table.timestamp('two_factor_confirmed_at').nullable()",
                '    })',
                '})',
                '',
            ].join('\n'),
        })
        const result = await installApi(root)
        result.assertSuccessful()
        assert.match(
            result.output,
            /Users with two-factor authentication on \(app\/models\/user\.ts\) send a code from their authenticator app, or a recoveryCode, as well\.\nNext: /,
        )
        const handler = read(root, 'app/http/handlers/api/tokens.ts')
        assert.match(handler, /twoFactor\.verify\(user\.twoFactorSecret, form\.code \?\? ''\)/)
        assert.match(handler, /twoFactor\.redeemRecoveryCode\(/)

        const tsc = spawnSync(
            process.execPath,
            [join(framework, 'node_modules', 'typescript', 'bin', 'tsc'), '--noEmit', '-p', join(root, 'tsconfig.json')],
            { encoding: 'utf8' },
        )
        assert.equal(tsc.status, 0, `tsc found errors in the application:\n${tsc.stdout}${tsc.stderr}`)
        const biome = spawnSync(
            process.execPath,
            [
                join(framework, 'node_modules', '@biomejs', 'biome', 'bin', 'biome'),
                'check',
                `--config-path=${framework}`,
                '--error-on-warnings',
                '--colors=off',
                ...['app/http', 'tests/feature'].map((path) => join(root, path)),
            ],
            { encoding: 'utf8' },
        )
        assert.equal(biome.status, 0, `Biome would change the written files:\n${biome.stdout}${biome.stderr}`)

        const { code, output } = await mimarTest(root)
        assert.equal(code, 0, output)
        assert.match(output, /pass 9/)
        assert.match(output, /fail 0/)
    })

    test('two-factor columns in a comment, or only some of them, get the handler without the code', async () => {
        const model = (columns: string) =>
            `import { column, Model } from 'mimarjs/model'\n\nexport class User extends Model('users', {\n    id: column.id(),\n${columns}}) {}\n`
        for (const columns of [
            '    // twoFactorSecret: column.encrypted().nullable(),\n    // twoFactorRecoveryCodes: column.encrypted<string[]>().nullable(),\n    // twoFactorConfirmedAt: column.timestamp().nullable(),\n',
            '    twoFactorConfirmedAt: column.timestamp().nullable(),\n',
        ]) {
            const root = skeleton({ 'app/models/user.ts': model(columns) })
            const result = await installApi(root)
            result.assertSuccessful()
            assert.doesNotMatch(result.output, /two-factor/)
            assert.doesNotMatch(read(root, 'app/http/handlers/api/tokens.ts'), /twoFactor/)
            assert.doesNotMatch(read(root, 'tests/feature/api/tokens.test.ts'), /twoFactor/)
        }
    })

    test('run again, it refuses and changes nothing; with --force it replaces the files and keeps the migration', async () => {
        const root = skeleton()
        ;(await installApi(root)).assertSuccessful()
        writeFileSync(join(root, 'routes/api.ts'), '// changed\n')
        const mounted = read(root, 'bootstrap/app.ts')

        ;(await installApi(root))
            .assertExitCode(1)
            .assertErrorOutputContains('install:api has run here before: app/models/api-token.ts, database/migrations/')
            .assertErrorOutputContains('_create_api_tokens_table.ts, app/http/middleware/api-token.ts, ')
            .assertErrorOutputContains('Pass --force to replace the files (the migration is kept).')
        assert.equal(read(root, 'routes/api.ts'), '// changed\n')

        const forced = await installApi(root, ' --force')
        forced.assertSuccessful()
        assert.doesNotMatch(forced.output, /migrations|Mounted/)
        assert.match(read(root, 'routes/api.ts'), /route\.post\('\/tokens', tokens\.store\)/)
        assert.equal(migrations(root).length, 1)
        assert.equal(read(root, 'bootstrap/app.ts'), mounted)
    })

    test('when bootstrap/app.ts reads otherwise it prints the lines to add; without tests/setup.ts it writes no tests', async () => {
        const custom = bootstrap.replace('import web from', 'import webRoutes from').replace('routing.web(web)', 'routing.web(webRoutes)')
        const root = skeleton({ 'bootstrap/app.ts': custom, 'tests/setup.ts': null })
        const result = await installApi(root)
        result.assertSuccessful()
        assert.match(
            result.output,
            /Mount routes\/api\.ts in bootstrap\/app\.ts:\n\n {4}import api from 'app\/routes\/api'\n {4}routing\.web\(web\)\.api\(api\)\n\n/,
        )
        assert.match(result.output, /No tests written: they use tests\/setup\.ts and the users factory in database\/factories\/user\.ts\./)
        assert.equal(read(root, 'bootstrap/app.ts'), custom)
        assert.equal(existsSync(join(root, 'tests/feature')), false)
    })

    test("keeps bootstrap/app.ts's line endings", async () => {
        const root = skeleton({ 'bootstrap/app.ts': bootstrap.replaceAll('\n', '\r\n') })
        ;(await installApi(root)).assertSuccessful()
        const text = read(root, 'bootstrap/app.ts')
        assert.match(text, /import api from 'app\/routes\/api'\r\nimport web from 'app\/routes\/web'\r\n/)
        assert.doesNotMatch(text.replaceAll('\r\n', ''), /\n/)
    })

    test('without app/models/user.ts it refuses and writes nothing', async () => {
        const root = skeleton({ 'app/models/user.ts': null, 'database/factories/user.ts': null })
        ;(await installApi(root))
            .assertExitCode(1)
            .assertErrorOutputContains('install:api gives tokens to the users of app/models/user.ts, which this application does not have.')
        assert.equal(existsSync(join(root, 'routes/api.ts')), false)
        assert.deepEqual(migrations(root), [])
    })
})
