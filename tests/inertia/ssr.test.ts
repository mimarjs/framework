// Server-side rendering of first visits: in render workers that load the server bundle, or through Vite's development
// server while it runs. Whatever goes wrong (a render that throws, hangs, or kills its worker; a missing or broken
// bundle; an unreachable endpoint), the request still succeeds with the page left for the browser, and the failure is
// reported once.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { Application } from 'mimarjs'
import type { HttpRequest } from 'mimarjs/http'
import { inertia, type InertiaOptions } from 'mimarjs/inertia'
import { type LogFake, LogManager } from 'mimarjs/log'
import type { RouteFile } from 'mimarjs/routing'
import { createTestApp, type TestApplication, type TestResponse } from 'mimarjs/testing'
import { head, type ViewRenderEvent, viewRenderChannel } from 'mimarjs/view'
import { RenderPool } from '../../src/inertia/ssr.ts'
import { fixture, inertiaApp } from './app.ts'

const folder = mkdtempSync(join(tmpdir(), 'mimar-ssr-'))
after(() => rmSync(folder, { recursive: true, force: true }))

function bundle(name: string, code: string): string {
    const path = join(folder, name)
    writeFileSync(path, code)
    return path
}

/** A server bundle whose render does what the page's `mode` prop says. */
const pages = bundle(
    'pages.mjs',
    `import { threadId } from 'node:worker_threads'

export default async function render(page) {
    const { mode, title } = page.props
    if (mode === 'throw') throw new ReferenceError('window is not defined')
    if (mode === 'hang') for (;;) {}
    if (mode === 'exit') process.exit(3)
    if (mode === 'late') {
        setTimeout(() => { throw new Error('a timer threw') })
        return new Promise(() => {})
    }
    if (mode === 'slow') await new Promise((resolve) => setTimeout(resolve, 250))
    if (mode === 'held') {
        await new Promise((resolve) => {
            const channel = new BroadcastChannel('mimar-ssr-held')
            channel.onmessage = () => {
                channel.close()
                resolve()
            }
            channel.postMessage('started')
        })
    }
    if (mode === 'wrong') return { body: 42 }
    return {
        head: ['<title data-inertia="title">' + title + '</title>', '<meta name="description" content="From the page" data-inertia="description">'],
        body: '<script data-page="app" type="application/json">' + JSON.stringify(page) + '</script><div data-server-rendered="true" id="app"><h1>' + title + '</h1><p>thread ' + threadId + '</p></div>',
    }
}
`,
)

const routes: RouteFile = (route) => {
    route.get('/', (request: HttpRequest) => {
        head.merge({ title: 'Acme', description: 'From the server', robots: 'noindex' })
        return inertia.render('Home', { title: 'Hello', mode: request.url.searchParams.get('mode') ?? 'ok' })
    })
    route.get('/admin', () => inertia.render('Home', { title: 'Admin', mode: 'ok' }))
}

function ssrApp(env: Record<string, string> = {}, options: InertiaOptions = {}): Promise<TestApplication> {
    return inertiaApp(routes, {
        inertia: options,
        env: { INERTIA_SSR: 'true', INERTIA_SSR_BUNDLE: pages, INERTIA_SSR_WORKERS: '1', INERTIA_SSR_TIMEOUT: '1s', ...env },
    })
}

const errors = (logs: LogFake) => logs.records.filter((record) => record.level === 'error').length
const rendered = (response: TestResponse) => response.text.includes('data-server-rendered="true"')
const thread = (response: TestResponse) => Number(/thread (\d+)/.exec(response.text)?.[1])

/**
 * The test's end of the channel a `held` render waits on: the render says when it has started, and finishes when the
 * test releases it. A worker renders one page at a time, so a release finishes the page its worker is rendering.
 */
function heldRenders() {
    const channel = new BroadcastChannel('mimar-ssr-held')
    const starts: PromiseWithResolvers<void>[] = []
    const nth = (index: number) => (starts[index] ??= Promise.withResolvers<void>())
    let arrived = 0
    let awaited = 0
    channel.onmessage = () => nth(arrived++).resolve()
    return {
        /** Resolves once the next held render has started. */
        started: () => nth(awaited++).promise,
        release: () => channel.postMessage('release'),
        close: () => channel.close(),
    }
}

/** Resolves when the next page goes to a render worker: from then it is in the pool, rendering or waiting its turn. */
function nextWorkerRender(): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>()
    const handler = (message: unknown) => {
        if ((message as ViewRenderEvent).via !== 'worker') return
        viewRenderChannel.start.unsubscribe(handler)
        resolve()
    }
    viewRenderChannel.start.subscribe(handler)
    return promise
}

