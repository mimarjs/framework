// Server-side rendering of a first visit's page. In production the application's server bundle (`vite build --ssr`)
// runs in this process, on a small pool of worker threads, so rendering never blocks the request loop and there is no
// separate server to deploy. While Vite's development server runs, the page goes to its render endpoint instead, so the
// page components are the ones being edited. A render that fails, takes too long or loses its worker is reported, and
// the page goes out for the browser to render: server rendering never fails a request.
import { existsSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'
import { MimarError } from '../errors/index.ts'
import { viewRenderChannel } from '../view/index.ts'
import type { WorkerError, WorkerMessage } from './ssr-worker.ts'

/** A page rendered on the server: tags for `<head>`, and the markup that takes the place of the page's mount element. */
export interface RenderedPage {
    readonly head: readonly string[]
    readonly body: string
}

export interface ServerRenderingSettings {
    /** INERTIA_SSR. */
    readonly enabled: boolean
    /** INERTIA_SSR_WORKERS. */
    readonly workers: number
    /** INERTIA_SSR_TIMEOUT, in milliseconds. */
    readonly timeoutMs: number
    /** INERTIA_SSR_BUNDLE, from the project root; null for the first of `bundleCandidates` that exists. */
    readonly bundle: string | null
    readonly basePath: string
    /** Vite's development server, while it runs (the hot file's URL). */
    readonly hotUrl: () => string | null
    readonly report: (error: unknown) => void
}

/** Where `vite build --ssr` writes the bundle, in the order they are looked for. */
export const bundleCandidates: readonly string[] = Object.freeze([
    'bootstrap/ssr/ssr.js',
    'bootstrap/ssr/ssr.mjs',
    'bootstrap/ssr/app.js',
    'bootstrap/ssr/app.mjs',
])

/** The path Inertia's Vite plugin, and the `mimar()` plugin, serve renders at. */
export const developmentEndpoint = '/__inertia_ssr'

const workerFile = new URL(import.meta.url.endsWith('.ts') ? './ssr-worker.ts' : './ssr-worker.js', import.meta.url)

function fromWorker(error: WorkerError): Error {
    const rebuilt = new Error(error.message)
    rebuilt.name = error.name
    if (error.stack !== undefined) rebuilt.stack = error.stack
    return rebuilt
}

/** Renders pages on the server, through Vite's development server or the pool. One per application. */
export class ServerRenderer {
    readonly #settings: ServerRenderingSettings
    #pool: RenderPool | null = null
    #reportedMissing = false
    #reportedBroken = false

    constructor(settings: ServerRenderingSettings) {
        this.#settings = settings
    }

    get enabled(): boolean {
        return this.#settings.enabled
    }

    /** The rendered page, or null when the browser should render it: a failure is reported first. */
    async render(page: unknown, component: string): Promise<RenderedPage | null> {
        const hot = this.#settings.hotUrl()
        if (hot !== null) return this.#attempt(component, 'vite', () => this.#viaVite(hot, page, component))
        const pool = this.#poolFor()
        if (pool === null) return null
        return this.#attempt(component, 'worker', () => pool.render(page, component))
    }

    /** Stops the render workers. */
    async close(): Promise<void> {
        const pool = this.#pool
        this.#pool = null
        await pool?.close()
    }

    async #attempt(name: string, via: 'worker' | 'vite', work: () => Promise<RenderedPage | null>): Promise<RenderedPage | null> {
        try {
            return viewRenderChannel.hasSubscribers
                ? await viewRenderChannel.tracePromise(work, { name, renderer: 'inertia', via })
                : await work()
        } catch (error) {
            if ((error as MimarError).code === 'E_SSR_BUNDLE') {
                if (this.#reportedBroken) return null
                this.#reportedBroken = true
            }
            this.#settings.report(error)
            return null
        }
    }

    #poolFor(): RenderPool | null {
        if (this.#pool !== null) return this.#pool
        const { bundle, basePath } = this.#settings
        const candidates = bundle === null ? bundleCandidates : [bundle]
        const found = candidates.map((path) => (isAbsolute(path) ? path : join(basePath, path))).find((path) => existsSync(path))
        if (found === undefined) {
            if (!this.#reportedMissing) {
                this.#reportedMissing = true
                this.#settings.report(
                    new MimarError(
                        'E_SSR_BUNDLE',
                        `INERTIA_SSR is on, but there is no server bundle (${candidates.join(', ')}). Build it with \`vite build --ssr\`. Until then the browser renders every page.`,
                    ),
                )
            }
            return null
        }
        this.#pool = new RenderPool(found, relative(basePath, found).split(sep).join('/'), this.#settings.workers, this.#settings.timeoutMs)
        return this.#pool
    }

    async #viaVite(hot: string, page: unknown, component: string): Promise<RenderedPage | null> {
        const endpoint = `${hot.replace(/\/+$/, '')}${developmentEndpoint}`
        const { timeoutMs } = this.#settings
        let response: Response
        try {
            response = await fetch(endpoint, {
                method: 'POST',
                headers: { 'content-type': 'application/json', accept: 'application/json' },
                body: JSON.stringify(page),
                signal: AbortSignal.timeout(timeoutMs),
            })
        } catch (error) {
            if ((error as Error).name === 'TimeoutError') {
                throw new MimarError(
                    'E_SSR_TIMEOUT',
                    `Server-side rendering of ${component} took longer than ${timeoutMs} ms (INERTIA_SSR_TIMEOUT), so the browser renders the page.`,
                )
            }
            throw new MimarError(
                'E_SSR_FAILED',
                `Server-side rendering of ${component} could not reach Vite's development server at ${endpoint}, so the browser renders the page.`,
                { cause: error },
            )
        }
        if (response.status === 404) {
            await response.body?.cancel()
            throw new MimarError(
                'E_SSR_FAILED',
                `Vite's development server does not render pages (${endpoint} is not found), so the browser renders ${component}. Add resources/js/ssr.tsx for the mimar() plugin, or turn INERTIA_SSR off.`,
            )
        }
        const data = (await response.json().catch(() => undefined)) as
            | { head?: unknown; body?: unknown; error?: unknown }
            | null
            | undefined
        if (!response.ok) {
            const reason = typeof data?.error === 'string' ? data.error : `status ${response.status}`
            throw new MimarError('E_SSR_FAILED', `Server-side rendering of ${component} failed, so the browser renders the page: ${reason}`)
        }
        // Inertia's Vite plugin answers null while it loads the page components for the first time.
        if (data === null) return null
        const head = data?.head ?? []
        if (typeof data?.body !== 'string' || !Array.isArray(head) || !head.every((tag) => typeof tag === 'string')) {
            throw new MimarError(
                'E_SSR_FAILED',
                `Server-side rendering of ${component} failed, so the browser renders the page: Vite's development server answered something other than { head: string[], body: string }.`,
            )
        }
        return { head, body: data.body }
    }
}

