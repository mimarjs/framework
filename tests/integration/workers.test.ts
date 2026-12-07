// `mimar serve --workers`: a node:cluster primary and its workers, which share the port. Every worker answers; a worker
// that exits is replaced; SIGTERM stops them gracefully, finishing requests in flight; a worker that cannot start stops
// the rest; and --workers is checked.
import assert from 'node:assert/strict'
import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, describe, test } from 'node:test'
import { generateKey } from 'mimarjs/crypt'

const framework = join(import.meta.dirname, '..', '..')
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
    'routes/api.ts': `import { json } from 'mimarjs/http'
import type { Router } from 'mimarjs/routing'

export default (route: Router) => {
    route.get('/pid', () => json({ pid: process.pid }))
    route.get('/slow', async () => {
        await new Promise((resolve) => setTimeout(resolve, 600))
        return json({ done: true, pid: process.pid })
    })
    route.get('/crash', () => {
        setTimeout(() => process.exit(3), 50)
        return json({ pid: process.pid })
    })
}
`,
}

function app(): string {
    const root = mkdtempSync(join(tmpdir(), 'mimar-workers-'))
    roots.push(root)
    for (const [file, text] of Object.entries(files)) {
        mkdirSync(dirname(join(root, file)), { recursive: true })
        writeFileSync(join(root, file), text)
    }
    mkdirSync(join(root, 'node_modules'))
    symlinkSync(framework, join(root, 'node_modules', 'mimarjs'), 'junction')
    return root
}

const env = (extra: Record<string, string> = {}) => ({
    ...process.env,
    APP_ENV: 'production',
    APP_KEY: generateKey(),
    APP_URL: 'http://127.0.0.1',
    LOG_CHANNEL: 'stderr',
    SERVER_HOST: '127.0.0.1',
    SERVER_SHUTDOWN_TIMEOUT: '5s',
    ...extra,
})

interface Served {
    readonly child: ChildProcess
    readonly port: number
    /** Everything the processes wrote so far. */
    output(): string
    exited: Promise<number | null>
}

async function serve(root: string, args: readonly string[], extra: Record<string, string> = {}): Promise<Served> {
    const child = spawn(process.execPath, ['--conditions=mimar-source', 'main.ts', 'serve', '--port=0', ...args], {
        cwd: root,
        env: env(extra),
        stdio: ['ignore', 'pipe', 'pipe'],
    })
    children.push(child)
    let output = ''
    child.stdout?.on('data', (chunk: Buffer) => {
        output += chunk.toString()
    })
    child.stderr?.on('data', (chunk: Buffer) => {
        output += chunk.toString()
    })
    const exited = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)))
    const port = await new Promise<number>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`The server did not start:\n${output}`)), 30_000)
        const check = () => {
            const match = /Mimar is serving .+ at http:\/\/127\.0\.0\.1:(\d+)/.exec(output)
            if (match) {
                clearTimeout(timer)
                resolve(Number(match[1]))
            }
        }
        child.stdout?.on('data', check)
        void exited.then(() => {
            clearTimeout(timer)
            reject(new Error(`The server exited:\n${output}`))
        })
    })
    return { child, port, output: () => output, exited }
}

/** A GET on a new connection, so that the cluster can hand each request to another worker. */
function get(port: number, path: string): Promise<{ status: number; body: Record<string, unknown> }> {
    return new Promise((resolve, reject) => {
        const outgoing = request({ host: '127.0.0.1', port, path, agent: false, headers: { connection: 'close' } }, (response) => {
            let text = ''
            response.on('data', (chunk: Buffer) => {
                text += chunk.toString()
            })
            response.on('end', () => {
                try {
                    resolve({ status: response.statusCode ?? 0, body: JSON.parse(text) as Record<string, unknown> })
                } catch {
                    reject(new Error(`GET ${path} answered ${response.statusCode}: ${text.slice(0, 300)}`))
                }
            })
        })
        outgoing.on('error', reject)
        outgoing.end()
    })
}

