// `mimar dev` end to end. A copy of tests/fixtures/dev-app, with `mimar` and `vite` linked into its node_modules, runs
// `node main.ts dev` as a developer runs it: the server, a queue worker, the WebSocket server, Vite and mimar types. The fixture writes the server's process
// id to storage/servers.log each time the server starts, and Vite's to storage/vite.pid each time Vite starts.
import assert from 'node:assert/strict'
import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { type AddressInfo, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { after, describe, test } from 'node:test'
import { stripVTControlCharacters } from 'node:util'
import { generateKey } from 'mimarjs/crypt'

const framework = join(import.meta.dirname, '../..')
const fixture = join(framework, 'tests/fixtures/dev-app')
const key = generateKey()
const running: Dev[] = []

after(async () => {
    for (const dev of running) await dev.stop()
})

interface Dev {
    readonly root: string
    readonly process: ChildProcess
    /** Everything `mimar dev` has written so far. */
    output(): string
    /** The body of a GET to the server, or null while it does not answer. */
    get(path: string): Promise<string | null>
    /** The process ids of each server started so far, oldest first. */
    servers(): number[]
    /** The process id of the Vite last started. */
    vite(): number | undefined
    /** Resolves with the exit code once `mimar dev` has exited. */
    readonly exited: Promise<number | null>
    stop(): Promise<void>
}

async function freePort(): Promise<number> {
    const server = createServer()
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as AddressInfo
    await new Promise((resolve) => server.close(resolve))
    return port
}

function alive(pid: number): boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'EPERM'
    }
}

/** The `mimar dev` the current test runs, whose output a timeout shows. */
const current: { dev: Dev | null } = { dev: null }

async function until(check: () => boolean | Promise<boolean>, what: string, timeout = 30_000): Promise<void> {
    const stopAt = performance.now() + timeout
    while (performance.now() < stopAt) {
        if (await check()) return
        await delay(50)
    }
    assert.fail(`Timed out waiting for ${what}. mimar dev wrote:\n${current.dev?.output() ?? ''}`)
}

/**
 * Starts `mimar dev` in a fresh copy of the fixture, with `env` added to its environment; `prepare` runs a command in
 * the copy first, as `node main.ts <args>`; `packages` are linked into its node_modules beside mimarjs and vite.
 */
async function startDev(
    flags: readonly string[] = [],
    env: Readonly<Record<string, string>> = {},
    prepare?: readonly string[],
    packages: readonly string[] = [],
): Promise<Dev> {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'mimar-dev-')))
    cpSync(fixture, root, { recursive: true })
    mkdirSync(join(root, 'database'))
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'app', private: true, type: 'module' }))
    mkdirSync(join(root, 'node_modules'))
    symlinkSync(framework, join(root, 'node_modules', 'mimarjs'), 'junction')
    for (const name of ['vite', ...packages]) {
        symlinkSync(realpathSync(join(framework, 'node_modules', name)), join(root, 'node_modules', name), 'junction')
    }
    const port = await freePort()
    const environment = {
        ...process.env,
        APP_ENV: 'local',
        APP_KEY: key,
        LOG_CHANNEL: 'null',
        // Sessions in the cookie: the application has no sessions table for the default driver.
        SESSION_DRIVER: 'cookie',
        VITE_PORT: String(await freePort()),
        ...env,
    }
    if (prepare !== undefined) {
        execFileSync(process.execPath, ['--conditions=mimar-source', join(root, 'main.ts'), ...prepare], { cwd: root, env: environment })
    }
    const child = spawn(process.execPath, ['--conditions=mimar-source', join(root, 'main.ts'), 'dev', '--port', String(port), ...flags], {
        cwd: root,
        env: environment,
        stdio: ['ignore', 'pipe', 'pipe'],
    })
    let output = ''
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
        output += chunk
    })
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
        output += chunk
    })
    const exited = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)))
    const readPids = (file: string) =>
        existsSync(join(root, 'storage', file))
            ? readFileSync(join(root, 'storage', file), 'utf8')
                  .split('\n')
                  .filter((line) => /^\d+$/.test(line))
                  .map(Number)
            : []
    const dev: Dev = {
        root,
        process: child,
        exited,
        // Vite colours its output where it sees a CI service it knows, such as GitHub Actions.
        output: () => stripVTControlCharacters(output),
        async get(path) {
            try {
                const response = await fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(2000) })
                return await response.text()
            } catch {
                return null
            }
        },
        servers: () => readPids('servers.log'),
        vite: () => readPids('vite.pid')[0],
        async stop() {
            if (child.exitCode === null && child.signalCode === null) {
                child.kill('SIGINT')
                await Promise.race([exited, delay(15_000)])
            }
            // Whatever is left would hold the folder on Windows.
            for (const pid of [...dev.servers(), dev.vite()]) if (pid !== undefined && alive(pid)) process.kill(pid, 'SIGKILL')
            rmSync(root, { recursive: true, force: true, maxRetries: 10 })
        },
    }
    running.push(dev)
    current.dev = dev
    return dev
}

