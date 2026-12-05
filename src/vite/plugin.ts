// The Vite plugin for vite.config.ts. laravel-vite-plugin does the rest (the hot file, the manifest, the inputs); this
// plugin reloads the browser after a change to the server's own files, once the server `mimar dev` restarted answers
// again, keeps the browser's generated routes (`.mimar/routes.ts`) up to date by running `mimar types` (when Vite runs
// on its own, and before every build, since a fresh clone has none), and renders Inertia pages for the server while it runs (the `/__inertia_ssr` endpoint Inertia's own
// plugin serves too).
import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { type IncomingMessage, request as httpRequest, type ServerResponse } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { join, matchesGlob, relative, sep } from 'node:path'
import type { Logger, Plugin, ResolvedConfig, ViteDevServer } from 'vite'
import { createEnv, processEnvironment, resolveEnvironment } from '../env/index.ts'

export interface MimarViteOptions {
    /**
     * The server's files, as globs from the project root. A change to one restarts the server (under `mimar dev`), and
     * the browser reloads once it is back. Only code, JSON and `.env` files count, so a database file under `database/`
     * reloads nothing. Browser code under `resources/js` is Vite's own.
     */
    watch?: readonly string[]
    /** The health route to poll: the application's `health('/up')`. */
    health?: string
    /** The server's address. Default: SERVER_HOST and SERVER_PORT from the environment or `.env`, as the server reads them. */
    url?: string
    /** How long to wait for the old server to stop. A change that restarts nothing reloads after it. Default 1000 ms. */
    stopWindow?: number
    /** How long to wait for the new server to answer before reloading anyway. Default 30 000 ms. */
    startTimeout?: number
    /**
     * The files whose change writes `.mimar/routes.ts` again (`mimar types`, run with the application's main.ts), as
     * globs from the project root. It is also written when the development server starts and when a build starts, so
     * `vite build` works in a fresh clone. `false` turns it off. Under `mimar dev`, which writes the file itself, the
     * development server leaves it alone.
     */
    types?: readonly string[] | false
    /**
     * The server-rendering entry, from the project root: its default export renders a page object to
     * `{ head, body }`. While the development server runs, the application has first visits rendered by it, at
     * `/__inertia_ssr`. Default: the first of `resources/js/ssr.tsx`, `ssr.ts`, `ssr.jsx` and `ssr.js` that exists.
     * `false` turns the endpoint off. With Inertia's own Vite plugin in the config, that plugin serves the endpoint.
     */
    ssr?: string | false
}

/** The server's files: a change to one of them restarts the server. */
export const serverFiles: readonly string[] = Object.freeze([
    'app/**',
    'bootstrap/**',
    'config/**',
    'database/**',
    'lang/**',
    'routes/**',
    'resources/views/**',
    'main.ts',
    '.env',
])

/** The files that decide the routes: a change to one of them writes the browser's generated routes again. */
export const routeFiles: readonly string[] = Object.freeze(['app/http/handlers/**', 'routes/**', 'bootstrap/**'])

/** A server file's name: code, JSON (a translation catalogue) or `.env`. */
const serverFileName = /^\.env$|\.(?:[cm]?[jt]sx?|json)$/

/**
 * Whether `path`, from the project root with `/` separators, is one of the server's files: it matches one of
 * `patterns` and is code, JSON or `.env`. A database, a log or an editor's swap file under the same folders is not.
 */
export function isServerFile(path: string, patterns: readonly string[] = serverFiles): boolean {
    return serverFileName.test(path.slice(path.lastIndexOf('/') + 1)) && patterns.some((pattern) => matchesGlob(path, pattern))
}

/** Where the server-rendering entry is looked for, in this order. */
export const ssrEntries: readonly string[] = Object.freeze([
    'resources/js/ssr.tsx',
    'resources/js/ssr.ts',
    'resources/js/ssr.jsx',
    'resources/js/ssr.js',
])

/** Where the application posts a page to have it rendered while the development server runs. */
const ssrEndpoint = '/__inertia_ssr'

/**
 * Inertia's `createServer()` starts an HTTP server for the page renderer. Mimar renders in its own process, so in a
 * server build (and in development) it gives back the render function and starts nothing: the bundle's default export
 * is all the application needs. Inertia's own Vite plugin turns the entry into a `createServer()` call for production.
 */
