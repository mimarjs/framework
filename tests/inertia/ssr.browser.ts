// Server-side rendering with the official React adapter, in Chromium. A copy of tests/fixtures/inertia-app is built
// twice with Vite (the browser bundle and the server bundle, through Inertia's createServer() and the mimar plugin),
// and served by the application with INERTIA_SSR on: the page arrives rendered, React hydrates it without a warning,
// and the client takes over the visits.
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { after, before, describe, test } from 'node:test'
import react from '@vitejs/plugin-react'
import laravel from 'laravel-vite-plugin'
import { Application } from 'mimarjs'
import type { HttpRequest } from 'mimarjs/http'
import { inertia } from 'mimarjs/inertia'
import { LogManager } from 'mimarjs/log'
import type { RouteFile } from 'mimarjs/routing'
import { createTestApp, type TestApplication } from 'mimarjs/testing'
import mimar from 'mimarjs/vite'
import { type Browser, chromium, type Page } from 'playwright-core'
import { build, createServer as createViteServer } from 'vite'
import { fixture } from './app.ts'

const root = mkdtempSync(join(tmpdir(), 'mimar-inertia-ssr-'))
cpSync(fixture, root, { recursive: true })
// The pages import react and @inertiajs/react, the framework's development dependencies; the server bundle too.
symlinkSync(join(import.meta.dirname, '../../node_modules'), join(root, 'node_modules'), 'junction')

const users = [
    { id: 1, name: 'Ada' },
    { id: 2, name: 'Grace' },
]

const routes: RouteFile = (route) => {
    route.get('/', () => inertia.render('Home', { greeting: 'Hello from Mimar' }))
    route.get('/users', () => inertia.render('Users/Index', { users }))
    route.get('/users/{id}', (request: HttpRequest<{ id: string }>) =>
        inertia.render('Users/Show', { user: users.find((user) => user.id === Number(request.param('id'))) }),
    )
}

let app: TestApplication
let server: Server
let browser: Browser
let base: string

before(async () => {
    // laravel-vite-plugin takes its directories from the working directory, as `npm run build` does.
    const startedIn = process.cwd()
    process.chdir(root)
    try {
        const plugins = () => [laravel({ input: 'resources/js/app.tsx', ssr: 'resources/js/ssr.tsx' }), mimar(), react()]
        await build({ root, configFile: false, logLevel: 'silent', plugins: plugins() })
        await build({ root, configFile: false, logLevel: 'silent', plugins: plugins(), build: { ssr: true } })
    } finally {
        process.chdir(startedIn)
    }
    // Without "type": "module" in the fixture's package.json, Vite names the ES module bundle ssr.mjs.
    assert.ok(existsSync(join(root, 'bootstrap/ssr/ssr.mjs')), 'vite build --ssr wrote the server bundle')
    const application = Application.configure({ basePath: root })
        .withMiddleware((middleware) => {
            middleware.web.append(inertia.middleware({ share: () => ({ appName: 'Fixture' }) }))
        })
        .withRouting((routing) => {
            routing.web(routes)
        })
        .create()
    app = await createTestApp(application, { env: { LOG_CHANNEL: 'null', INERTIA_SSR: 'true', INERTIA_SSR_WORKERS: '2' } })
    server = createServer(app.app.http.listener)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    browser = await chromium.launch()
})

after(async () => {
    await browser?.close()
    await new Promise((resolve) => server?.close(resolve))
    await app?.app.close()
    rmSync(root, { recursive: true, force: true })
})

/** A fresh browser session on `path`, with every console warning and error and every page error it shows. */
async function open(path: string, javaScript = true): Promise<{ page: Page; problems: string[]; visits: string[] }> {
    const context = await browser.newContext({ javaScriptEnabled: javaScript })
    const page = await context.newPage()
    const problems: string[] = []
    const visits: string[] = []
    page.on('console', (message) => {
        if (message.type() === 'error' || message.type() === 'warning') problems.push(`${message.type()}: ${message.text()}`)
    })
    page.on('pageerror', (error) => problems.push(`page error: ${error.message}`))
    page.on('request', (request) => {
        if (request.headers()['x-inertia'] === 'true') visits.push(new URL(request.url()).pathname)
    })
    await page.goto(base + path)
    return { page, problems, visits }
}

async function until(check: () => Promise<boolean>, what: string, timeout = 5000): Promise<void> {
    const stopAt = Date.now() + timeout
    while (Date.now() < stopAt) {
        if (await check().catch(() => false)) return
        await delay(25)
    }
    assert.fail(`Timed out waiting for ${what}.`)
}

