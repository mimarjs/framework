// The official Inertia client, through its React adapter, against a Mimar application in Chromium. A copy of
// tests/fixtures/inertia-app is built with Vite and served by the application, and the client drives it through visits,
// forms, a version change, partial reloads, deferred props, merges and infinite scroll.
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { after, before, describe, test } from 'node:test'
import react from '@vitejs/plugin-react'
import laravel from 'laravel-vite-plugin'
import { Application } from 'mimarjs'
import { type HttpRequest, redirect } from 'mimarjs/http'
import { inertia } from 'mimarjs/inertia'
import { Paginator } from 'mimarjs/model'
import type { RouteFile } from 'mimarjs/routing'
import { createTestApp, type TestApplication } from 'mimarjs/testing'
import { anyone, input, v } from 'mimarjs/validation'
import { type Browser, chromium, type Page } from 'playwright-core'
import { build } from 'vite'
import { fixture } from './app.ts'

const root = mkdtempSync(join(tmpdir(), 'mimar-inertia-app-'))
cpSync(fixture, root, { recursive: true })
// The pages import react and @inertiajs/react, the framework's development dependencies.
symlinkSync(join(import.meta.dirname, '../../node_modules'), join(root, 'node_modules'), 'junction')

let version = 'v1'
const users = [
    { id: 1, name: 'Ada' },
    { id: 2, name: 'Grace' },
]
const people = Array.from({ length: 40 }, (_, index) => ({ id: index + 1, name: `Person ${index + 1}` }))
const UserForm = input({ name: v.string().required() }).authorize(anyone)

const pageNumber = (request: HttpRequest) => Number(request.url.searchParams.get('page') ?? 1)

const routes: RouteFile = (route) => {
    route.get('/', () => inertia.render('Home', { greeting: 'Hello from Mimar' }))
    route.get('/users', () => inertia.render('Users/Index', { users }))
    route.post('/users', async (request: HttpRequest) => {
        const form = await request.validate(UserForm)
        users.push({ id: users.length + 1, name: form.name })
        inertia.flash({ toast: `Added ${form.name}.` })
        return redirect('/users')
    })
    route.get('/users/{id}', (request: HttpRequest<{ id: string }>) =>
        inertia.render('Users/Show', { user: users.find((user) => user.id === Number(request.param('id'))) }),
    )
    route.get('/partial-reloads', (request: HttpRequest) => {
        const foo = Number(request.url.searchParams.get('foo') ?? 0) + 1
        return inertia.render('PartialReloads', { foo, bar: () => foo + 1, baz: () => foo + 2 })
    })
    route.get('/dashboard', () =>
        inertia.render('Dashboard', {
            stats: inertia.defer(async () => {
                await delay(800)
                return { visits: 42 }
            }),
            activity: inertia.defer(() => ['Signed in', 'Posted'], { group: 'activity' }),
        }),
    )
    route.get('/feed', (request: HttpRequest) => {
        const page = pageNumber(request)
        const posts = [1, 2, 3].map((index) => ({ id: (page - 1) * 3 + index, text: `Post ${(page - 1) * 3 + index}` }))
        const messages = [
            { id: page, text: page === 1 ? 'Message 1' : `Message ${page} (edited)` },
            { id: page + 1, text: `Message ${page + 1}` },
        ]
        return inertia.render('Feed', {
            posts: inertia.merge(posts),
            notices: inertia.prepend([{ id: page, text: `Notice ${page}` }]),
            conversation: inertia.deepMerge({ messages, meta: { page } }, { matchOn: 'messages.id' }),
        })
    })
    route.get('/people', (request: HttpRequest) => {
        const page = pageNumber(request)
        const data = people.slice((page - 1) * 10, page * 10)
        return inertia.render('People', {
            people: inertia.scroll(new Paginator({ data, total: 40, perPage: 10, currentPage: page, path: '/people' })),
        })
    })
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
        await build({ root, configFile: false, logLevel: 'silent', plugins: [laravel({ input: 'resources/js/app.tsx' }), react()] })
    } finally {
        process.chdir(startedIn)
    }
    const application = Application.configure({ basePath: root })
        .withMiddleware((middleware) => {
            middleware.web.append(inertia.middleware({ version: () => version, share: () => ({ appName: 'Fixture' }) }))
        })
        .withRouting((routing) => {
            routing.web(routes)
        })
        .create()
    app = await createTestApp(application, { env: { LOG_CHANNEL: 'null' } })
    server = createServer(app.app.http.listener)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    browser = await chromium.launch()
})

after(async () => {
    await browser?.close()
    await new Promise((resolve) => server?.close(resolve))
    rmSync(root, { recursive: true, force: true })
})

interface Visit {
    readonly url: string
    readonly method: string
    readonly headers: Record<string, string>
}