/** The browser's mount element, with the page embedded: what a first visit gets without server rendering. */
function leftToBrowser(response: TestResponse): void {
    response.assertOk().assertInertia('Home', (page) => page.where('title', 'Hello'))
    assert.ok(!rendered(response), 'the page was not rendered on the server')
    assert.match(response.text, /<div id="app"><\/div>/)
}

describe('rendering in workers', () => {
    const apps: TestApplication[] = []
    const start = async (env: Record<string, string> = {}, options: InertiaOptions = {}) => {
        const app = await ssrApp(env, options)
        apps.push(app)
        return app
    }
    after(async () => {
        for (const app of apps) await app.app.close()
    })

    test('a first visit gets the page rendered on the server: its markup in the body, its tags in the head', async () => {
        const app = await start()
        const response = await app.get('/')
        response.assertOk().assertInertia('Home', (page) => page.where('title', 'Hello'))
        assert.ok(rendered(response))
        assert.match(response.text, /<div data-server-rendered="true" id="app"><h1>Hello<\/h1>/)
        assert.match(response.text, /<title data-inertia="title">Hello<\/title>/)
    })

    test("the page's head tags take the place of head()'s title and meta tags of the same name; head()'s others stay", async () => {
        const app = await start()
        const text = (await app.get('/')).text
        assert.equal(text.match(/<title/g)?.length, 1, text)
        assert.doesNotMatch(text, /<title>Acme<\/title>/)
        assert.equal(text.match(/name="description"/g)?.length, 1, text)
        assert.match(text, /<meta name="description" content="From the page" data-inertia="description">/)
        assert.match(text, /<meta name="robots" content="noindex">/)
    })

    test('without server rendering, head() gives the head tags as before', async () => {
        const app = await start({ INERTIA_SSR: 'false' })
        const text = (await app.get('/')).text
        assert.match(text, /<title>Acme<\/title>/)
        assert.match(text, /<meta name="description" content="From the server">/)
    })

    test('an Inertia visit gets JSON: nothing is rendered on the server', async () => {
        const app = await start()
        const response = await app.get('/', { headers: { 'x-inertia': 'true' } })
        response.assertOk().assertHeader('x-inertia', 'true')
        assert.equal(response.json<{ component: string }>().component, 'Home')
    })

    test('a render that throws leaves the page to the browser, is reported, and the worker renders the next page', async () => {
        const app = await start()
        const logs = app.resolve(LogManager).fake()
        const first = await app.get('/')
        leftToBrowser(await app.get('/?mode=throw'))
        logs.assertLogged('error', /Server-side rendering of Home failed, so the browser renders the page: window is not defined/)
        assert.equal(errors(logs), 1)
        const next = await app.get('/')
        assert.ok(rendered(next))
        assert.equal(thread(next), thread(first), 'the same worker')
    })

    test('a render that returns something else than { head, body } is a failed render', async () => {
        const app = await start()
        const logs = app.resolve(LogManager).fake()
        leftToBrowser(await app.get('/?mode=wrong'))
        logs.assertLogged('error', /returned something other than \{ head: string\[\], body: string \}/)
    })

    test('a render that hangs falls back after INERTIA_SSR_TIMEOUT; its worker is stopped and a new one renders', async () => {
        const app = await start({ INERTIA_SSR_TIMEOUT: '300ms' })
        const logs = app.resolve(LogManager).fake()
        const first = await app.get('/')
        const started = performance.now()
        leftToBrowser(await app.get('/?mode=hang'))
        assert.ok(performance.now() - started < 3000, 'the request did not wait for the render')
        logs.assertLogged('error', /Server-side rendering of Home took longer than 300 ms \(INERTIA_SSR_TIMEOUT\)/)
        const next = await app.get('/')
        assert.ok(rendered(next))
        assert.notEqual(thread(next), thread(first), 'a new worker')
    })

    test('a worker that exits or throws while rendering is replaced', async () => {
        const app = await start()
        const logs = app.resolve(LogManager).fake()
        const first = await app.get('/')
        leftToBrowser(await app.get('/?mode=exit'))
        logs.assertLogged('error', /The render worker stopped while rendering Home \(exit code 3\)/)
        const second = await app.get('/')
        assert.ok(rendered(second))
        assert.notEqual(thread(second), thread(first))
        leftToBrowser(await app.get('/?mode=late'))
        logs.assertLogged('error', /The render worker stopped while rendering Home \(it threw Error: a timer threw\)/)
        const third = await app.get('/')
        assert.ok(rendered(third))
        assert.notEqual(thread(third), thread(second))
    })

    test('pages wait their turn for a worker, and a page that waits too long goes to the browser', { timeout: 10_000 }, async (t) => {
        const app = await start({ INERTIA_SSR_TIMEOUT: '400ms' })
        const logs = app.resolve(LogManager).fake()
        // The worker starts first, so its start is no part of any page's wait.
        const warm = await app.get('/')
        assert.ok(rendered(warm))
        // From here the pool's timeouts move only with the test, and a held render finishes only when it is released.
        t.mock.timers.enable({ apis: ['setTimeout'] })
        const held = heldRenders()
        const send = async (path: string) => {
            const reached = nextWorkerRender()
            const response = app.get(path)
            await reached
            return { response }
        }
        try {
            const first = await send('/?mode=held')
            const second = await send('/?mode=held')
            const third = await send('/')
            await held.started()
            t.mock.timers.tick(399)
            held.release()
            assert.ok(rendered(await first.response))
            // The second page waited 399 ms for the worker; its render has the whole timeout from now.
            await held.started()
            t.mock.timers.tick(1)
            leftToBrowser(await third.response)
            logs.assertLogged(
                'error',
                /Server-side rendering of Home waited longer than 400 ms \(INERTIA_SSR_TIMEOUT\) for a render worker/,
            )
            held.release()
            assert.ok(rendered(await second.response))
            assert.equal(new Set([warm, await first.response, await second.response].map(thread)).size, 1, 'one worker rendered them')
        } finally {
            held.close()
        }
    })

    test('a missing bundle is reported once, and every page goes to the browser', async () => {
        const app = await start({ INERTIA_SSR_BUNDLE: join(folder, 'missing.mjs') })
        const logs = app.resolve(LogManager).fake()
        leftToBrowser(await app.get('/'))
        leftToBrowser(await app.get('/'))
        assert.equal(errors(logs), 1)
        logs.assertLogged('error', /INERTIA_SSR is on, but there is no server bundle \(.*missing\.mjs\)\. Build it with `vite build --ssr`/)
    })

    test('a bundle without a render function is reported once, and every page goes to the browser', async () => {
        const app = await start({ INERTIA_SSR_BUNDLE: bundle('number.mjs', 'export default 42\n') })
        const logs = app.resolve(LogManager).fake()
        leftToBrowser(await app.get('/'))
        leftToBrowser(await app.get('/'))
        assert.equal(errors(logs), 1)
        logs.assertLogged(
            'error',
            /could not be loaded, so the browser renders every page until the application restarts: Its default export is a number, not the render function/,
        )
    })

    test('a bundle that throws while loading is reported once', async () => {
        const app = await start({ INERTIA_SSR_BUNDLE: bundle('throws.mjs', "throw new Error('document is not defined')\n") })
        const logs = app.resolve(LogManager).fake()
        leftToBrowser(await app.get('/'))
        leftToBrowser(await app.get('/'))
        assert.equal(errors(logs), 1)
        logs.assertLogged('error', /could not be loaded.*: document is not defined/)
    })

    test("the middleware's ssr option leaves pages to the browser", async () => {
        const app = await start({}, { ssr: (request) => request.url.pathname !== '/admin' })
        assert.ok(rendered(await app.get('/')))
        assert.ok(!rendered(await app.get('/admin')))
        const off = await start({}, { ssr: false })
        leftToBrowser(await off.get('/'))
    })

    test('the bundle is found where vite build --ssr writes it', async () => {
        const app = await start({ INERTIA_SSR_BUNDLE: '' })
        const logs = app.resolve(LogManager).fake()
        leftToBrowser(await app.get('/'))
        logs.assertLogged(
            'error',
            /no server bundle \(bootstrap\/ssr\/ssr\.js, bootstrap\/ssr\/ssr\.mjs, bootstrap\/ssr\/app\.js, bootstrap\/ssr\/app\.mjs\)/,
        )
    })

    test('mimar:view.render traces each render, and its failure', async () => {
        const app = await start()
        const events: string[] = []
        const handlers = {
            start: (message: unknown) => events.push(`start ${(message as ViewRenderEvent).name} ${(message as ViewRenderEvent).via}`),
            asyncEnd: (message: unknown) => events.push(`end ${(message as ViewRenderEvent).renderer}`),
            error: (message: unknown) => events.push(`error ${((message as { error: Error }).error as Error).message.slice(0, 32)}`),
        }
        viewRenderChannel.subscribe(handlers as never)
        try {
            await app.get('/')
            app.resolve(LogManager).fake()
            await app.get('/?mode=throw')
        } finally {
            viewRenderChannel.unsubscribe(handlers as never)
        }
        assert.deepEqual(events, [
            'start Home worker',
            'end inertia',
            'start Home worker',
            'error Server-side rendering of Home fa',
            'end inertia',
        ])
    })
})