describe('server-side rendering in the browser', () => {
    test('the first visit arrives rendered: the markup and the title are in the HTML', async () => {
        const logs = app.resolve(LogManager).fake()
        const html = await (await fetch(`${base}/users`)).text()
        assert.match(html, /<div data-server-rendered="true" id="app">/)
        assert.match(html, /<h1>Users<\/h1>/)
        assert.match(html, /<a href="\/users\/1"[^>]*>Ada<\/a>/)
        assert.match(html, /<title[^>]*>Users<\/title>/)
        assert.deepEqual(
            logs.records.filter((record) => record.level === 'error'),
            [],
        )
    })

    test('without JavaScript the page still shows', async () => {
        const { page } = await open('/users/2', false)
        assert.equal(await page.locator('h1').textContent(), 'Grace')
        assert.equal(await page.title(), 'Grace')
        await page.context().close()
    })

    test('React hydrates the page without a warning, and the client then makes the visits', async () => {
        const { page, problems, visits } = await open('/')
        assert.equal(await page.locator('h1').textContent(), 'Hello from Mimar')
        await page.getByRole('link', { name: 'Users' }).click()
        await until(async () => (await page.locator('h1').textContent()) === 'Users', 'the users page')
        assert.deepEqual(visits, ['/users'], 'the link was followed by the client, not by a page load')
        await page.getByRole('link', { name: 'Grace' }).click()
        await until(async () => (await page.title()) === 'Grace', 'the title of the user page')
        assert.deepEqual(problems, [])
        await page.context().close()
    })

    test('every page hydrates without a warning', async () => {
        for (const path of ['/', '/users', '/users/1']) {
            const { page, problems } = await open(path)
            // The scripts have loaded and run, hydration included.
            await page.waitForLoadState('networkidle')
            assert.deepEqual(problems, [], path)
            await page.context().close()
        }
    })
})

describe("server-side rendering through Vite's development server", () => {
    test('the page components being edited render the first visit, and the page hydrates without a warning', async () => {
        // laravel-vite-plugin refuses to start a development server on CI unless told it is meant.
        process.env.LARAVEL_BYPASS_ENV_CHECK = '1'
        const startedIn = process.cwd()
        process.chdir(root)
        const vite = await createViteServer({
            root,
            configFile: false,
            logLevel: 'silent',
            server: { host: '127.0.0.1', port: 0 },
            plugins: [laravel({ input: 'resources/js/app.tsx' }), mimar({ url: base, types: false }), react()],
        })
        let development: TestApplication | undefined
        let listener: Server | undefined
        try {
            await vite.listen()
            await until(async () => existsSync(join(root, 'public/hot')), 'the hot file')
            const hot = readFileSync(join(root, 'public/hot'), 'utf8').trim()
            const application = Application.configure({ basePath: root })
                .withMiddleware((middleware) => {
                    middleware.web.append(inertia.middleware({ share: () => ({ appName: 'Fixture' }) }))
                })
                .withRouting((routing) => {
                    routing.web(routes)
                })
                .create()
            development = await createTestApp(application, {
                env: { LOG_CHANNEL: 'null', INERTIA_SSR: 'true', INERTIA_SSR_TIMEOUT: '10s' },
            })
            const logs = development.resolve(LogManager).fake()
            listener = createServer(development.app.http.listener)
            await new Promise<void>((resolve) => listener!.listen(0, '127.0.0.1', resolve))
            const address = `http://127.0.0.1:${(listener.address() as AddressInfo).port}`
            const html = await (await fetch(`${address}/users/1`)).text()
            assert.match(html, /<div data-server-rendered="true" id="app"><main><h1>Ada<\/h1>/)
            assert.ok(html.includes(`${hot}/resources/js/app.tsx`), 'the scripts come from the development server')
            assert.deepEqual(
                logs.records.filter((record) => record.level === 'error'),
                [],
            )
            const context = await browser.newContext()
            const page = await context.newPage()
            const problems: string[] = []
            page.on('console', (message) => {
                if (message.type() === 'error' || message.type() === 'warning') problems.push(`${message.type()}: ${message.text()}`)
            })
            page.on('pageerror', (error) => problems.push(`page error: ${error.message}`))
            await page.goto(`${address}/users/1`)
            await page.getByRole('link', { name: 'All users' }).click()
            await until(async () => (await page.locator('h1').textContent()) === 'Users', 'the users page')
            assert.deepEqual(problems, [])
            await context.close()
        } finally {
            if (listener !== undefined) await new Promise((resolve) => listener!.close(resolve))
            await development?.app.close()
            await vite.close()
            rmSync(join(root, 'public/hot'), { force: true })
            process.chdir(startedIn)
        }
    })
})