/** A fresh browser session on `path`: the page, the Inertia requests it makes, and the errors it throws. */
async function open(path: string): Promise<{ page: Page; requests: Visit[]; errors: string[] }> {
    const context = await browser.newContext()
    const page = await context.newPage()
    const requests: Visit[] = []
    const errors: string[] = []
    page.on('request', (request) => {
        const headers = request.headers()
        if (headers['x-inertia'] === 'true') requests.push({ url: request.url(), method: request.method(), headers })
    })
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('console', (message) => {
        if (message.type() === 'error') errors.push(message.text())
    })
    await page.goto(base + path)
    return { page, requests, errors }
}

/**
 * Waits until `check` holds, polling: the client updates the page after its requests finish. A check that throws is
 * tried again, since reading the page fails while a full reload replaces the document.
 */
async function until(check: () => Promise<boolean>, what: string, timeout = 5000): Promise<void> {
    const stopAt = Date.now() + timeout
    let last: unknown
    while (Date.now() < stopAt) {
        try {
            if (await check()) return
        } catch (error) {
            last = error
        }
        await delay(25)
    }
    assert.fail(`Timed out waiting for ${what}.${last instanceof Error ? ` Last error: ${last.message}` : ''}`)
}

async function texts(page: Page, selector: string): Promise<string[]> {
    return (await page.locator(selector).allTextContents()).map((text) => text.trim())
}

async function shows(page: Page, selector: string, expected: string | readonly string[]): Promise<void> {
    const wanted = typeof expected === 'string' ? [expected] : [...expected]
    await until(
        async () => JSON.stringify(await texts(page, selector)) === JSON.stringify(wanted),
        `${selector} to show ${JSON.stringify(wanted)}`,
    )
}