async function until(condition: () => boolean | Promise<boolean>, what: string): Promise<void> {
    const deadline = Date.now() + 20_000
    while (!(await condition())) {
        if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
        await new Promise((resolve) => setTimeout(resolve, 50))
    }
}

const windows = process.platform === 'win32'

describe('mimar serve --workers', () => {
    test('every worker answers on the shared port, a worker that exits is replaced, and SIGTERM finishes requests in flight', async () => {
        const served = await serve(app(), ['--workers=2'])
        assert.match(served.output(), /Mimar is serving Mimar at http:\/\/127\.0\.0\.1:\d+ with 2 workers \(Ctrl\+C to stop\)/)
        assert.equal(served.output().match(/Mimar is serving/g)?.length, 1)

        const pids = new Set<unknown>()
        // Windows hands connections to workers as it likes, so the same one may take them all
        if (!windows) {
            await until(async () => {
                pids.add((await get(served.port, '/api/pid')).body.pid)
                return pids.size === 2
            }, 'both workers to answer')
            assert.equal(pids.has(served.child.pid), false)
        }

        const crashed = (await get(served.port, '/api/crash')).body.pid
        await until(
            () => served.output().includes(`Worker ${crashed} stopped (exit code 3); another was started in its place.`),
            'the replacement',
        )
        assert.equal((await get(served.port, '/up')).status, 200)
        if (!windows) {
            const now = new Set<unknown>()
            await until(async () => {
                now.add((await get(served.port, '/api/pid')).body.pid)
                return now.size === 2
            }, 'both workers, the new one included, to answer')
            assert.equal(now.has(crashed), false)
        }

        if (windows) {
            served.child.kill()
            return
        }
        // under load: every request in flight when SIGTERM arrives, on either worker, is answered
        const slow = Array.from({ length: 20 }, () => get(served.port, '/api/slow'))
        await new Promise((resolve) => setTimeout(resolve, 200))
        served.child.kill('SIGTERM')
        const answers = await Promise.all(slow)
        assert.deepEqual(
            answers.map((answer) => [answer.status, answer.body.done]),
            answers.map(() => [200, true]),
        )
        assert.equal(new Set(answers.map((answer) => answer.body.pid)).size, 2)
        assert.equal(await served.exited, 0)
    })

    test('a worker that cannot start stops the others, and the primary exits with the error', async () => {
        const blocker = createServer()
        await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', resolve))
        const port = (blocker.address() as { port: number }).port
        try {
            const result = spawnSync(process.execPath, ['--conditions=mimar-source', 'main.ts', 'serve', `--port=${port}`, '--workers=2'], {
                cwd: app(),
                env: env(),
                encoding: 'utf8',
                timeout: 60_000,
            })
            assert.equal(result.status, 1, `${result.stdout}${result.stderr}`)
            assert.match(result.stderr, /EADDRINUSE/)
            assert.match(
                result.stderr,
                /A worker stopped before it could serve \(exit code 1\); its error is above\. The other workers were stopped\./,
            )
        } finally {
            blocker.close()
        }
    })

    test('SERVER_WORKERS sets the number; --workers=1 serves in one process; a wrong value is refused', async () => {
        const root = app()
        const fromEnv = await serve(root, [], { SERVER_WORKERS: '2' })
        assert.match(fromEnv.output(), /with 2 workers/)
        fromEnv.child.kill('SIGTERM')
        await fromEnv.exited

        const single = await serve(root, ['--workers=1'], { SERVER_WORKERS: '2' })
        assert.doesNotMatch(single.output(), /workers/)
        assert.equal((await get(single.port, '/api/pid')).body.pid, single.child.pid)
        single.child.kill('SIGTERM')
        await single.exited

        const wrong = spawnSync(process.execPath, ['--conditions=mimar-source', 'main.ts', 'serve', '--workers=many'], {
            cwd: root,
            env: env(),
            encoding: 'utf8',
        })
        assert.equal(wrong.status, 1)
        assert.match(wrong.stderr, /--workers is "many"\. Give a whole number of at least 1, or auto\./)
    })
})
