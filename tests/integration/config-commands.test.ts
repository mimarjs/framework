// `config:show` prints a section's values with their variables and hides secrets; `config:publish` writes a framework
// section's file, which sets each setting from its variable and default. The last test publishes every section into a
// new application: the files pass tsc and Biome, their examples type-check once uncommented, and booting with them
// changes no setting.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, describe, test } from 'node:test'
import { Application } from 'mimarjs'
import { createTestApp, type TestApplication } from 'mimarjs/testing'
import { publishedConfig, sectionDescriptions } from '../../src/config/index.ts'
import { setup } from '../fixtures/app/bootstrap.ts'

const framework = join(import.meta.dirname, '..', '..')
const roots: string[] = []

after(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true })
})

/** A new application folder with a config folder, the framework linked in, and the starter's tsconfig and Biome settings. */
function skeleton(files: Record<string, string> = {}): string {
    const root = mkdtempSync(join(tmpdir(), 'mimar-config-'))
    roots.push(root)
    const all: Record<string, string> = {
        'package.json': JSON.stringify({ name: 'app', private: true, type: 'module', exports: { './config/*': './config/*.ts' } }, null, 4),
        'tsconfig.json': JSON.stringify(
            {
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
                include: ['config', 'examples'],
            },
            null,
            4,
        ),
        // The starter's: its formatter and the recommended rules.
        'biome.json': JSON.stringify(
            {
                formatter: { enabled: true, indentStyle: 'space', indentWidth: 4, lineWidth: 140 },
                javascript: {
                    formatter: { quoteStyle: 'single', semicolons: 'asNeeded', trailingCommas: 'all', arrowParentheses: 'always' },
                },
                linter: {
                    enabled: true,
                    rules: { preset: 'recommended', style: { noDefaultExport: 'off', useImportType: 'error', noNonNullAssertion: 'off' } },
                },
            },
            null,
            4,
        ),
        ...files,
    }
    for (const [file, text] of Object.entries(all)) {
        mkdirSync(dirname(join(root, file)), { recursive: true })
        writeFileSync(join(root, file), text)
    }
    mkdirSync(join(root, 'node_modules'))
    symlinkSync(framework, join(root, 'node_modules', 'mimarjs'), 'junction')
    // DATABASE_URL names PostgreSQL, whose driver boot looks for; nothing connects.
    symlinkSync(join(framework, 'node_modules', 'pg'), join(root, 'node_modules', 'pg'), 'junction')
    return root
}

const env = {
    LOG_CHANNEL: 'null',
    APP_NAME: 'Shop',
    APP_KEY: 'base64:c2hvcC1rZXktc2hvcC1rZXktc2hvcC1rZXktc2hvcCE=',
    DATABASE_URL: 'postgres://shop:p%40ss@db.internal:5432/shop?sslmode=require&token=tok3n',
    REDIS_URL: 'redis://:redis-secret@cache.internal:6379/0',
    OTEL_EXPORTER_OTLP_HEADERS: 'authorization=Bearer%20s3cr3t,x-team=shop',
    GITHUB_CLIENT_ID: 'github-id',
    GITHUB_CLIENT_SECRET: 'github-secret',
    MAIL_URL: 'smtp://smtp-user@smtp.example.com:587',
}

async function boot(root: string, values: Record<string, string> = env, options: { config?: false } = {}): Promise<TestApplication> {
    const builder = Application.configure({ basePath: root })
    return createTestApp((options.config === false ? builder.withDiscovery({ config: false }) : builder).create(), { env: values })
}

async function within(root: string, work: (app: TestApplication) => Promise<void>, values?: Record<string, string>) {
    const app = await boot(root, values)
    try {
        await work(app)
    } finally {
        await app.app.close()
    }
}

/** The data rows of a table the command printed: each row's cells, split on two spaces or more. */
function rows(output: string): string[][] {
    return output
        .split('\n')
        .slice(2)
        .filter((line) => line.trim() !== '')
        .map((line) => line.trim().split(/ {2,}/))
}

