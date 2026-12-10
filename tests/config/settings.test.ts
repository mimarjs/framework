// The table of settings `config:show` describes the framework's sections with: checked against what frameworkConfig()
// builds and reads, so a setting or variable added there and not here fails.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
    checkingVariables,
    formatDuration,
    frameworkConfig,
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

    test('a duration is written in its largest whole unit', () => {
        assert.equal(formatDuration(Temporal.Duration.from({ seconds: 20 })), '20 seconds')
        assert.equal(formatDuration(Temporal.Duration.from({ minutes: 120 })), '2 hours')
        assert.equal(formatDuration(Temporal.Duration.from({ days: 1 })), '1 day')
        assert.equal(formatDuration(Temporal.Duration.from({ milliseconds: 1500 })), '1500 milliseconds')
        assert.equal(formatDuration(Temporal.Duration.from({ seconds: 0 })), '0 seconds')
    })
})
