// `mimar test` end to end: a small application in a temporary folder, with `mimar` linked into its node_modules and a
// few test files of its own, runs `node main.ts test` as `npm test` runs it in a new application.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, before, describe, test } from 'node:test'

const framework = join(import.meta.dirname, '../..')
let root = ''

const files: Record<string, string> = {
    'package.json': JSON.stringify({ name: 'app', private: true, type: 'module' }),
    'main.ts': [
        "import { Application } from 'mimarjs'",
        '',
        'await Application.configure({ basePath: import.meta.dirname }).create().run()',
        '',
    ].join('\n'),
    'tests/environment.test.ts': [
        "import assert from 'node:assert/strict'",
        "import { test } from 'node:test'",
        '',
        "test('runs with APP_ENV=testing', () => {",
        "    assert.equal(process.env.APP_ENV, 'testing')",
        '})',
        '',
    ].join('\n'),
    'tests/feature/greeting.test.ts': [
        "import assert from 'node:assert/strict'",
        "import { test } from 'node:test'",
        '',
        "test('greets', () => {",
        "    assert.equal('Hello', 'Hello')",
        '})',
        '',
        "test('greets loudly', () => {",
        "    assert.equal('hello'.toUpperCase(), 'HELLO')",
        '})',
        '',
    ].join('\n'),
    // Not a test file: were it run, it would fail.
    'tests/helpers.ts': "throw new Error('tests/helpers.ts is not a test file')\n",
}

before(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'mimar-test-')))
    for (const [file, contents] of Object.entries(files)) {
        mkdirSync(dirname(join(root, file)), { recursive: true })
        writeFileSync(join(root, file), contents)
    }
    mkdirSync(join(root, 'node_modules'))
    symlinkSync(framework, join(root, 'node_modules', 'mimarjs'), 'junction')
})

after(() => {
    rmSync(root, { recursive: true, force: true, maxRetries: 10 })
})

/** Runs `mimar test` with these arguments in the application, and resolves with its exit code and output. */
function mimarTest(...args: string[]): Promise<{ code: number | null; output: string }> {
    const env: NodeJS.ProcessEnv = { ...process.env, APP_ENV: 'local', LOG_CHANNEL: 'null' }
    // Otherwise the runner `mimar test` starts would report to this one, as one of its own files.
    delete env.NODE_TEST_CONTEXT
    const child = spawn(process.execPath, ['--conditions=mimar-source', join(root, 'main.ts'), 'test', ...args], {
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

describe('mimar test', () => {
    test("runs every tests/**/*.test.ts file on Node's test runner, with APP_ENV=testing", async () => {
        const { code, output } = await mimarTest()
        assert.equal(code, 0, output)
        assert.match(output, /pass 3/)
        assert.match(output, /fail 0/)
    })

    test('runs only the files given', async () => {
        const { code, output } = await mimarTest('tests/feature/greeting.test.ts')
        assert.equal(code, 0, output)
        assert.match(output, /pass 2/)
    })

    test('--filter runs only the tests whose name matches', async () => {
        const { code, output } = await mimarTest('--filter', 'loudly')
        assert.equal(code, 0, output)
        assert.match(output, /greets loudly/)
        assert.doesNotMatch(output, /runs with APP_ENV=testing/)
    })

    test('a failing test fails the run', async () => {
        writeFileSync(
            join(root, 'tests/failing.test.ts'),
            "import { test } from 'node:test'\n\ntest('fails', () => {\n    throw new Error('Expected to fail')\n})\n",
        )
        try {
            const { code, output } = await mimarTest()
            assert.equal(code, 1, output)
            assert.match(output, /fail 1/)
        } finally {
            rmSync(join(root, 'tests/failing.test.ts'))
        }
    })
})