interface Job {
    readonly page: unknown
    readonly component: string
    readonly resolve: (page: RenderedPage | null) => void
    readonly reject: (error: Error) => void
    timer: NodeJS.Timeout | undefined
    /** The worker rendering it; null while it waits for one. */
    worker: PoolWorker | null
}

interface PoolWorker {
    readonly thread: Worker
    ready: boolean
    job: Job | null
}

/**
 * Up to `size` worker threads, each with the bundle loaded, rendering one page at a time. Threads start when pages wait
 * for one. A page that waits longer than the timeout for a thread is not rendered; a render that outlasts it has its
 * thread stopped. A thread that stops is replaced by the next page that needs one. A bundle that cannot load fails
 * every render after it.
 */
export class RenderPool {
    readonly #bundle: string
    readonly #name: string
    readonly #size: number
    readonly #timeoutMs: number
    readonly #workers: PoolWorker[] = []
    readonly #queue: Job[] = []
    #broken: MimarError | null = null
    #closed = false

    /** `bundle` is its absolute path; `name` how messages call it. */
    constructor(bundle: string, name: string, size: number, timeoutMs: number) {
        this.#bundle = bundle
        this.#name = name
        this.#size = size
        this.#timeoutMs = timeoutMs
    }

    /** The threads running now: for tests. */
    get threads(): number {
        return this.#workers.length
    }

