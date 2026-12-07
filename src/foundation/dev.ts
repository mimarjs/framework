// `mimar dev`: the processes of development under one command. The server runs as `node main.ts serve` and starts
// again when one of its files changes; a queue worker (`queue:work`) runs beside it when QUEUE_CONNECTION is not sync,
// and starts again with it; the WebSocket server (`reverb:start`) runs when BROADCAST_CONNECTION is reverb, and keeps
// its browsers' connections through the server's restarts; Vite's development server runs when the application has a
// vite.config; `mimar types` writes the browser's routes at the start and whenever the routes may have changed. Every
// line a process writes is shown with its name in front. A process that stops on its own is reported and started
// again, while the others keep running. Ctrl+C stops them all.
//
// Each long-running process has an IPC channel to this one. Closing it is how a process is asked to stop, the same way
// on every platform (Windows has no SIGTERM), and a process whose `mimar dev` goes away, killed or with its terminal
// closed, sees the channel close and stops as well, so nothing is left running.
import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync, type FSWatcher, readFileSync, rmSync, watch } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve as resolvePath, sep } from 'node:path'
import type { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { styleText } from 'node:util'
import { defineCommand, flag, type Io } from '../console/index.ts'
import { processEnvironment } from '../env/index.ts'
import { QueueManager } from '../queue/index.ts'
import { currentApplication } from '../scope/index.ts'
import { isServerFile, routeFiles, serverFiles } from '../vite/index.ts'
import type { Application } from './application.ts'

type Color = Parameters<typeof styleText>[0]

/** How long a process asked to stop may take before it is ended. */
const stopTimeoutMs = 5000
/** A process that stopped after running this long did not fail as it started: it is started again after a second. */
const steadyMs = 10_000
/** The longest wait before a process that keeps failing is started again. */
const longestWaitMs = 30_000
/** Changes this close together restart the server once. */
const settleMs = 150

const viteConfigs = ['vite.config.ts', 'vite.config.mts', 'vite.config.cts', 'vite.config.js', 'vite.config.mjs', 'vite.config.cjs']
const viteRunner = fileURLToPath(new URL(import.meta.url.endsWith('.ts') ? './dev-vite.ts' : './dev-vite.js', import.meta.url))

export interface DevelopmentOptions {
    /** The application's root folder, where main.ts is. */
    readonly root: string
    /** Vite's hot file (VITE_HOT_FILE), from the root or absolute: removed when Vite ends without removing it. */
    readonly hotFile: string
    /** SERVER_HOST for the server, from `--host`. */
    readonly host?: string | undefined
    /** SERVER_PORT for the server, from `--port`. */
    readonly port?: number | undefined
    /** Whether to run Vite's development server, when there is a vite.config. */
    readonly vite: boolean
    /** Whether to run a queue worker: QUEUE_CONNECTION is not sync, and --no-queue was not given. */
    readonly queue?: boolean
    /**
     * Whether to run the WebSocket server: BROADCAST_CONNECTION is reverb with an application to serve, and --no-reverb
     * was not given.
     */
    readonly reverb?: boolean
    /** Where the output goes; its signal stops everything. */
    readonly io: Io
}

/** Runs the server, the queue worker, Vite and `mimar types` until `io.signal` aborts, then stops them all. Returns the exit code. */
export async function runDevelopment(options: DevelopmentOptions): Promise<number> {
    const { root, io } = options
    const main = join(root, 'main.ts')
    if (!existsSync(main)) {
        io.error(`mimar dev runs main.ts, and there is none in ${root}.`)
        return 1
    }
    const node = nodeFlags(process.execArgv)
    const env: NodeJS.ProcessEnv = { ...processEnvironment(), MIMAR_DEV: '1' }
    if (options.host !== undefined) env.SERVER_HOST = options.host
    if (options.port !== undefined) env.SERVER_PORT = String(options.port)
    // The processes write to a pipe, not the terminal, so they are told that colours are wanted.
    if (io.colors && env.FORCE_COLOR === undefined && env.NO_COLOR === undefined) env.FORCE_COLOR = '1'

    const viteConfig = options.vite ? viteConfigs.find((name) => existsSync(join(root, name))) : undefined
    const viteInstalled = viteConfig !== undefined && resolves(root, 'vite')
    const wsInstalled = options.reverb === true && resolves(root, 'ws')
    const output = new Output(io, [
        'server',
        'types',
        ...(options.queue === true ? ['queue'] : []),
        ...(options.reverb === true ? ['reverb'] : []),
        ...(viteConfig !== undefined ? ['vite'] : []),
    ])
    const context: Context = { root, env, output }
    const server = new Supervised({ name: 'server', color: 'blue', args: [...node, main, 'serve'] }, context)
    // Jobs are the server's files too, so the worker starts again with the server, and runs the code as it is now.
    const worker =
        options.queue === true ? new Supervised({ name: 'queue', color: 'green', args: [...node, main, 'queue:work'] }, context) : null
    // It runs none of the server's files, so a change leaves it, and the browsers connected to it, as they are.
    const reverb = wsInstalled ? new Supervised({ name: 'reverb', color: 'cyan', args: [...node, main, 'reverb:start'] }, context) : null
    const vite = viteInstalled
        ? new Supervised(
              {
                  name: 'vite',
                  color: 'magenta',
                  args: [...node, viteRunner],
                  // laravel-vite-plugin removes the hot file as Vite exits, but not when Vite is ended: then the server
                  // would point the browser at a development server that is gone.
                  exited: () => {
                      try {
                          rmSync(resolvePath(root, options.hotFile), { force: true })
                      } catch {
                          // Locked or not ours to remove: the server reads a stale hot file until Vite writes it again.
                      }
                  },
              },
              context,
          )
        : null
    const types = new RouteTypes(context, [...node, main, 'types', '--quiet'])
    if (options.reverb === true && !wsInstalled) {
        output.note(
            'reverb',
            'cyan',
            'BROADCAST_CONNECTION is reverb, but the WebSocket server runs on ws, which is not installed: npm install ws',
            'warn',
        )
    }
    if (viteConfig !== undefined && !viteInstalled) {
        output.note('vite', 'magenta', `There is a ${viteConfig}, but Vite is not installed: npm install --save-dev vite`, 'warn')
    }

    server.start()
    worker?.start()
    reverb?.start()
    vite?.start()
    types.run()

    const changes = new Set<string>()
    let settle: NodeJS.Timeout | undefined
    const watcher = watchServerFiles(root, (path) => {
        if (!isServerFile(path)) return
        changes.add(path)
        clearTimeout(settle)
        settle = setTimeout(() => {
            const paths = [...changes].sort()
            changes.clear()
            const reason = paths.length === 1 ? `${paths[0]} changed` : `${paths.length} files changed`
            server.restart(reason)
            worker?.restart(reason)
            if (paths.some((changed) => isServerFile(changed, routeFiles))) types.run()
        }, settleMs)
    })

    await new Promise<void>((resolve) => {
        if (io.signal.aborted) resolve()
        else io.signal.addEventListener('abort', () => resolve(), { once: true })
    })
    clearTimeout(settle)
    watcher.close()
    await Promise.all([server.close(), worker?.close(), reverb?.close(), vite?.close(), types.close()])
    return 0
}

/** What the processes share: where they run, their environment, and where their output goes. */
interface Context {
    readonly root: string
    readonly env: NodeJS.ProcessEnv
    readonly output: Output
}

/** What `mimar dev` writes: each line of a process with its name in front, and its own notes about them. */
class Output {
    readonly #io: Io
    readonly #width: number

    constructor(io: Io, names: readonly string[]) {
        this.#io = io
        this.#width = Math.max(...names.map((name) => name.length))
    }

    line(name: string, color: Color, text: string): void {
        this.#io.write(`${this.#paint(color, name.padEnd(this.#width))} | ${text}\n`)
    }

    /** A note of `mimar dev`'s own about a process: grey, or yellow when something went wrong. */
    note(name: string, color: Color, text: string, tone: 'plain' | 'warn' = 'plain'): void {
        this.line(name, color, this.#paint(tone === 'warn' ? 'yellow' : 'gray', text))
    }

    #paint(color: Color, text: string): string {
        return this.#io.colors ? styleText(color, text, { validateStream: false }) : text
    }
}

interface ProcessSpec {
    readonly name: string
    readonly color: Color
    /** Node's arguments: its flags, then the script and the script's own arguments. */
    readonly args: readonly string[]
    /** Called after the process ends, however it ended. */
    readonly exited?: () => void
}

/** A long-running process: started, stopped, restarted, and started again when it stops on its own. */
class Supervised {
    readonly #spec: ProcessSpec
    readonly #context: Context
    #child: ChildProcess | null = null
    #exited: Promise<void> = Promise.resolve()
    #stopping = false
    #closed = false
    #startedAt = 0
    #failures = 0
    #retry: NodeJS.Timeout | undefined
    #queue: Promise<void> = Promise.resolve()
    #restartQueued = false

    constructor(spec: ProcessSpec, context: Context) {
        this.#spec = spec
        this.#context = context
    }

    start(): void {
        clearTimeout(this.#retry)
        this.#retry = undefined
        if (this.#closed || this.#child !== null) return
        const { name, color } = this.#spec
        const output = this.#context.output
        const child = spawn(process.execPath, this.#spec.args, {
            cwd: this.#context.root,
            env: this.#context.env,
            // stdin stays open and unused: Vite also stops when it closes.
            stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
        })
        this.#child = child
        this.#startedAt = performance.now()
        const show = (line: string) => output.line(name, color, line)
        if (child.stdout !== null) lines(child.stdout, show)
        if (child.stderr !== null) lines(child.stderr, show)
        child.stdin?.on('error', () => {})
        this.#exited = new Promise((resolve) => {
            let ended = false
            const end = (code: number | null, signal: NodeJS.Signals | null) => {
                if (ended) return
                ended = true
                this.#child = null
                this.#spec.exited?.()
                resolve()
                if (!this.#stopping) this.#stoppedOnItsOwn(code, signal)
            }
            child.once('exit', end)
            child.on('error', (error) => {
                output.note(name, color, `could not be started: ${error.message}`, 'warn')
                // A process that never started ends with no exit event.
                if (child.pid === undefined) end(1, null)
            })
        })
    }

    #stoppedOnItsOwn(code: number | null, signal: NodeJS.Signals | null): void {
        // Ctrl+C reaches every process in the terminal at once, and one may end before `mimar dev` hears of it.
        setTimeout(() => {
            if (this.#closed || this.#child !== null || this.#restartQueued) return
            this.#failures = performance.now() - this.#startedAt < steadyMs ? this.#failures + 1 : 1
            const wait = Math.min(longestWaitMs, 1000 * 2 ** (this.#failures - 1))
            const how = signal !== null ? `was ended by ${signal}` : `exited with code ${code}`
            this.#context.output.note(this.#spec.name, this.#spec.color, `${how}; starting it again in ${wait / 1000} s`, 'warn')
            this.#retry = setTimeout(() => this.start(), wait)
        }, 100)
    }

    /** Asks the process to stop, and ends it when it has not stopped within 5 seconds. Cancels a start that waits. */
    async stop(): Promise<void> {
        clearTimeout(this.#retry)
        this.#retry = undefined
        const child = this.#child
        if (child === null) return
        if (this.#stopping) return this.#exited
        this.#stopping = true
        if (child.connected) child.disconnect()
        else child.kill('SIGTERM')
        const timer = setTimeout(() => {
            this.#context.output.note(
                this.#spec.name,
                this.#spec.color,
                `did not stop within ${stopTimeoutMs / 1000} s, so it was ended (something in it keeps Node running)`,
                'warn',
            )
            child.kill('SIGKILL')
        }, stopTimeoutMs)
        await this.#exited
        clearTimeout(timer)
        this.#stopping = false
    }

    /** Stops the process and starts it again: once, however many more changes come in while the old one stops. */
    restart(reason: string): void {
        if (this.#closed || this.#restartQueued) return
        this.#restartQueued = true
        this.#queue = this.#queue.then(async () => {
            this.#context.output.note(this.#spec.name, this.#spec.color, `${reason}; ${this.#child === null ? 'starting' : 'restarting'}`)
            await this.stop()
            this.#restartQueued = false
            this.start()
        })
    }

    async close(): Promise<void> {
        this.#closed = true
        clearTimeout(this.#retry)
        await this.#queue
        await this.stop()
    }
}

/**
 * `mimar types`, one run at a time: asked again during a run, it runs once more after it. It writes nothing to the
 * output unless it wrote the file, or failed.
 */
class RouteTypes {
    readonly #context: Context
    readonly #args: readonly string[]
    #child: ChildProcess | null = null
    #again = false
    #closed = false

    constructor(context: Context, args: readonly string[]) {
        this.#context = context
        this.#args = args
    }

    run(): void {
        if (this.#closed) return
        if (this.#child !== null) {
            this.#again = true
            return
        }
        const { root, env, output } = this.#context
        const file = join(root, '.mimar', 'routes.ts')
        const before = contents(file)
        const child = spawn(process.execPath, this.#args, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] })
        this.#child = child
        const written: string[] = []
        if (child.stdout !== null) lines(child.stdout, (line) => written.push(line))
        if (child.stderr !== null) lines(child.stderr, (line) => written.push(line))
        child.on('error', (error) => written.push(error.message))
        child.once('close', (code) => {
            this.#child = null
            if (this.#closed) return
            if (code === 0) {
                if (contents(file) !== before) output.note('types', 'green', 'wrote .mimar/routes.ts')
            } else {
                for (const line of written) output.line('types', 'green', line)
                output.note('types', 'green', 'mimar types failed, so app/generated/routes is out of date', 'warn')
            }
            if (this.#again) {
                this.#again = false
                this.run()
            }
        })
    }

    async close(): Promise<void> {
        this.#closed = true
        const child = this.#child
        if (child === null || child.exitCode !== null || child.signalCode !== null) return
        const exited = new Promise((resolve) => child.once('exit', resolve))
        child.kill()
        await exited
    }
}

/**
 * Watches the server's files folder by folder (so never node_modules), and calls `changed` with the path of each file
 * that changes, from the root with `/` separators. A folder that does not exist yet is watched once it appears.
 */
function watchServerFiles(root: string, changed: (path: string) => void): { close(): void } {
    const folders = new Map<string, FSWatcher | null>()
    const files = new Set<string>()
    for (const pattern of serverFiles) {
        const segments = pattern.split('/')
        const fixed = segments.findIndex((segment) => /[*?{[]/.test(segment))
        if (fixed === -1 && segments.length === 1) files.add(pattern)
        else folders.set(fixed === -1 ? dirname(pattern) : segments.slice(0, fixed).join('/'), null)
    }
    const attach = () => {
        for (const [folder, watcher] of folders) {
            if (watcher !== null || !existsSync(join(root, folder))) continue
            try {
                const next = watch(join(root, folder), { recursive: true }, (_event, name) => {
                    if (name !== null) changed(`${folder}/${name.split(sep).join('/')}`)
                })
                next.on('error', () => {
                    next.close()
                    folders.set(folder, null)
                })
                folders.set(folder, next)
            } catch {
                // Gone again, or not a folder: tried again on the next change at the root.
            }
        }
    }
    attach()
    const top = watch(root, (_event, name) => {
        if (name !== null && files.has(name)) changed(name)
        attach()
    })
    top.on('error', () => top.close())
    return {
        close() {
            top.close()
            for (const watcher of folders.values()) watcher?.close()
        },
    }
}

/** Calls `each` with every line of `stream`, and with the last one when it has no line break. */
function lines(stream: Readable, each: (line: string) => void): void {
    let rest = ''
    stream.setEncoding('utf8')
    stream.on('data', (chunk: string) => {
        const parts = `${rest}${chunk}`.split(/\r?\n/)
        rest = parts.pop() ?? ''
        for (const part of parts) each(part)
    })
    stream.on('end', () => {
        if (rest !== '') each(rest)
        rest = ''
    })
}

/**
 * This process's Node flags, for the processes it starts, less those two processes cannot share: a debugger's port
 * and watch mode.
 */
export function nodeFlags(execArgv: readonly string[]): string[] {
    const withValue = ['--inspect-port', '--inspect-publish-uid', '--watch-path', '--watch-kill-signal']
    const flags: string[] = []
    for (let index = 0; index < execArgv.length; index++) {
        const flag = execArgv[index]!
        if (/^--(?:inspect|watch)(?:-[a-z-]+)?(?:=.*)?$/.test(flag)) {
            if (withValue.includes(flag)) index++
            continue
        }
        flags.push(flag)
    }
    return flags
}

function resolves(root: string, specifier: string): boolean {
    try {
        createRequire(join(root, 'package.json')).resolve(specifier)
        return true
    } catch {
        return false
    }
}

function contents(file: string): string | null {
    try {
        return readFileSync(file, 'utf8')
    } catch {
        return null
    }
}

export const devCommand = defineCommand({
    name: 'dev',
    longRunning: true,
    description:
        'Run the application for development: the server, restarted when its files change, a queue worker, the WebSocket server, Vite and mimar types.',
    flags: {
        host: flag.string('The address the server listens on (SERVER_HOST).').optional(),
        port: flag.number('The port the server listens on (SERVER_PORT).').optional(),
        vite: flag.boolean("Run Vite's development server when there is a vite.config; --no-vite leaves it out.").default(true),
        queue: flag.boolean('Run a queue worker when QUEUE_CONNECTION is not sync; --no-queue leaves it out.').default(true),
        reverb: flag.boolean('Run the WebSocket server when BROADCAST_CONNECTION is reverb; --no-reverb leaves it out.').default(true),
    },
    run({ flags, io }) {
        const application = currentApplication('mimar dev') as Application
        const queues = application.resolve(QueueManager)
        return runDevelopment({
            root: application.basePath,
            hotFile: application.config.vite.hotFile,
            host: flags.host,
            port: flags.port,
            vite: flags.vite,
            queue: flags.queue && !queues.isSync(queues.config.default),
            reverb: flags.reverb && application.config.broadcasting.connection === 'reverb' && application.config.reverb.apps.length > 0,
            io,
        })
    },
})
