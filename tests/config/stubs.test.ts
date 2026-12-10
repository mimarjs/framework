// The files in stubs/config, which `mimar config:publish` copies into an application, as Laravel's config files: each
// sets every setting of its section from the variable and default frameworkConfig() uses, so it builds the same values
// in every environment. A setting it leaves to the framework names its variables in a comment.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, test } from 'node:test'
import {
    type Config,
    type ConfigChange,
    frameworkConfig,
    isConfigChange,
    isConfigSection,
    publishedConfig,
    sectionDescriptions,
    settingVariables,
} from '../../src/config/index.ts'
import { createEnv, type Env, type EnvValues } from '../../src/env/index.ts'

const stubs = join(import.meta.dirname, '..', '..', 'stubs', 'config')

async function stub(name: keyof Config): Promise<Record<string, unknown>> {
    return (await import(pathToFileURL(join(stubs, `${name}.ts`)).href)) as Record<string, unknown>
}

async function change(name: keyof Config): Promise<ConfigChange> {
    const value = (await stub(name)).default
    assert.ok(isConfigChange(value) && value.section === name, `stubs/config/${name}.ts exports a change to ${name} by default`)
    return value
}

/** A section as plain data, durations as their ISO text, to compare two builds. */
function plain(value: unknown): unknown {
    return JSON.parse(JSON.stringify(value))
}

/** The section frameworkConfig() builds from `values`, and the same section once the file has changed it. */
async function built(name: keyof Config, values: EnvValues): Promise<{ framework: unknown; file: unknown }> {
    const env = createEnv(values)
    const draft = frameworkConfig(env).config[name]
    ;(await change(name)).change(draft as never, env)
    return { framework: plain(frameworkConfig(createEnv(values)).config[name]), file: plain(draft) }
}

type Read = { method: string; args: unknown[] }

/** An Env over `values` that records how each variable is read. */
function recording(values: EnvValues, reads: Map<string, Read[]>): Env {
    const inner = createEnv(values)
    return new Proxy(inner, {
        get(target, property) {
            const value = Reflect.get(target, property) as unknown
            if (typeof value !== 'function') return value
            return (key: unknown, ...args: unknown[]) => {
                if (typeof key === 'string') reads.set(key, [...(reads.get(key) ?? []), { method: String(property), args }])
                return (value as (...args: unknown[]) => unknown).call(target, key, ...args)
            }
        },
    })
}

/** A value for a variable that its reader accepts and that differs from its default. */
function sample(key: string, reads: readonly Read[]): string {
    const typed = reads.find((read) => read.method !== 'string' && read.method !== 'has') ?? reads.find((read) => read.method === 'string')
    switch (typed?.method) {
        case 'number':
            return '7'
        case 'boolean':
            return typed.args[0] === true ? 'false' : 'true'
        case 'enum':
            return (typed.args[0] as string[]).find((value) => value !== typed.args[1])!
        case 'duration':
            return '7s'
        case 'bytes':
            return '7kb'
        case 'list':
            return 'first,second'
        case 'url':
            return 'https://sample.example'
        case 'string':
            return `sample-${key.toLowerCase().replaceAll('_', '-')}`
        default:
            return '1'
    }
}

/**
 * Every variable frameworkConfig() reads, set to a value its reader accepts and that is not its default. Some variables
 * are read only once another is set (DB_SSL's value once it is present, REVERB_APP_ID's application), so it is read
 * again until no new one turns up.
 */
function everyVariableSet(): EnvValues {
    let values: Record<string, string> = {}
    for (let round = 0; round < 4; round++) {
        const reads = new Map<string, Read[]>()
        frameworkConfig(recording(values, reads))
        values = Object.fromEntries([...reads].map(([key, read]) => [key, sample(key, read)]))
    }
    // Values a person would set, where the sample would be refused: the server's processes and the share of traces kept.
    return { ...values, SERVER_WORKERS: '3', OTEL_TRACES_SAMPLER_ARG: '0.5' }
}

const environments: readonly EnvValues[] = [
    {},
    { APP_ENV: 'local' },
    { APP_ENV: 'testing' },
    { APP_ENV: 'production', APP_DEBUG: 'true', APP_DEBUG_FORCE: 'true' },
    { APP_NAME: 'My Shop', APP_URL: 'https://shop.example/' },
    { APP_NAME: '!!!', APP_URL: 'not a URL', REVERB_APP_ID: 'app' },
    { DATABASE_URL: 'postgres://shop@db.internal/shop' },
    { DB_CONNECTION: 'mysql', APP_ENV: 'testing' },
    { REDIS_URL: 'redis://127.0.0.1:6379/2', LOG_CHANNEL: 'stderr,daily', LOG_DAILY_LEVEL: 'error' },
    { SERVER_WORKERS: 'auto', OTEL_EXPORTER_OTLP_ENDPOINT: 'http://collector:4318' },
    everyVariableSet(),
]

