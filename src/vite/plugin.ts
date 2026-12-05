// The Vite plugin for vite.config.ts. laravel-vite-plugin does the rest (the hot file, the manifest, the inputs); this
// plugin reloads the browser after a change to the server's own files, once the restarted server answers again.
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { matchesGlob, relative, sep } from 'node:path'
import type { Plugin, ViteDevServer } from 'vite'
import { createEnv, resolveEnvironment } from '../env/index.ts'

export interface MimarViteOptions {
    /**
     * The server's files, as globs from the project root. A change to one restarts the server (under
     * `node --watch main.ts`), and the browser reloads once it is back. Browser code under `resources/js` is Vite's own.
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

/**
 * The Vite plugin, beside laravel-vite-plugin in vite.config.ts:
 *
 * ```ts
 * plugins: [laravel({ input: ['resources/css/app.css', 'resources/js/app.tsx'] }), mimar(), react()]
 * ```
 */
export function mimar(options: MimarViteOptions = {}): Plugin {
    return {
        name: 'mimar',
        apply: 'serve',
        configureServer(server: ViteDevServer) {
            const root = server.config.root
            const patterns = options.watch ?? serverFiles
            const health = new URL(options.health ?? '/up', options.url ?? serverUrl(root))
            const stopWindow = options.stopWindow ?? 1000
            const startTimeout = options.startTimeout ?? 30_000
            let generation = 0
            let timer: NodeJS.Timeout | undefined

            const changed = (file: string) => {
                const path = relative(root, file).split(sep).join('/')
                if (path.startsWith('..') || !patterns.some((pattern) => matchesGlob(path, pattern))) return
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
                generation++
            })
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