    render(page: unknown, component: string): Promise<RenderedPage | null> {
        if (this.#broken !== null) return Promise.reject(this.#broken)
        if (this.#closed) return Promise.resolve(null)
        return new Promise((resolve, reject) => {
            const job: Job = { page, component, resolve, reject, timer: undefined, worker: null }
            job.timer = setTimeout(() => this.#timedOut(job), this.#timeoutMs)
            this.#queue.push(job)
            this.#dispatch()
        })
    }

    async close(): Promise<void> {
        this.#closed = true
        for (const job of this.#queue.splice(0)) this.#settle(job, null)
        const workers = this.#workers.splice(0)
        for (const worker of workers) if (worker.job !== null) this.#settle(worker.job, null)
        await Promise.all(workers.map((worker) => worker.thread.terminate()))
    }

    #dispatch(): void {
        while (this.#queue.length > 0) {
            const idle = this.#workers.find((worker) => worker.ready && worker.job === null)
            if (idle === undefined) break
            const job = this.#queue.shift()!
            idle.job = job
            job.worker = idle
            // The wait for a thread and the render each have the timeout, so a long queue stops no thread that is working.
            clearTimeout(job.timer)
            job.timer = setTimeout(() => this.#timedOut(job), this.#timeoutMs)
            idle.thread.postMessage({ page: job.page })
        }
        const starting = this.#workers.filter((worker) => !worker.ready).length
        for (let count = starting; count < this.#queue.length && this.#workers.length < this.#size; count++) this.#start()
    }

    #start(): void {
        const thread = new Worker(workerFile, { workerData: { bundle: pathToFileURL(this.#bundle).href } })
        // Rendering never keeps the process alive on its own: the application's close() stops the threads.
        thread.unref()
        const worker: PoolWorker = { thread, ready: false, job: null }
        this.#workers.push(worker)
        thread.on('message', (message: WorkerMessage) => this.#received(worker, message))
        thread.on('error', (error: Error) => this.#lost(worker, `it threw ${error.name}: ${error.message}`))
        thread.on('exit', (code) => this.#lost(worker, `exit code ${code}`))
    }

    #received(worker: PoolWorker, message: WorkerMessage): void {
        if (message.type === 'ready') {
            worker.ready = true
            this.#dispatch()
            return
        }
        if (message.type === 'broken') {
            this.#break(
                new MimarError(
                    'E_SSR_BUNDLE',
                    `The server bundle ${this.#name} could not be loaded, so the browser renders every page until the application restarts: ${message.error.message}`,
                    { cause: fromWorker(message.error) },
                ),
            )
            return
        }
        const job = worker.job
        worker.job = null
        if (job !== null) {
            if (message.type === 'rendered') this.#settle(job, { head: message.head, body: message.body })
            else
                this.#settle(
                    job,
                    new MimarError(
                        'E_SSR_FAILED',
                        `Server-side rendering of ${job.component} failed, so the browser renders the page: ${message.error.message}`,
                        { cause: fromWorker(message.error) },
                    ),
                )
        }
        this.#dispatch()
    }

    /** A thread stopped on its own: its page goes to the browser, and the next page that needs a thread starts one. */
    #lost(worker: PoolWorker, reason: string): void {
        const index = this.#workers.indexOf(worker)
        if (index === -1) return
        this.#workers.splice(index, 1)
        if (this.#closed) return
        if (!worker.ready) {
            this.#break(
                new MimarError(
                    'E_SSR_BUNDLE',
                    `The server bundle ${this.#name} stopped its render worker while loading (${reason}), so the browser renders every page until the application restarts.`,
                ),
            )
            return
        }
        if (worker.job !== null) {
            this.#settle(
                worker.job,
                new MimarError(
                    'E_SSR_WORKER_EXITED',
                    `The render worker stopped while rendering ${worker.job.component} (${reason}), so the browser renders the page. A new worker takes its place.`,
                ),
            )
            worker.job = null
        }
        this.#dispatch()
    }

    #timedOut(job: Job): void {
        const worker = job.worker
        if (worker === null) {
            this.#queue.splice(this.#queue.indexOf(job), 1)
            this.#settle(
                job,
                new MimarError(
                    'E_SSR_TIMEOUT',
                    `Server-side rendering of ${job.component} waited longer than ${this.#timeoutMs} ms (INERTIA_SSR_TIMEOUT) for a render worker, so the browser renders the page.`,
                ),
            )
            return
        }
        // The thread may be stuck in a loop: stop it, and let the next page start another.
        worker.job = null
        this.#workers.splice(this.#workers.indexOf(worker), 1)
        void worker.thread.terminate()
        this.#settle(
            job,
            new MimarError(
                'E_SSR_TIMEOUT',
                `Server-side rendering of ${job.component} took longer than ${this.#timeoutMs} ms (INERTIA_SSR_TIMEOUT), so the browser renders the page. Its render worker was stopped; a new one takes its place.`,
            ),
        )
        this.#dispatch()
    }

    #break(error: MimarError): void {
        this.#broken = error
        for (const job of this.#queue.splice(0)) this.#settle(job, error)
        const workers = this.#workers.splice(0)
        for (const worker of workers) {
            if (worker.job !== null) this.#settle(worker.job, error)
            void worker.thread.terminate()
        }
    }

    #settle(job: Job, outcome: RenderedPage | null | Error): void {
        clearTimeout(job.timer)
        job.worker = null
        if (outcome instanceof Error) job.reject(outcome)
        else job.resolve(outcome)
    }
}