describe('mimar dev', () => {
    test('runs the server and writes the routes; editing a handler restarts the server once', async () => {
        const dev = await startDev(['--no-vite'])
        await until(async () => (await dev.get('/greeting')) === 'Hello', 'the server')
        await until(() => /types {2}\| wrote \.mimar\/routes\.ts/.test(dev.output()), 'the generated routes')
        assert.ok(existsSync(join(dev.root, '.mimar/routes.ts')))
        assert.equal(dev.servers().length, 1)
        assert.equal(dev.vite(), undefined, '--no-vite leaves Vite out')
        assert.doesNotMatch(dev.output(), /^queue/m, 'the sync connection needs no worker')

        const handler = join(dev.root, 'app/http/handlers/greeting.ts')
        writeFileSync(handler, readFileSync(handler, 'utf8').replace("'Hello'", "'Hello again'"))
        await until(async () => (await dev.get('/greeting')) === 'Hello again', 'the restarted server')
        await delay(1000)
        assert.equal(dev.servers().length, 2, 'one restart')
        assert.match(dev.output(), /server \| app\/http\/handlers\/greeting\.ts changed; restarting/)

        // A database file is not one of the server's files, though it is in one of their folders.
        writeFileSync(join(dev.root, 'database', 'database.sqlite'), 'rows')
        await delay(1000)
        assert.equal(dev.servers().length, 2, 'a database file restarts nothing')

        // A new route restarts the server and writes the routes again.
        const routes = join(dev.root, 'routes/web.ts')
        writeFileSync(
            routes,
            readFileSync(routes, 'utf8').replace("route.get('/greeting', greeting.show)", "route.get('/hello', greeting.show)"),
        )
        await until(async () => (await dev.get('/hello')) === 'Hello again', 'the new route')
        await until(() => readFileSync(join(dev.root, '.mimar/routes.ts'), 'utf8').includes("'/hello'"), 'the routes written again')
        assert.equal(dev.servers().length, 3)
        await dev.stop()
    })

    test('with a queue connection, runs a worker, which a change starts again with the server', async () => {
        const queued = { QUEUE_CONNECTION: 'database', DB_CONNECTION: 'sqlite', DB_DATABASE: 'database/app.sqlite' }
        const dev = await startDev(['--no-vite'], queued, ['eval', "await (await import('mimarjs/queue')).queue.createTables()"])
        await until(() => /queue {2}\| Working the queue "default" on the database connection/.test(dev.output()), 'the worker')
        await until(async () => (await dev.get('/note')) === 'Queued.', 'the server')
        const jobs = join(dev.root, 'storage', 'jobs.log')
        await until(() => existsSync(jobs) && readFileSync(jobs, 'utf8').includes('queued'), 'the job to run')
        const [worker] = readFileSync(jobs, 'utf8').split(' ')
        assert.notEqual(Number(worker), dev.servers()[0], 'the worker ran it, not the server')

        const handler = join(dev.root, 'app/http/handlers/greeting.ts')
        writeFileSync(handler, readFileSync(handler, 'utf8').replace("'Hello'", "'Hello again'"))
        await until(() => /queue {2}\| app\/http\/handlers\/greeting\.ts changed; restarting/.test(dev.output()), 'the worker to restart')
        await until(() => (dev.output().match(/queue {2}\| Working the queue/g) ?? []).length === 2, 'the worker to start again')
        assert.match(dev.output(), /queue {2}\| The worker stopped: asked to stop\./)
        await dev.stop()
        assert.doesNotMatch(dev.output(), /queue {2}\| .*exited with code/, 'the worker was never restarted after a crash')
    })

    test('--no-queue leaves the worker out', async () => {
        const dev = await startDev(['--no-vite', '--no-queue'], {
            QUEUE_CONNECTION: 'database',
            DB_CONNECTION: 'sqlite',
            DB_DATABASE: 'database/app.sqlite',
        })
        await until(async () => (await dev.get('/greeting')) === 'Hello', 'the server')
        assert.doesNotMatch(dev.output(), /queue/)
        await dev.stop()
    })

    test('with BROADCAST_CONNECTION=reverb, runs the WebSocket server, which keeps running while the server restarts', async () => {
        const port = await freePort()
        const reverb = {
            BROADCAST_CONNECTION: 'reverb',
            REVERB_APP_ID: 'app-id',
            REVERB_APP_KEY: 'app-key',
            REVERB_APP_SECRET: 'app-secret',
            REVERB_SERVER_HOST: '127.0.0.1',
            REVERB_SERVER_PORT: String(port),
        }
        const dev = await startDev(['--no-vite'], reverb, undefined, ['ws'])
        await until(
            () => /reverb \| The WebSocket server listens on 127\.0\.0\.1:\d+ for app-id/.test(dev.output()),
            'the WebSocket server',
        )
        const health = async () => {
            try {
                return await (await fetch(`http://127.0.0.1:${port}/up`, { signal: AbortSignal.timeout(2000) })).text()
            } catch {
                return null
            }
        }
        assert.equal(await health(), '{"health":"OK"}')
        await until(async () => (await dev.get('/greeting')) === 'Hello', 'the server')

        const handler = join(dev.root, 'app/http/handlers/greeting.ts')
        writeFileSync(handler, readFileSync(handler, 'utf8').replace("'Hello'", "'Hello again'"))
        await until(async () => (await dev.get('/greeting')) === 'Hello again', 'the restarted server')
        assert.equal((dev.output().match(/reverb \| The WebSocket server listens/g) ?? []).length, 1, 'started once')
        assert.doesNotMatch(dev.output(), /reverb \| .*(?:changed|exited with code)/)
        await dev.stop()
        // On Windows, Ctrl+C ends `mimar dev` at once, so the WebSocket server's last line is not passed on.
        if (process.platform !== 'win32') assert.match(dev.output(), /reverb \| The WebSocket server stopped\./)
    })

    test('--no-reverb leaves the WebSocket server out; without ws, mimar dev says to install it', async () => {
        const reverb = {
            BROADCAST_CONNECTION: 'reverb',
            REVERB_APP_ID: 'app-id',
            REVERB_APP_KEY: 'app-key',
            REVERB_APP_SECRET: 'app-secret',
        }
        const left = await startDev(['--no-vite', '--no-reverb'], reverb)
        await until(async () => (await left.get('/greeting')) === 'Hello', 'the server')
        assert.doesNotMatch(left.output(), /reverb/)
        await left.stop()

        const missing = await startDev(['--no-vite'], reverb)
        await until(async () => (await missing.get('/greeting')) === 'Hello', 'the server')
        assert.match(
            missing.output(),
            /reverb \| BROADCAST_CONNECTION is reverb, but the WebSocket server runs on ws, which is not installed: npm install ws/,
        )
        await missing.stop()
    })

    test('a process that crashes is reported and started again, and the others keep running', async () => {
        const dev = await startDev()
        await until(async () => (await dev.get('/greeting')) === 'Hello', 'the server')
        await until(() => dev.vite() !== undefined && dev.output().includes('Local:'), 'Vite')
        const vite = dev.vite()!
        const server = Number(await dev.get('/pid'))

        await dev.get('/crash')
        await until(() => /server \| exited with code 3; starting it again in 1 s/.test(dev.output()), 'the crash to be reported')
        await until(async () => {
            const pid = Number(await dev.get('/pid'))
            return pid > 0 && pid !== server
        }, 'a new server')
        assert.equal(dev.vite(), vite, 'Vite kept running')
        assert.ok(alive(vite))

        const restarted = Number(await dev.get('/pid'))
        process.kill(vite, 'SIGKILL')
        await until(
            () => /vite {3}\| (?:was ended by SIGKILL|exited with code \d+); starting it again in 1 s/.test(dev.output()),
            'the end of Vite to be reported',
        )
        await until(() => dev.vite() !== vite && dev.output().split('Local:').length > 2, 'a new Vite')
        assert.equal(Number(await dev.get('/pid')), restarted, 'the server kept running')
        await dev.stop()
    })

    test('Ctrl+C stops every process, and none is left running', async () => {
        const dev = await startDev()
        await until(async () => (await dev.get('/greeting')) === 'Hello', 'the server')
        await until(() => dev.vite() !== undefined && dev.output().includes('Local:'), 'Vite')
        const pids = [...dev.servers(), dev.vite()!]
        // On Windows this ends `mimar dev` at once, as closing its terminal would: its processes see it go.
        dev.process.kill('SIGINT')
        const code = await dev.exited
        if (process.platform !== 'win32') assert.equal(code, 0)
        await until(() => pids.every((pid) => !alive(pid)), 'every process to stop', 10_000)
        await dev.stop()
    })

    test('when mimar dev is killed, the processes it started stop too', async () => {
        const dev = await startDev()
        await until(async () => (await dev.get('/greeting')) === 'Hello', 'the server')
        await until(() => dev.vite() !== undefined && dev.output().includes('Local:'), 'Vite')
        const pids = [...dev.servers(), dev.vite()!]
        dev.process.kill('SIGKILL')
        await dev.exited
        await until(() => pids.every((pid) => !alive(pid)), 'every process to stop', 10_000)
        await dev.stop()
    })
})
