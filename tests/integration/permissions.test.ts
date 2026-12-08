// The hardening profile of the deployment guide: the application runs under Node's permission model, reading its own
// folder, writing only storage/, reading and writing the folder uploads go through, and using the network. It serves,
// logs, takes an upload and removes it, and is refused a write anywhere else; with child processes allowed,
// `serve --workers` runs too.
import assert from 'node:assert/strict'
import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, describe, test } from 'node:test'
import { generateKey } from 'mimarjs/crypt'

const framework = realpathSync(join(import.meta.dirname, '..', '..'))
const roots: string[] = []
const children: ChildProcess[] = []

after(() => {
    for (const child of children) if (child.exitCode === null) child.kill('SIGKILL')
    for (const root of roots) rmSync(root, { recursive: true, force: true })
})

const files: Record<string, string> = {
    'package.json': JSON.stringify({ name: 'app', private: true, type: 'module' }),
    'main.ts': "import { app } from './bootstrap/app.ts'\n\nawait app.run()\n",
    'bootstrap/app.ts': `import { Application } from 'mimarjs'
import api from '../routes/api.ts'

export const app = Application.configure({ basePath: \`\${import.meta.dirname}/..\` })
    .withRouting((routing) => {
        routing.api(api).health('/up')
    })
    .create()
`,
    'routes/api.ts': `import { writeFileSync } from 'node:fs'
import { application } from 'mimarjs'
import { json, type HttpRequest } from 'mimarjs/http'
import type { Router } from 'mimarjs/routing'
import { anyone, input, v } from 'mimarjs/validation'

export default (route: Router) => {
    route.post('/upload', async (request: HttpRequest) => {
        const form = await request.validate(input({ photo: v.file().required() }).authorize(anyone))
        return json({ size: form.photo.size })
    })
    route.post('/outside', () => {
        writeFileSync(application().path('outside.txt'), 'no')
        return json({ written: true })
    })
}
`,
    'storage/logs/.gitignore': '*\n',
    'tmp/.gitignore': '*\n',
}

function app(): string {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'mimar-permissions-')))
    roots.push(root)
    for (const [file, text] of Object.entries(files)) {
        mkdirSync(dirname(join(root, file)), { recursive: true })
        writeFileSync(join(root, file), text)
    }
    mkdirSync(join(root, 'node_modules'))
    symlinkSync(framework, join(root, 'node_modules', 'mimarjs'), 'junction')
    return root
}

/**
 * Where uploads go: the application's TMPDIR is a folder of its own, so that other tests' uploads are not counted. The
 * folder does not exist when the server starts, as on a new server.
 */
const uploads = (root: string) => join(root, 'tmp', 'mimar-uploads')

/** Node 26 has no `--allow-env`; later versions do, and without it hide the environment from the application. */
const environment = process.allowedNodeEnvironmentFlags.has('--allow-env') ? ['--allow-env=*'] : []

/** The flags the deployment guide gives, plus read access to the framework, which this test links from outside the application. */
function profile(root: string, extra: readonly string[] = []): string[] {
    return [
        '--permission',
        `--allow-fs-read=${root}`,
        `--allow-fs-read=${framework}`,
        `--allow-fs-write=${join(root, 'storage')}`,
        `--allow-fs-read=${uploads(root)}/*`,
        `--allow-fs-write=${uploads(root)}/*`,
        '--allow-net',
        ...environment,
        ...extra,
    ]
}

async function until(condition: () => boolean, what: string): Promise<void> {
    const deadline = Date.now() + 10_000
    while (!condition()) {
        if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
        await new Promise((resolve) => setTimeout(resolve, 20))
    }
}

async function serve(root: string, flags: readonly string[], args: readonly string[] = []) {
    const child = spawn(process.execPath, [...flags, '--conditions=mimar-source', 'main.ts', 'serve', '--port=0', ...args], {
        cwd: root,
        env: {
            ...process.env,
            APP_ENV: 'production',
            APP_KEY: generateKey(),
            APP_URL: 'http://127.0.0.1',
            LOG_CHANNEL: 'daily',
            SERVER_HOST: '127.0.0.1',
            // Sessions in the cookie: the application has no sessions table for the default driver.
            SESSION_DRIVER: 'cookie',
            TMPDIR: join(root, 'tmp'),
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    })
    children.push(child)
    let output = ''
    const collect = (chunk: Buffer) => {
        output += chunk.toString()
    }
    child.stdout?.on('data', collect)
    child.stderr?.on('data', collect)
    const exited = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)))
    const port = await new Promise<number>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`The server did not start:\n${output}`)), 30_000)
        child.stdout?.on('data', () => {
            const match = /Mimar is serving .+ at http:\/\/127\.0\.0\.1:(\d+)/.exec(output)
            if (match) {
                clearTimeout(timer)
                resolve(Number(match[1]))
            }
        })
        void exited.then(() => {
            clearTimeout(timer)
            reject(new Error(`The server exited:\n${output}`))
        })
    })
    return { child, port, exited, output: () => output }
}

// The permission model takes Windows paths too, but the junction this test links the framework through is read by its
// target's path on some Windows versions and not on others.
describe('the permission-model profile', { skip: process.platform === 'win32' }, () => {
    test('serves, logs to storage/, takes an upload, and may not write anywhere else', async () => {
        const root = app()
        const served = await serve(root, profile(root))
        const base = `http://127.0.0.1:${served.port}`
        assert.equal((await fetch(`${base}/up`)).status, 200)

        const form = new FormData()
        form.append('photo', new Blob(['hello']), 'hello.txt')
        const upload = await fetch(`${base}/api/upload`, { method: 'POST', body: form })
        assert.equal(upload.status, 200)
        assert.deepEqual(await upload.json(), { size: 5 })
        // removed once the response is sent, which needs read access as well as write; `.swept` records the last
        // sweep of folders left behind, which needs the same access
        await until(() => readdirSync(uploads(root)).join() === '.swept', 'the upload to be removed')

        const outside = await fetch(`${base}/api/outside`, { method: 'POST' })
        assert.equal(outside.status, 500)
        assert.equal(existsSync(join(root, 'outside.txt')), false)

        served.child.kill('SIGTERM')
        assert.equal(await served.exited, 0)
        const logs = readFileSync(join(root, 'storage/logs', `mimar-${new Date().toISOString().slice(0, 10)}.log`), 'utf8')
        assert.match(logs, /GET \/up 200/)
        assert.match(logs, /ERR_ACCESS_DENIED/)
    })

    test('serve --workers runs when child processes are allowed too', async () => {
        const root = app()
        const served = await serve(root, profile(root, ['--allow-child-process']), ['--workers=2'])
        assert.match(served.output(), /with 2 workers/)
        assert.equal((await fetch(`http://127.0.0.1:${served.port}/up`)).status, 200)
        served.child.kill('SIGTERM')
        assert.equal(await served.exited, 0)
    })
})