/** A proxy over a section that records the path of every setting assigned through it. */
function assignments(target: object, assigned: Set<string>, path = ''): object {
    return new Proxy(target, {
        get(inner, key, receiver) {
            const value = Reflect.get(inner, key, receiver) as unknown
            if (typeof key !== 'string' || value === null || typeof value !== 'object' || value instanceof Temporal.Duration) return value
            return assignments(value, assigned, path === '' ? key : `${path}.${key}`)
        },
        set(inner, key, value, receiver) {
            if (typeof key === 'string') assigned.add(path === '' ? key : `${path}.${key}`)
            return Reflect.set(inner, key, value, receiver)
        },
    })
}

describe('the files config:publish copies', () => {
    test('there is one for each framework section, and publishedConfig() returns it', () => {
        assert.deepEqual(readdirSync(stubs).sort(), sectionDescriptions.map((section) => `${section.name}.ts`).sort())
        for (const section of sectionDescriptions) {
            assert.equal(publishedConfig(section.name), readFileSync(join(stubs, `${section.name}.ts`), 'utf8'))
        }
    })

    test('each opens with what it holds and how to see the values in use, then changes its section', () => {
        for (const { name } of sectionDescriptions) {
            const lines = publishedConfig(name).split('\n')
            const imports = lines.findIndex((line) => !line.startsWith('import '))
            assert.ok(imports > 0 && lines[imports] === '', `${name}: imports, then a blank line`)
            assert.ok(lines.slice(0, imports).includes("import { defineConfig } from 'mimarjs'"), `${name} imports defineConfig`)
            const start = lines.indexOf(`export default defineConfig('${name}', (${name}, env) => {`)
            assert.ok(start > imports + 1, `${name} changes its section with defineConfig()`)
            const header = lines.slice(imports + 1, start)
            assert.ok(
                header.every((line) => line.startsWith('//')),
                `${name}: only comments before the function`,
            )
            assert.ok(header.join(' ').includes(`\`npx mimar config:show ${name}\` prints the values in use`), `${name} names config:show`)
            assert.ok(header.join(' ').includes("a setting this file leaves out keeps the framework's value"), `${name}'s header`)
            for (const line of lines) {
                assert.ok(line === line.trimEnd() && line.length <= 140, `${name}: "${line}" is too long or ends in a space`)
                if (line.trimStart().startsWith('//')) assert.ok(line.length <= 118, `${name}: the comment "${line}" is too long`)
            }
        }
    })

    test('each builds what frameworkConfig() builds, whatever is set', async () => {
        for (const { name } of sectionDescriptions) {
            for (const values of environments) {
                const { framework, file } = await built(name, values)
                assert.deepEqual(file, framework, `stubs/config/${name}.ts with ${JSON.stringify(values).slice(0, 200)}`)
            }
        }
    })

    test('each sets every setting, or names its variables in a comment and leaves it to the framework', async () => {
        for (const section of sectionDescriptions) {
            const assigned = new Set<string>()
            const env = createEnv({ REVERB_APP_ID: 'app' })
            ;(await change(section.name)).change(assignments(frameworkConfig(env).config[section.name], assigned) as never, env)
            const text = publishedConfig(section.name)
            for (const row of section.settings) {
                const [path] = row
                const set = [...assigned].some((one) => path === one || path.startsWith(`${one}.`) || path.startsWith(`${one}[`))
                if (set) continue
                const variables = settingVariables(row)
                assert.ok(
                    variables.length > 0 && variables.every((variable) => text.includes(variable)),
                    `stubs/config/${section.name}.ts neither sets ${path} nor names ${variables.join(', ') || 'a variable'}`,
                )
            }
        }
    })

    test('each keeps the connections, disks, mailers and clients a package added before it', async () => {
        for (const { name } of sectionDescriptions) {
            const env = createEnv({ REVERB_APP_ID: 'app' })
            const draft = frameworkConfig(env).config[name] as unknown as Record<string, unknown>
            // Every object of named entries (database.connections, mail.mailers, the services section itself) gets one more,
            // and is looked up again by its path once the file has run.
            const maps: string[][] = []
            const walk = (value: unknown, path: string[]) => {
                if (value === null || typeof value !== 'object' || Array.isArray(value) || value instanceof Temporal.Duration) return
                const entries = Object.entries(value)
                if (
                    entries.length > 0 &&
                    entries.every(([, entry]) => entry !== null && typeof entry === 'object' && !Array.isArray(entry))
                ) {
                    maps.push(path)
                }
                for (const [key, entry] of entries) walk(entry, [...path, key])
            }
            walk(draft, [])
            const at = (path: string[]) =>
                path.reduce<Record<string, unknown>>((value, key) => value[key] as Record<string, unknown>, draft)
            for (const path of maps) at(path).fromPackage = { driver: 'package' }
            ;(await change(name)).change(draft as never, env)
            for (const path of maps) {
                assert.deepEqual(
                    at(path).fromPackage,
                    { driver: 'package' },
                    `stubs/config/${name}.ts drops what a package added to ${[name, ...path].join('.')}`,
                )
            }
        }
    })

    test("config/services.ts also defines the application's own services section", async () => {
        const services = await stub('services')
        assert.ok(isConfigSection(services.services))
        assert.deepEqual(Object.keys(services).sort(), ['default', 'services'])
        for (const { name } of sectionDescriptions.filter((section) => section.name !== 'services')) {
            assert.deepEqual(Object.keys(await stub(name)), ['default'], `${name} exports only its change`)
        }
    })
})
