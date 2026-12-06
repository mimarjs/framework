// biome-ignore-all lint/suspicious/noTemplateCurlyInString: the tests are about ${NAME} references in .env files
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { createEnv, interpolate, resolveEnvironment } from '../../src/env/env.ts'

describe('readers', () => {
    test('present, absent and empty values', () => {
        const env = createEnv({ NAME: 'Mimar', EMPTY: '' })
        assert.equal(env.string('NAME'), 'Mimar')
        assert.equal(env.string('MISSING'), undefined)
        assert.equal(env.string('MISSING', 'fallback'), 'fallback')
        assert.equal(env.string('EMPTY', 'fallback'), 'fallback')
        assert.equal(env.has('NAME'), true)
        assert.equal(env.has('EMPTY'), false)
        assert.deepEqual(env.problems(), [])
    })

    test('numbers', () => {
        const env = createEnv({ PORT: '8080', BAD: 'abc' })
        assert.equal(env.number('PORT', 1), 8080)
        assert.equal(env.number('MISSING', 1), 1)
        assert.equal(env.number('BAD', 1), 1)
        assert.deepEqual(env.problems(), [{ key: 'BAD', message: 'BAD is "abc", which is not a number.' }])
    })

    test('booleans', () => {
        const env = createEnv({ A: 'true', B: 'OFF', C: 'yes', D: '0', E: 'maybe' })
        assert.equal(env.boolean('A', false), true)
        assert.equal(env.boolean('B', true), false)
        assert.equal(env.boolean('C', false), true)
        assert.equal(env.boolean('D', true), false)
        assert.equal(env.boolean('E', true), true)
        assert.equal(
            env.problems()[0]?.message,
            'E is "maybe", which is not true or false. Use true or false (1/0, yes/no and on/off also work).',
        )
    })

    test('enums', () => {
        const env = createEnv({ STORE: 'redis', BAD: 'redus' })
        assert.equal(env.enum('STORE', ['memory', 'redis'], 'memory'), 'redis')
        assert.equal(env.enum('BAD', ['memory', 'database', 'redis'], 'memory'), 'memory')
        assert.equal(env.problems()[0]?.message, 'BAD is "redus", which is not allowed. It must be one of: memory, database and redis.')
    })

    test('durations and sizes', () => {
        const env = createEnv({ TIMEOUT: '30s', SLOW: '2 minutes', BAD: 'soon', LIMIT: '2mb', HUGE: 'lots' })
        assert.equal(env.duration('TIMEOUT', '5s').toString(), 'PT30S')
        assert.equal(env.duration('SLOW', '5s').toString(), 'PT2M')
        assert.equal(env.duration('MISSING', '5s').toString(), 'PT5S')
        assert.equal(env.duration('BAD', '5s').toString(), 'PT5S')
        assert.equal(env.bytes('LIMIT', '1kb'), 2 * 1024 ** 2)
        assert.equal(env.bytes('MISSING', '1kb'), 1024)
        assert.equal(env.bytes('HUGE', 10), 10)
        assert.deepEqual(
            env.problems().map((problem) => problem.message),
            [
                'BAD is "soon", which is not a duration. Write it like 30s, 5m, 2h, 500ms or "5 minutes".',
                'HUGE is "lots", which is not a size. Write it like 512kb, 2mb or 1gb, or as a number of bytes.',
            ],
        )
    })

    test('lists and URLs', () => {
        const env = createEnv({ HOSTS: ' a.test, b.test ,,c.test ', HOME: 'https://example.test/path', HOMEPAGE: 'example' })
        assert.deepEqual(env.list('HOSTS'), ['a.test', 'b.test', 'c.test'])
        assert.deepEqual(env.list('MISSING', ['x']), ['x'])
        assert.equal(env.url('HOME')?.hostname, 'example.test')
        assert.equal(env.url('MISSING'), undefined)
        assert.equal(env.url('MISSING', 'http://localhost:8000').port, '8000')
        assert.equal(env.url('HOMEPAGE'), undefined)
        assert.equal(
            env.problems()[0]?.message,
            'HOMEPAGE is "example", which is not a URL. Include the scheme, for example http://localhost:8000.',
        )
    })

    test('required variables are recorded as problems, not thrown', () => {
        const env = createEnv({ APP_KEY: '' })
        assert.equal(env.required('APP_KEY'), '')
        assert.equal(env.required('APP_KEY'), '')
        assert.deepEqual(env.problems(), [{ key: 'APP_KEY', message: 'APP_KEY is missing. Set it in .env or in the environment.' }])
    })

    test('values of secret-looking variables are never shown', () => {
        const env = createEnv({ STRIPE_KEY: 'sk_live_123', DATABASE_URL: 'not a url' })
        env.number('STRIPE_KEY', 0)
        env.url('DATABASE_URL')
        for (const problem of env.problems()) {
            assert.doesNotMatch(problem.message, /sk_live|not a url/)
        }
        assert.equal(env.problems()[0]?.message, 'STRIPE_KEY is set to a value that is not a number.')
    })
})

