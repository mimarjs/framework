// The table of settings `config:show` and `config:publish` describe the framework's sections with: checked against
// what frameworkConfig() builds and reads, so a setting or variable added there and not here fails, and so does a
// default read from the environment that depends on another variable without saying so in words.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
    checkingVariables,
    formatDuration,
    frameworkConfig,
    publishedConfig,
    sectionDefaults,
    sectionDescription,
    sectionDescriptions,
    settingEntries,
    settingVariables,
} from '../../src/config/index.ts'
import { createEnv, type Env, type EnvValues } from '../../src/env/index.ts'

/** An Env over `values` that records every variable read through it. */
function recording(values: EnvValues, read: Set<string>): Env {
    const inner = createEnv(values)
    return new Proxy(inner, {
        get(target, property) {
            const value = Reflect.get(target, property) as unknown
            if (typeof value !== 'function') return value
            return (key: unknown, ...rest: unknown[]) => {
                if (typeof key === 'string') read.add(key)
                return (value as (...args: unknown[]) => unknown).call(target, key, ...rest)
            }
        },
    })
}

/** Environments that between them make frameworkConfig() read every variable and build every setting. */
const environments: readonly EnvValues[] = [
    {},
    { APP_ENV: 'local', REVERB_APP_ID: 'app', LOG_CHANNEL: 'stderr,daily' },
    { APP_DEBUG: 'true' },
    { APP_ENV: 'testing', REDIS_URL: 'redis://127.0.0.1:6379/2', DB_SSL: 'require', REVERB_APP_MAX_CONNECTIONS: '10' },
]

describe('the settings of the framework sections', () => {
    test('every framework section is described, once', () => {
        const names = sectionDescriptions.map((section) => section.name)
        assert.deepEqual([...names].sort(), Object.keys(frameworkConfig(createEnv({})).config).sort())
        assert.equal(new Set(names).size, names.length)
    })

    test('each section lists exactly the settings frameworkConfig() builds', () => {
        const built = frameworkConfig(createEnv({ REVERB_APP_ID: 'app' })).config
        for (const section of sectionDescriptions) {
            const keys = section.settings.map((row) => row[0])
            assert.equal(new Set(keys).size, keys.length, `${section.name} lists a setting twice`)
            const paths = settingEntries(built[section.name], section.settings).map(([path]) => path)
            assert.deepEqual([...paths].sort(), [...keys].sort(), `the settings of ${section.name}`)
        }
    })

    test('the variables listed are the variables frameworkConfig() reads', () => {
        const read = new Set<string>()
        for (const values of environments) frameworkConfig(recording(values, read))
        const listed = sectionDescriptions.flatMap((section) => section.settings.flatMap(settingVariables))
        const patterns = listed
            .filter((name) => name.includes('<'))
            .map((name) => new RegExp(`^${name.replace(/<[A-Z]+>/g, '[A-Z0-9_]+')}$`))
        const known = (name: string) =>
            listed.includes(name) || checkingVariables.includes(name) || patterns.some((pattern) => pattern.test(name))
        assert.deepEqual(
            [...read].filter((name) => !known(name)),
            [],
            'variables frameworkConfig() reads that no setting lists',
        )
        const unread = [...listed, ...checkingVariables].filter(
            (name) => !(name.includes('<') ? [...read].some((one) => patterns.some((pattern) => pattern.test(one))) : read.has(name)),
        )
        assert.deepEqual(unread, [], 'variables listed that frameworkConfig() never reads')
    })

    test('a default given as a value depends on no other variable; one that does is described in words', () => {
        const probes: readonly EnvValues[] = [
            { APP_ENV: 'local' },
            { APP_ENV: 'testing' },
            { APP_NAME: 'Shop', APP_URL: 'https://shop.test' },
            { DATABASE_URL: 'postgres://shop:secret@db.internal/shop' },
        ]
        for (const section of sectionDescriptions) {
            const values = (env: EnvValues) =>
                new Map(
                    settingEntries(
                        frameworkConfig(createEnv({ ...section.defaultsEnv, ...env })).config[section.name],
                        section.settings,
                    ).map(([path, value]) => [path, JSON.stringify(value)]),
                )
            const base = values({})
            for (const probe of probes) {
                const probed = values(probe)
                for (const row of section.settings) {
                    if (row[2] !== undefined || settingVariables(row).some((name) => Object.hasOwn(probe, name))) continue
                    assert.equal(
                        probed.get(row[0]),
                        base.get(row[0]),
                        `${section.name}.${row[0]} changes with ${Object.keys(probe).join(', ')}`,
                    )
                }
            }
        }
    })

    test('defaults read from frameworkConfig() are written as a person would', () => {
        const defaults = (name: string) => new Map(sectionDefaults(sectionDescription(name)!).map((row) => [row.key, row.default]))
        assert.equal(defaults('server').get('shutdownTimeout'), '20 seconds')
        assert.equal(defaults('server').get('trustedProxies'), 'none')
        assert.equal(defaults('session').get('lifetime'), '2 hours')
        assert.equal(defaults('auth').get('rememberLifetime'), '400 days')
        assert.equal(defaults('database').get('connections.default.url'), 'unset')
        assert.equal(defaults('log').get('channels'), 'stderr')
        assert.equal(defaults('mail').get('mailers.failover.mailers'), 'smtp, log')
        assert.equal(defaults('reverb').get('apps[0].pingInterval'), '1 minute')
        assert.equal(defaults('reverb').get('apps[0].id'), 'unset: no application is served')
        assert.equal(formatDuration(Temporal.Duration.from({ milliseconds: 1500 })), '1500 milliseconds')
        assert.equal(formatDuration(Temporal.Duration.from({ seconds: 0 })), '0 seconds')
    })
})