const inertiaServer = /^@inertiajs\/(?:core|react|vue3|svelte)\/server$/
const inertiaServerId = '\0mimar:inertia-server'

/**
 * The Vite plugin, beside laravel-vite-plugin in vite.config.ts:
 *
 * ```ts
 * plugins: [laravel({ input: ['resources/css/app.css', 'resources/js/app.tsx'] }), mimar(), react()]
 * ```
 */
export function mimar(options: MimarViteOptions = {}): Plugin {
    let resolved: ResolvedConfig | undefined
    return {
        name: 'mimar',
        // Before Vite's own resolver, which would leave Inertia's server module to Node in a server build.
        enforce: 'pre',
        config() {
            // An alias, since Vite leaves other server imports of a package to Node in development, unseen by plugins.
            return { resolve: { alias: [{ find: inertiaServer, replacement: inertiaServerId }] } }
        },
        resolveId(source) {
            return source === inertiaServerId ? source : null
        },
        load(id) {
            return id === inertiaServerId ? 'export default function createServer(render) {\n    return render\n}\n' : null
        },
        configResolved(config) {
            resolved = config
        },
        buildStart() {
            // The browser code imports app/generated/routes, which is not committed: write it before the build resolves it.
            if (resolved?.command !== 'build' || options.types === false) return
            const root = resolved.root
            if (!existsSync(join(root, 'main.ts'))) return
            const result = spawnSync(process.execPath, [join(root, 'main.ts'), 'types'], { cwd: root, encoding: 'utf8' })
            if (result.status !== 0) {
                const reason = (result.stderr || result.error?.message || `exit code ${result.status}`).trim()
                this.error(`mimar types failed, so app/generated/routes could not be written for the build.\n${reason}`)
            }
        },
        configureServer(server: ViteDevServer) {
            const root = server.config.root
            const entry = options.ssr === false ? undefined : (options.ssr ?? ssrEntries.find((path) => existsSync(join(root, path))))
            const inertiaPlugin = server.config.plugins.some((plugin) => plugin.name === '@inertiajs/vite')
            if (entry !== undefined && !inertiaPlugin) {
                server.middlewares.use(ssrEndpoint, (request, response, next) => {
                    if (request.method !== 'POST') return next()
                    void renderPage(server, entry, request, response)
                })
            }
            const patterns = options.watch ?? serverFiles
            const health = new URL(options.health ?? '/up', options.url ?? serverUrl(root))
            const stopWindow = options.stopWindow ?? 1000
            const startTimeout = options.startTimeout ?? 30_000
            const typePatterns = options.types ?? routeFiles
            // `mimar dev` writes the routes itself, and says so in the environment of the processes it starts.
            const types = typePatterns === false || processEnvironment().MIMAR_DEV === '1' ? null : routeTypes(root, server.config.logger)
            let generation = 0
            let timer: NodeJS.Timeout | undefined
            let typesTimer: NodeJS.Timeout | undefined
            types?.run()

            const changed = (file: string) => {
                const path = relative(root, file).split(sep).join('/')
                if (path.startsWith('..')) return
                if (types !== null && typePatterns !== false && isServerFile(path, typePatterns)) {
                    clearTimeout(typesTimer)
                    typesTimer = setTimeout(() => types.run(), 50)
                }
                if (!isServerFile(path, patterns)) return
                clearTimeout(timer)
                // Several files saved together (a formatter, a branch switch) wait for one restart.
                timer = setTimeout(() => {
                    const current = ++generation
                    void restarted(health, stopWindow, startTimeout).then((back) => {
                        if (current !== generation) return
                        if (!back)
                            server.config.logger.warn(
                                `mimar: ${health.origin} did not answer within ${startTimeout} ms; reloading anyway.`,
                                { timestamp: true },
                            )
                        server.ws.send({ type: 'full-reload', path: '*' })
                    })
                }, 50)
            }
            server.watcher.on('change', changed)
            server.watcher.on('add', changed)
            server.watcher.on('unlink', changed)
            server.httpServer?.once('close', () => {
                clearTimeout(timer)
                clearTimeout(typesTimer)
                types?.stop()
                generation++
            })
        },
    }
}