describe('interpolation', () => {
    test('references expand once, left to right, preferring higher sources', () => {
        const file = {
            HOST: 'localhost',
            URL: 'http://${HOST}:${PORT}',
            NAME: '${APP_NAME} app',
            LATER: '${DEFINED_LATER}',
            DEFINED_LATER: 'x',
            RAW: '\\${HOST}',
        }
        assert.deepEqual(interpolate(file, { PORT: '9000', APP_NAME: 'Mimar' }), {
            HOST: 'localhost',
            URL: 'http://localhost:9000',
            NAME: 'Mimar app',
            LATER: '',
            DEFINED_LATER: 'x',
            RAW: '${HOST}',
        })
    })
})

describe('sources', () => {
    const folders: string[] = []

    after(() => {
        for (const directory of folders) rmSync(directory, { recursive: true, force: true })
    })

    function folder(files: Record<string, string>) {
        const directory = mkdtempSync(join(tmpdir(), 'mimar-env-'))
        folders.push(directory)
        for (const [name, text] of Object.entries(files)) writeFileSync(join(directory, name), text)
        return directory
    }

    test('.env, then the process environment, then overrides', () => {
        const basePath = folder({ '.env': 'A=file\nB=file\nC=file\nD=${B}-x\n' })
        const { values, file } = resolveEnvironment({ basePath, processEnv: { B: 'process', C: 'process' }, overrides: { C: 'override' } })
        assert.equal(file, '.env')
        assert.equal(values.A, 'file')
        assert.equal(values.B, 'process')
        assert.equal(values.C, 'override')
        assert.equal(values.D, 'process-x')
    })

    test('an override of undefined removes a variable', () => {
        const basePath = folder({ '.env': 'A=file\n' })
        const { values } = resolveEnvironment({ basePath, processEnv: {}, overrides: { A: undefined } })
        assert.equal(values.A, undefined)
    })

    test('.env.testing replaces .env when APP_ENV is testing', () => {
        const basePath = folder({ '.env': 'A=normal\n', '.env.testing': 'A=testing\n' })
        assert.equal(resolveEnvironment({ basePath, processEnv: { APP_ENV: 'testing' } }).values.A, 'testing')
        assert.equal(resolveEnvironment({ basePath, processEnv: {} }).values.A, 'normal')
        const fromFile = folder({ '.env': 'APP_ENV=testing\nA=normal\n', '.env.testing': 'A=testing\n' })
        assert.equal(resolveEnvironment({ basePath: fromFile, processEnv: {} }).file, '.env.testing')
    })

    test('no .env file is fine', () => {
        const { values, file } = resolveEnvironment({ basePath: folder({}), processEnv: { A: '1' } })
        assert.equal(file, null)
        assert.equal(values.A, '1')
    })
})