describe('config:show', () => {
    test('prints a framework section with the variable each value comes from', async () => {
        await within(skeleton(), async (app) => {
            const result = await app.command('config:show app')
            result.assertSuccessful()
            const table = rows(result.output)
            assert.match(result.output.split('\n')[0]!, /^ {2}app +Value +Variable$/)
            assert.deepEqual(table[0], ['name', 'Shop', 'APP_NAME'])
            assert.deepEqual(
                table.find((row) => row[0] === 'key'),
                ['key', '[hidden]', 'APP_KEY'],
            )
            assert.deepEqual(
                table.find((row) => row[0] === 'previousKeys'),
                ['previousKeys', '[]', 'APP_PREVIOUS_KEYS'],
            )
            assert.deepEqual(
                table.find((row) => row[0] === 'assetUrl'),
                ['assetUrl', 'null', 'ASSET_URL'],
            )
            const server = rows((await app.command('config:show server')).output)
            assert.deepEqual(
                server.find((row) => row[0] === 'shutdownTimeout'),
                ['shutdownTimeout', '20 seconds', 'SERVER_SHUTDOWN_TIMEOUT'],
            )
        })
    })

    test('hides passwords, keys, client secrets, header values and the credentials in URLs, and shows that unset ones are unset', async () => {
        await within(skeleton(), async (app) => {
            const database = rows((await app.command('config:show database')).output)
            assert.deepEqual(
                database.find((row) => row[0] === 'connections.default.url'),
                ['connections.default.url', 'postgres://shop:****@db.internal:5432/shop?sslmode=require&token=****', 'DATABASE_URL'],
            )
            assert.deepEqual(
                database.find((row) => row[0] === 'connections.default.password'),
                ['connections.default.password', 'undefined', 'DB_PASSWORD'],
            )
            const redis = rows((await app.command('config:show redis')).output)
            assert.deepEqual(
                redis.find((row) => row[0] === 'connections.default.url'),
                ['connections.default.url', 'redis://:****@cache.internal:6379/0', 'REDIS_URL'],
            )
            const mail = rows((await app.command('config:show mail')).output)
            assert.deepEqual(
                mail.find((row) => row[0] === 'mailers.smtp.url'),
                ['mailers.smtp.url', 'smtp://****@smtp.example.com:587', 'MAIL_URL'],
            )
            const tracing = rows((await app.command('config:show tracing')).output)
            assert.deepEqual(
                tracing.find((row) => row[0] === 'headers'),
                [
                    'headers',
                    '{"authorization":"[hidden]","x-team":"[hidden]"}',
                    'OTEL_EXPORTER_OTLP_TRACES_HEADERS, OTEL_EXPORTER_OTLP_HEADERS',
                ],
            )
            const services = rows((await app.command('config:show services')).output)
            assert.deepEqual(services[0], ['github.clientId', 'github-id', 'GITHUB_CLIENT_ID'])
            assert.deepEqual(services[1], ['github.clientSecret', '[hidden]', 'GITHUB_CLIENT_SECRET'])
            assert.deepEqual(services[3], ['google.clientId', 'null', 'GOOGLE_CLIENT_ID'])
            const output = [database, redis, mail, tracing, services].flat(2).join(' ')
            for (const secret of ['p%40ss', 'tok3n', 'redis-secret', 'smtp-user', 's3cr3t', 'github-secret']) {
                assert.ok(!output.includes(secret), `${secret} is shown`)
            }
        })
    })

    test('--json writes each source of the section with its values, secrets hidden, and its variables', async () => {
        await within(skeleton(), async (app) => {
            const result = await app.command('config:show session --json')
            result.assertSuccessful()
            const [block, ...rest] = JSON.parse(result.output) as Record<string, unknown>[]
            assert.equal(rest.length, 0)
            assert.equal(block!.section, 'session')
            assert.equal(block!.source, 'framework')
            const values = block!.values as Record<string, unknown>
            assert.equal(values.driver, 'memory')
            assert.equal(values.lifetime, 'PT2H')
            assert.equal(values.cookie, 'shop-session')
            assert.deepEqual((block!.variables as Record<string, string[]>).lifetime, ['SESSION_LIFETIME'])
            assert.equal((block!.variables as Record<string, string[]>).files, undefined)
            const app2 = JSON.parse((await app.command('config:show app --json')).output) as { values: { key: string } }[]
            assert.equal(app2[0]!.values.key, '[hidden]')
        })
    })

    test("prints a section of the application's own config folder, and both when it shares a framework section's name", async () => {
        const root = skeleton({
            'config/services.ts': publishedConfig('services').replace(
                "    // stripe: { key: env.required('STRIPE_KEY') },",
                "    stripe: { key: _env.string('STRIPE_KEY', ''), timeout: _env.duration('STRIPE_TIMEOUT', '10s') },",
            ),
            'config/billing.ts':
                "import { defineConfig } from 'mimarjs'\n\nexport default defineConfig((env) => ({ plan: env.string('PLAN', 'pro'), apiKey: 'sk_live_123' }))\n",
            'config/empty.ts': "import { defineConfig } from 'mimarjs'\n\nexport const empty = defineConfig(() => ({}))\n",
        })
        await within(
            root,
            async (app) => {
                const result = await app.command('config:show services')
                result.assertSuccessful()
                const [framework, own] = result.output.split('\n\n')
                assert.match(framework!, /^ {2}services +Value +Variable\n/)
                assert.equal(
                    own,
                    [
                        '  services (config/services.ts)  Value',
                        '  ─────────────────────────────  ──────────',
                        '  stripe.key                     [hidden]',
                        '  stripe.timeout                 10 seconds',
                        '',
                    ].join('\n'),
                )
                const json = JSON.parse((await app.command('config:show services --json')).output) as Record<string, unknown>[]
                assert.deepEqual(
                    json.map((block) => block.source),
                    ['framework', 'config/services.ts'],
                )
                assert.deepEqual(json[1], {
                    section: 'services',
                    source: 'config/services.ts',
                    values: { stripe: { key: '[hidden]', timeout: 'PT10S' } },
                })
                const billing = rows((await app.command('config:show billing')).output)
                assert.deepEqual(billing, [
                    ['plan', 'pro'],
                    ['apiKey', '[hidden]'],
                ])
                const empty = await app.command('config:show empty')
                assert.deepEqual(rows(empty.output), [['(no settings)']])
            },
            { ...env, STRIPE_KEY: 'sk_test_1' },
        )
    })

    test("an unknown section is an error that lists the sections, with Laravel's name explained", async () => {
        const app = await createTestApp(setup.create(), { env: { LOG_CHANNEL: 'null' } })
        try {
            const result = await app.command('config:show payments')
            result.assertExitCode(1)
            assert.equal(
                result.errorOutput,
                'ERROR There is no configuration section "payments". The framework\'s sections are app, auth, broadcasting, cache, database, feature, hash, inertia, log, mail, queue, redis, reverb, server, services, session, storage, tracing, vite and workflow; the application\'s are services.\n',
            )
            const laravel = await app.command('config:show filesystems')
            laravel.assertExitCode(1).assertErrorOutputContains('"filesystems". Laravel\'s filesystems section is storage in Mimar.')
        } finally {
            await app.app.close()
        }
    })
})