/** Renders the posted page object with the entry's default export, as Inertia's Vite plugin does. */
async function renderPage(server: ViteDevServer, entry: string, request: IncomingMessage, response: ServerResponse): Promise<void> {
    const send = (status: number, body: unknown) => {
        response.statusCode = status
        response.setHeader('content-type', 'application/json')
        response.end(JSON.stringify(body))
    }
    let component = 'a page'
    try {
        let text = ''
        request.setEncoding('utf8')
        for await (const chunk of request) text += chunk
        const page = JSON.parse(text) as { component?: unknown }
        if (typeof page.component === 'string') component = page.component
        const module = await server.ssrLoadModule(entry)
        const render = await (module.default as unknown)
        if (typeof render !== 'function') {
            throw new TypeError(`${entry} has no default export that renders a page: \`export default function render(page) { … }\`.`)
        }
        send(200, await render(page))
    } catch (caught) {
        const error = caught instanceof Error ? caught : new Error(String(caught))
        server.ssrFixStacktrace(error)
        server.config.logger.error(`mimar: rendering ${component} on the server failed.\n${error.stack ?? error.message}`, {
            timestamp: true,
        })
        send(500, { error: error.message })
    }
}

/**
 * Runs `node main.ts types` in the project, one at a time: a change during a run runs it once more after. A failure is
 * a warning in Vite's output; the last file written stays. Does nothing in a project without main.ts.
 */
function routeTypes(root: string, logger: Logger): { run(): void; stop(): void } {
    let child: ChildProcess | null = null
    let again = false
    let stopped = false
    const run = (): void => {
        if (stopped || !existsSync(join(root, 'main.ts'))) return
        if (child !== null) {
            again = true
            return
        }
        let errors = ''
        const current = spawn(process.execPath, [join(root, 'main.ts'), 'types'], { cwd: root, stdio: ['ignore', 'ignore', 'pipe'] })
        child = current
        current.stderr?.on('data', (chunk: Buffer) => {
            errors += chunk.toString()
        })
        current.on('error', (error) => {
            errors += error.message
        })
        current.on('close', (code) => {
            child = null
            if (code !== 0 && !stopped) {
                logger.warn(`mimar: mimar types failed, so app/generated/routes is not up to date.\n${errors.trim()}`, { timestamp: true })
            }
            if (again) {
                again = false
                run()
            }
        })
    }
    return {
        run,
        stop(): void {
            stopped = true
            child?.kill()
        },
    }
}

/** The address the server listens on, read as the server reads it: the environment, then `.env`, then its defaults. */
function serverUrl(root: string): string {
    const env = createEnv(resolveEnvironment({ basePath: root }).values)
    const host = env.string('SERVER_HOST', '127.0.0.1')
    const port = env.number('SERVER_PORT', 8000)
    const reachable = host === '0.0.0.0' || host === '' ? '127.0.0.1' : host === '::' ? '::1' : host
    return `http://${reachable.includes(':') ? `[${reachable}]` : reachable}:${port}`
}

/**
 * Waits for the server to stop and answer again. Resolves true once it answers after stopping, or at once when it did
 * not stop within `stopWindow` (the change restarted nothing); false when it stopped and did not come back in time.
 */
async function restarted(health: URL, stopWindow: number, startTimeout: number): Promise<boolean> {
    const stopBy = performance.now() + stopWindow
    let stopped = false
    while (performance.now() < stopBy) {
        if (!(await answers(health))) {
            stopped = true
            break
        }
        await sleep(25)
    }
    if (!stopped) return true
    const startBy = performance.now() + startTimeout
    while (performance.now() < startBy) {
        if (await answers(health)) return true
        await sleep(50)
    }
    return false
}

/** Whether the server answers at all: a 503 from a failing health check still means it is up. A new connection each time. */
function answers(url: URL): Promise<boolean> {
    return new Promise((resolve) => {
        const answered = (response: { resume(): unknown }) => {
            response.resume()
            resolve(true)
        }
        // A local certificate is often self-signed; this only asks whether something answers.
        const request =
            url.protocol === 'https:'
                ? httpsRequest(url, { method: 'GET', agent: false, timeout: 1000, rejectUnauthorized: false }, answered)
                : httpRequest(url, { method: 'GET', agent: false, timeout: 1000 }, answered)
        request.on('timeout', () => request.destroy())
        request.on('error', () => resolve(false))
        request.end()
    })
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms))
}