describe('the render pool', () => {
    test('starts a thread per waiting page up to its size, and closing stops them all', async () => {
        const pool = new RenderPool(pages, 'pages.mjs', 2, 2000)
        assert.equal(pool.threads, 0, 'threads start when a page needs one')
        const page = { component: 'Home', props: { title: 'Hi', mode: 'slow' } }
        const results = await Promise.all([pool.render(page, 'Home'), pool.render(page, 'Home'), pool.render(page, 'Home')])
        assert.ok(results.every((result) => result?.body.includes('<h1>Hi</h1>')))
        assert.equal(pool.threads, 2)
        await pool.close()
        assert.equal(pool.threads, 0)
        assert.equal(await pool.render(page, 'Home'), null, 'a closed pool renders nothing')
    })
})

describe("rendering through Vite's development server", () => {
    let vite: Server
    let hotFile: string
    const received: { component: string; props: Record<string, unknown> }[] = []
    const apps: TestApplication[] = []

    before(async () => {
        // Stands in for Vite's development server with Inertia's endpoint.
        vite = createServer(async (request, response) => {
            let text = ''
            for await (const chunk of request) text += chunk
            if (request.method !== 'POST' || request.url !== '/__inertia_ssr') return response.writeHead(404).end()
            const page = JSON.parse(text) as { component: string; props: Record<string, unknown> }
            received.push(page)
            const reply = (status: number, body: unknown) =>
                response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
            const mode = page.props.mode
            if (mode === 'throw') return reply(500, { error: 'window is not defined', type: 'browser-api' })
            if (mode === 'warming') return reply(200, null)
            if (mode === 'missing') return response.writeHead(404).end()
            if (mode === 'hang') return
            reply(200, { head: ['<title data-inertia="">From Vite</title>'], body: '<div data-server-rendered="true" id="app">Vite</div>' })
        })
        await new Promise<void>((resolve) => vite.listen(0, '127.0.0.1', resolve))
        hotFile = join(folder, 'hot')
        writeFileSync(hotFile, `http://127.0.0.1:${(vite.address() as AddressInfo).port}`)
    })

    after(async () => {
        for (const app of apps) await app.app.close()
        vite.closeAllConnections()
        await new Promise((resolve) => vite.close(resolve))
    })

    async function devApp(env: Record<string, string> = {}): Promise<TestApplication> {
        const application = Application.configure({ basePath: fixture })
            .withMiddleware((middleware) => {
                middleware.web.append(inertia.middleware())
            })
            .withRouting((routing) => {
                routing.web(routes)
            })
            .create()
        const app = await createTestApp(application, {
            env: { LOG_CHANNEL: 'null', INERTIA_SSR: 'true', INERTIA_SSR_TIMEOUT: '300ms', VITE_HOT_FILE: hotFile, ...env },
        })
        apps.push(app)
        return app
    }

    test('while it runs, a first visit is rendered by its endpoint with the page object', async () => {
        const app = await devApp()
        const response = await app.get('/')
        response.assertOk()
        assert.match(response.text, /<div data-server-rendered="true" id="app">Vite<\/div>/)
        assert.match(response.text, /<title data-inertia="">From Vite<\/title>/)
        const page = received.at(-1)!
        assert.equal(page.component, 'Home')
        assert.equal(page.props.title, 'Hello')
    })

    test('a failed render, a missing endpoint and a timeout leave the page to the browser and are reported', async () => {
        const app = await devApp()
        const logs = app.resolve(LogManager).fake()
        assert.ok(!rendered(await app.get('/?mode=throw')))
        logs.assertLogged('error', /Server-side rendering of Home failed, so the browser renders the page: window is not defined/)
        assert.ok(!rendered(await app.get('/?mode=missing')))
        logs.assertLogged('error', /Vite's development server does not render pages \(.*\/__inertia_ssr is not found\)/)
        assert.ok(!rendered(await app.get('/?mode=hang')))
        logs.assertLogged('error', /Server-side rendering of Home took longer than 300 ms/)
    })

    test('while its endpoint warms up (it answers null), the page goes to the browser without a report', async () => {
        const app = await devApp()
        const logs = app.resolve(LogManager).fake()
        assert.ok(!rendered(await app.get('/?mode=warming')))
        assert.equal(errors(logs), 0)
    })
})