/**
 * A published file with its examples uncommented: in the function, the comment lines after one that ends with ":", up
 * to the next line that is not a comment.
 */
function withExamples(text: string): string {
    let inFunction = false
    let inExample = false
    return text
        .split('\n')
        .map((line) => {
            if (line.startsWith('export default defineConfig(')) inFunction = true
            const comment = /^(\s*)\/\/ ?(.*)$/.exec(line)
            if (!inFunction || comment === null) {
                inExample = false
                return line
            }
            if (inExample) return `${comment[1]}${comment[2]}`
            inExample = comment[2]!.endsWith(':')
            return line
        })
        .join('\n')
}

describe('config:publish', () => {
    test('writes config/<section>.ts, refuses to replace it, and replaces it with --force', async () => {
        const root = skeleton()
        await within(root, async (app) => {
            const result = await app.command('config:publish database')
            result.assertSuccessful()
            assert.equal(result.output, 'Created config/database.ts\n')
            assert.equal(readFileSync(join(root, 'config/database.ts'), 'utf8'), publishedConfig('database'))
            writeFileSync(join(root, 'config/database.ts'), '// edited\n')
            const again = await app.command('config:publish database')
            again.assertExitCode(1)
            assert.equal(again.errorOutput, 'ERROR config/database.ts already exists. Pass --force to replace it.\n')
            assert.equal(readFileSync(join(root, 'config/database.ts'), 'utf8'), '// edited\n')
            const forced = await app.command('config:publish database --force')
            forced.assertSuccessful()
            assert.equal(forced.output, 'Replaced config/database.ts\n')
            assert.equal(readFileSync(join(root, 'config/database.ts'), 'utf8'), publishedConfig('database'))
        })
    })

    test('--all writes every framework section and keeps the files that exist', async () => {
        const root = skeleton({ 'config/mail.ts': '// mine\n' })
        await within(root, async (app) => {
            const result = await app.command('config:publish --all')
            result.assertSuccessful()
            assert.ok(result.output.includes('Kept config/mail.ts, which exists. Pass --force to replace it.\n'))
            assert.ok(result.output.startsWith('Created config/app.ts\nCreated config/auth.ts\n'))
            assert.equal(readFileSync(join(root, 'config/mail.ts'), 'utf8'), '// mine\n')
            assert.deepEqual(readdirSync(join(root, 'config')).sort(), sectionDescriptions.map((section) => `${section.name}.ts`).sort())
        })
    })

    test('a missing, doubled or unknown section is an error that lists the sections', async () => {
        const root = skeleton()
        await within(root, async (app) => {
            const sections =
                'app, auth, broadcasting, cache, database, feature, hash, inertia, log, mail, queue, redis, reverb, server, services, session, storage, tracing, vite and workflow'
            const none = await app.command('config:publish')
            none.assertExitCode(1)
            assert.equal(none.errorOutput, `ERROR Name one section, or pass --all for every one. The sections are ${sections}.\n`)
            ;(await app.command('config:publish app --all')).assertExitCode(1).assertErrorOutputContains('Name one section, or pass --all')
            const unknown = await app.command('config:publish logging')
            unknown.assertExitCode(1)
            assert.equal(
                unknown.errorOutput,
                `ERROR There is no framework section "logging". Laravel's logging section is log in Mimar. The sections are ${sections}.\n`,
            )
            assert.equal(existsSync(join(root, 'config')), false)
        })
    })

    test('refuses when the application reads no config folder', async () => {
        const app = await boot(skeleton(), env, { config: false })
        try {
            const result = await app.command('config:publish app')
            result.assertExitCode(1)
            assert.equal(
                result.errorOutput,
                'ERROR This application does not read a config folder (its discovery of config files is off), so a published file would change nothing.\n',
            )
        } finally {
            await app.app.close()
        }
    })

    test('the published files pass tsc and Biome, their examples type-check once uncommented, and they change no setting', async () => {
        const root = skeleton()
        const values = { ...env, APP_ENV: 'local', REVERB_APP_ID: 'app', SESSION_LIFETIME: '3 hours' }
        await within(
            root,
            async (app) => {
                ;(await app.command('config:publish --all')).assertSuccessful()
            },
            values,
        )
        // Each file with its examples uncommented, in a file of its own outside the config folder.
        mkdirSync(join(root, 'examples'))
        const examples: string[] = []
        for (const section of sectionDescriptions) {
            const text = readFileSync(join(root, 'config', `${section.name}.ts`), 'utf8')
            const uncommented = withExamples(text)
            if (uncommented !== text) examples.push(section.name)
            writeFileSync(join(root, 'examples', `${section.name}.ts`), uncommented)
        }
        assert.deepEqual(examples, ['database', 'storage', 'mail', 'services', 'redis', 'tracing'])
        const tsc = spawnSync(
            process.execPath,
            [join(framework, 'node_modules', 'typescript', 'bin', 'tsc'), '--noEmit', '-p', join(root, 'tsconfig.json')],
            { encoding: 'utf8' },
        )
        assert.equal(tsc.status, 0, `tsc found errors in the published files:\n${tsc.stdout}${tsc.stderr}`)
        const biome = spawnSync(
            process.execPath,
            [
                join(framework, 'node_modules', '@biomejs', 'biome', 'bin', 'biome'),
                'check',
                `--config-path=${root}`,
                '--error-on-warnings',
                '--colors=off',
                join(root, 'config'),
            ],
            { encoding: 'utf8' },
        )
        assert.equal(biome.status, 0, `Biome would change the published files:\n${biome.stdout}${biome.stderr}`)

        const published = await boot(root, values)
        const bare = await boot(root, values, { config: false })
        try {
            assert.deepEqual(published.app.startupProblems, [])
            assert.deepEqual(JSON.parse(JSON.stringify(published.app.config)), JSON.parse(JSON.stringify(bare.app.config)))
            assert.equal(published.app.config.session.lifetime.toString(), 'PT3H')
            assert.equal(published.app.configFiles.length, sectionDescriptions.length)
        } finally {
            await published.app.close()
            await bare.app.close()
        }
    })
})
