// A render worker: a thread that loads the application's server bundle once, then renders the pages it is sent, one at
// a time. Its default export is the render function: a page object in, `{ head, body }` out. The pool in ssr.ts runs
// these and replaces one that stops.
import { parentPort, workerData } from 'node:worker_threads'

/** What the pool sends: a page object, as JSON would carry it. */
export interface RenderRequest {
    readonly page: unknown
}

/** An error, as a message can carry it. */
export interface WorkerError {
    readonly name: string
    readonly message: string
    readonly stack: string | undefined
}

/** What the worker sends back. */
export type WorkerMessage =
    | { readonly type: 'ready' }
    | { readonly type: 'broken'; readonly error: WorkerError }
    | { readonly type: 'rendered'; readonly head: string[]; readonly body: string }
    | { readonly type: 'failed'; readonly error: WorkerError }

function describe(error: unknown): WorkerError {
    if (error instanceof Error) return { name: error.name, message: error.message, stack: error.stack }
    return { name: 'Error', message: String(error), stack: undefined }
}

const port = parentPort
if (port === null) throw new Error('ssr-worker.ts runs as a worker thread of the render pool.')
const send = (message: WorkerMessage) => port.postMessage(message)

/** Loads the bundle's render function, or says why it cannot. */
async function load(): Promise<((page: unknown) => unknown) | null> {
    try {
        const module = (await import((workerData as { bundle: string }).bundle)) as { default?: unknown }
        const exported = await module.default
        if (typeof exported !== 'function') {
            throw new TypeError(
                `Its default export is ${exported === undefined ? 'missing' : `a ${typeof exported}`}, not the render function. Export it: \`export default function render(page) { … }\`.`,
            )
        }
        return exported as (page: unknown) => unknown
    } catch (error) {
        send({ type: 'broken', error: describe(error) })
        return null
    }
}

const render = await load()
if (render !== null) send({ type: 'ready' })

port.on('message', async ({ page }: RenderRequest) => {
    if (render === null) return
    try {
        const result = (await render(page)) as { head?: unknown; body?: unknown } | null | undefined
        const head = result?.head ?? []
        if (typeof result?.body !== 'string' || !Array.isArray(head) || !head.every((tag) => typeof tag === 'string')) {
            throw new TypeError('The render function returned something other than { head: string[], body: string }.')
        }
        send({ type: 'rendered', head, body: result.body })
    } catch (error) {
        send({ type: 'failed', error: describe(error) })
    }
})