describe('the React adapter against a Mimar application', { timeout: 60_000 }, () => {
    test('the first visit renders the page the server embedded, and links visit pages without reloading the document', async () => {
        const { page, requests, errors } = await open('/')
        await shows(page, 'h1', 'Hello from Mimar')
        assert.equal(await page.title(), 'Home')
        assert.equal(requests.length, 0)
        await page.evaluate(() => Object.assign(globalThis, { sameDocument: true }))
        await page.getByRole('link', { name: 'Users' }).click()
        await shows(page, 'h1', 'Users')
        await shows(page, '#users li', ['Ada', 'Grace'])
        assert.equal(new URL(page.url()).pathname, '/users')
        assert.equal(await page.title(), 'Users')
        assert.equal(await page.evaluate(() => (globalThis as { sameDocument?: boolean }).sameDocument), true)
        assert.equal(requests.length, 1)
        assert.equal(requests[0]!.headers['x-inertia-version'], 'v1')
        await page.getByRole('link', { name: 'Ada' }).click()
        await shows(page, 'h1', 'Ada')
        await page.goBack()
        await shows(page, 'h1', 'Users')
        assert.equal(await page.evaluate(() => (globalThis as { sameDocument?: boolean }).sameDocument), true)
        assert.deepStrictEqual(errors, [])
    })

    test('a form shows the validation errors of the redirect back, then the flash data of the next page', async () => {
        const { page, errors } = await open('/users')
        await page.getByRole('button', { name: 'Add' }).click()
        await until(async () => (await page.locator('#name-error').count()) === 1, 'the validation error')
        assert.match((await page.locator('#name-error').textContent()) ?? '', /name/i)
        await page.getByLabel('Name').fill('Linus')
        await page.getByRole('button', { name: 'Add' }).click()
        await shows(page, '#toast', 'Added Linus.')
        await shows(page, '#users li', ['Ada', 'Grace', 'Linus'])
        assert.equal(await page.locator('#name-error').count(), 0)
        assert.deepStrictEqual(errors, [])
    })

    test('a new asset version makes the next visit reload the whole page', async () => {
        const { page } = await open('/')
        await page.evaluate(() => Object.assign(globalThis, { sameDocument: true }))
        version = 'v2'
        try {
            await page.getByRole('link', { name: 'Users' }).click()
            await shows(page, 'h1', 'Users')
            assert.equal(new URL(page.url()).pathname, '/users')
            assert.equal(await page.evaluate(() => (globalThis as { sameDocument?: boolean }).sameDocument), undefined)
        } finally {
            version = 'v1'
        }
    })

    test('partial reloads ask for some props and keep the others', async () => {
        const { page, requests, errors } = await open('/partial-reloads')
        const values = async () => [
            await page.locator('#foo').textContent(),
            await page.locator('#bar').textContent(),
            await page.locator('#baz').textContent(),
        ]
        await until(async () => JSON.stringify(await values()) === '["Foo is 1","Bar is 2","Baz is 3"]', 'the first values')
        await page.getByRole('button', { name: 'Only foo and bar' }).click()
        await until(async () => JSON.stringify(await values()) === '["Foo is 2","Bar is 3","Baz is 3"]', 'foo and bar to reload')
        assert.equal(requests.at(-1)!.headers['x-inertia-partial-component'], 'PartialReloads')
        assert.equal(requests.at(-1)!.headers['x-inertia-partial-data'], 'foo,bar')
        await page.getByRole('button', { name: 'Except foo and bar' }).click()
        await until(async () => JSON.stringify(await values()) === '["Foo is 2","Bar is 3","Baz is 5"]', 'baz to reload')
        assert.equal(requests.at(-1)!.headers['x-inertia-partial-except'], 'foo,bar')
        await page.getByRole('button', { name: 'Update all' }).click()
        await until(async () => JSON.stringify(await values()) === '["Foo is 3","Bar is 4","Baz is 5"]', 'every prop to reload')
        assert.equal(requests.at(-1)!.headers['x-inertia-partial-data'], undefined)
        assert.deepStrictEqual(errors, [])
    })

    test('deferred props show their fallback, then load in one request per group', async () => {
        const { page, requests, errors } = await open('/dashboard')
        await shows(page, 'h1', 'Dashboard')
        const embedded = JSON.parse((await page.locator('script[data-page="app"]').textContent()) ?? '{}') as { deferredProps?: unknown }
        assert.deepStrictEqual(embedded.deferredProps, { default: ['stats'], activity: ['activity'] })
        await shows(page, '#stats', '42 visits')
        await shows(page, '#activity li', ['Signed in', 'Posted'])
        const loads = requests.map((request) => request.headers['x-inertia-partial-data']).sort()
        assert.deepStrictEqual(loads, ['activity', 'stats'])
        assert.deepStrictEqual(errors, [])
    })

    test('the fallback of a slow deferred prop shows until it loads', async () => {
        const { page } = await open('/dashboard')
        await until(async () => (await page.getByText('Loading stats').count()) === 1, 'the fallback', 700)
        assert.equal(await page.locator('#stats').count(), 0)
        await shows(page, '#stats', '42 visits')
        assert.equal(await page.getByText('Loading stats').count(), 0)
    })

    test('merge props are appended, prepended and deep-merged by key, and a reset replaces them', async () => {
        const { page, requests, errors } = await open('/feed')
        await shows(page, '#posts li', ['Post 1', 'Post 2', 'Post 3'])
        await shows(page, '#notices li', ['Notice 1'])
        await shows(page, '#messages li', ['Message 1', 'Message 2'])
        await page.getByRole('button', { name: 'Load more' }).click()
        await shows(page, '#page', 'Page 2')
        await shows(page, '#posts li', ['Post 1', 'Post 2', 'Post 3', 'Post 4', 'Post 5', 'Post 6'])
        await shows(page, '#notices li', ['Notice 2', 'Notice 1'])
        await shows(page, '#messages li', ['Message 1', 'Message 2 (edited)', 'Message 3'])
        await page.getByRole('button', { name: 'Load more' }).click()
        await shows(page, '#page', 'Page 3')
        await shows(page, '#notices li', ['Notice 3', 'Notice 2', 'Notice 1'])
        await shows(page, '#messages li', ['Message 1', 'Message 2 (edited)', 'Message 3 (edited)', 'Message 4'])
        assert.equal((await texts(page, '#posts li')).length, 9)
        await page.getByRole('button', { name: 'Start over' }).click()
        await shows(page, '#page', 'Page 1')
        await shows(page, '#posts li', ['Post 1', 'Post 2', 'Post 3'])
        await shows(page, '#notices li', ['Notice 1'])
        await shows(page, '#messages li', ['Message 1', 'Message 2'])
        assert.equal(requests.at(-1)!.headers['x-inertia-reset'], 'posts,notices,conversation')
        assert.deepStrictEqual(errors, [])
    })

    test('infinite scroll appends the next pages as the list scrolls', async () => {
        const { page, requests, errors } = await open('/people')
        await until(async () => (await page.locator('.person').count()) === 10, 'the first page')
        await until(
            async () => {
                await page.mouse.wheel(0, 4000)
                return (await page.locator('.person').count()) === 40
            },
            'every page',
            15_000,
        )
        assert.equal((await texts(page, '.person')).at(-1), 'Person 40')
        const loads = requests.filter((request) => request.headers['x-inertia-infinite-scroll-merge-intent'] !== undefined)
        assert.deepStrictEqual(
            loads.map((request) => [
                new URL(request.url).searchParams.get('page'),
                request.headers['x-inertia-infinite-scroll-merge-intent'],
            ]),
            [
                ['2', 'append'],
                ['3', 'append'],
                ['4', 'append'],
            ],
        )
        assert.ok(loads.every((request) => request.headers['x-inertia-partial-data'] === 'people'))
        assert.deepStrictEqual(errors, [])
    })

    test('infinite scroll that starts on a later page prepends the previous page', async () => {
        const { page, requests, errors } = await open('/people?page=3')
        await until(async () => (await texts(page, '.person')).includes('Person 11'), 'the previous page')
        const names = await texts(page, '.person')
        assert.ok(names.indexOf('Person 11') < names.indexOf('Person 21'), names.join(', '))
        assert.ok(requests.some((request) => request.headers['x-inertia-infinite-scroll-merge-intent'] === 'prepend'))
        assert.deepStrictEqual(errors, [])
    })
})