describe('publishedConfig()', () => {
    test('opens with the section, its settings, variables and defaults, and changes nothing', () => {
        const text = publishedConfig(sectionDescription('database')!)
        const lines = text.split('\n')
        assert.equal(lines[0], "import { defineConfig } from 'mimarjs'")
        assert.match(lines[2]!, /^\/\/ The database connections, and the one used when none is named\. /)
        assert.ok(lines.includes("// connections.default.driver            DB_CONNECTION         sqlite, or DATABASE_URL's scheme"))
        assert.ok(lines.includes('// connections.default.poolTimeout       DB_POOL_TIMEOUT       10 seconds'))
        assert.ok(lines.includes('// default                               —                     default'))
        assert.deepEqual(lines.slice(lines.indexOf("export default defineConfig('database', (database, env) => {")), [
            "export default defineConfig('database', (database, env) => {",
            "    // A second connection, used with db.connection('analytics'):",
            "    // database.connections.analytics = { url: env.required('ANALYTICS_DATABASE_URL') }",
            '})',
            '',
        ])
    })

    test('every file is comments around one function whose body is comments, in lines Biome keeps', () => {
        for (const section of sectionDescriptions) {
            const lines = publishedConfig(section).split('\n')
            const start = lines.indexOf(`export default defineConfig('${section.name}', (${section.name}, env) => {`)
            const end = lines.indexOf('})', start)
            assert.ok(start > 0 && end > start, `${section.name} has its function`)
            assert.ok(
                lines.slice(1, start).every((line) => line === '' || line.startsWith('//')),
                `${section.name}: only comments before the function`,
            )
            assert.ok(
                lines.slice(start + 1, end).every((line) => line.startsWith('    // ')),
                `${section.name}: only comments in the function`,
            )
            assert.ok(
                lines.every((line) => line.length <= 140 && line === line.trimEnd()),
                `${section.name}: no line is longer than 140 characters or ends in a space`,
            )
        }
    })

    test("config/services.ts keeps the application's own services section after the change", () => {
        const text = publishedConfig(sectionDescription('services')!)
        assert.ok(
            text.endsWith("export const services = defineConfig((_env) => ({\n    // stripe: { key: env.required('STRIPE_KEY') },\n}))\n"),
        )
        assert.ok(!publishedConfig(sectionDescription('mail')!).includes('export const'))
    })

    test('a long default is wrapped, and each of several variables is on a line of its own', () => {
        const tracing = publishedConfig(sectionDescription('tracing')!).split('\n')
        const endpoint = tracing.findIndex((line) => line.startsWith('// endpoint'))
        assert.match(tracing[endpoint]!, /^\/\/ endpoint {5}OTEL_EXPORTER_OTLP_TRACES_ENDPOINT {2}unset: no spans are exported$/)
        assert.match(tracing[endpoint + 1]!, /^\/\/ {14}OTEL_EXPORTER_OTLP_ENDPOINT$/)
        const log = publishedConfig(sectionDescription('log')!).split('\n')
        const redact = log.findIndex((line) => line.startsWith('// redact'))
        assert.ok(log[redact + 1]!.trim().endsWith('keys in LOG_REDACT'))
    })
})
