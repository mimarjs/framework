// Vite itself, with the official laravel-vite-plugin unchanged and the mimar plugin beside it, on a copy of
// tests/fixtures/vite-app: the production build, the SSR build and the development server all resolve the application's
// `app/…` imports through its exports map, and the tags vite() renders load what Vite made.
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createHttpServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { pathToFileURL } from 'node:url'
import laravel from 'laravel-vite-plugin'
import mimar, { Vite } from 'mimarjs/vite'
import { build, createServer, type ViteDevServer } from 'vite'

// laravel-vite-plugin refuses to start a development server on CI unless told it is meant.
process.env.LARAVEL_BYPASS_ENV_CHECK = '1'

const fixture = join(import.meta.dirname, '../fixtures/vite-app')
const root = mkdtempSync(join(tmpdir(), 'mimar-vite-app-'))
cpSync(fixture, root, { recursive: true })
// laravel-vite-plugin takes its directories from the working directory, as `npm run build` does.
const startedIn = process.cwd()
process.chdir(root)
after(() => {
    process.chdir(startedIn)
    rmSync(root, { recursive: true, force: true })
})

const input = ['resources/css/app.css', 'resources/js/app.ts', 'resources/js/admin.ts']
const quiet = { root, configFile: false as const, logLevel: 'silent' as const }

function assets(watch = true): Vite {
    return new Vite({ publicPath: join(root, 'public'), hotFile: join(root, 'public/hot'), buildDirectory: 'build', assetUrl: null, watch })
}

/** The URLs in the src and href attributes of rendered tags. */
function urls(tags: string): string[] {
    return [...tags.matchAll(/(?:src|href)="([^"]+)"/g)].map((match) => match[1]!)
}

describe('the production build', () => {
    before(async () => {
        await build({ ...quiet, plugins: [laravel({ input })] })
    })

    test('laravel-vite-plugin writes its manifest where vite() reads it, and every tag loads a built file', () => {
        assert.ok(existsSync(join(root, 'public/build/manifest.json')))
        const tags = String(assets().tags(['resources/css/app.css', 'resources/js/app.ts'], null))
        const files = urls(tags)
        assert.ok(files.length >= 4, tags)
        for (const url of files) assert.ok(existsSync(join(root, 'public', url)), `${url} was not built`)
        // The chunk app.ts shares with admin.ts is preloaded, with the stylesheet it imports; the page app.ts loads
        // later is not.
        assert.match(tags, /<link rel="modulepreload" href="\/build\/assets\/greet-[\w-]+\.js">/)
        assert.match(tags, /<link rel="stylesheet" href="\/build\/assets\/greet-[\w-]+\.css">/)
        assert.doesNotMatch(tags, /home-/)
    })

    test('the app/… imports were bundled: the shared chunk holds the code imported through the exports map', () => {
        const manifest = JSON.parse(readFileSync(join(root, 'public/build/manifest.json'), 'utf8')) as Record<string, { file: string }>
        const home = readFileSync(join(root, 'public/build', manifest['resources/js/pages/home.ts']!.file), 'utf8')
        assert.match(home, /url:[`"']\/[`"']/)
        const shared = Object.entries(manifest).find(([key]) => key.startsWith('_greet') && key.endsWith('.js'))
        assert.ok(shared !== undefined)
        assert.match(readFileSync(join(root, 'public/build', shared[1].file), 'utf8'), /Hello, /)
    })

    test('the SSR build resolves them too, and its bundle runs', async () => {
        await build({ ...quiet, plugins: [laravel({ input, ssr: 'resources/js/ssr.ts' })], build: { ssr: true } })
        const bundle = join(root, 'bootstrap/ssr/ssr.js')
        assert.ok(existsSync(bundle))
        const { render } = (await import(pathToFileURL(bundle).href)) as { render(): string }
        assert.equal(render(), '<a href="/">Hello, home</a>')
    })

    test("with the mimar plugin, Inertia's createServer() in a server build hands back the render function and starts nothing", async () => {
        await build({ ...quiet, plugins: [laravel({ input, ssr: 'resources/js/inertia-ssr.ts' }), mimar()], build: { ssr: true } })
        const bundle = join(root, 'bootstrap/ssr/inertia-ssr.js')
        // Nothing is left to import from @inertiajs (this copy has no node_modules, so importing it would fail).
        assert.doesNotMatch(readFileSync(bundle, 'utf8'), /@inertiajs/)
        const { default: render } = (await import(pathToFileURL(bundle).href)) as { default(page: object): Promise<unknown> }
        assert.deepEqual(await render({ component: 'Home' }), { head: [], body: '<div id="app">Home</div>' })
    })
})

describe('the development server', () => {
    let server: ViteDevServer
    let hot: string
    let app: Server
    let appUrl: string
    const listen = (port = 0) => new Promise<void>((resolve) => app.listen(port, '127.0.0.1', resolve))
    const stop = () =>
        new Promise<void>((resolve) => {
            app.close(() => resolve())
            app.closeAllConnections()
        })

    before(async () => {
        // Stands in for the application: its health route answers while it runs.
        app = createHttpServer((_request, response) => response.end('{"status":"up"}'))
        await listen()
        appUrl = `http://127.0.0.1:${(app.address() as AddressInfo).port}`
        server = await createServer({
            ...quiet,
            server: { host: '127.0.0.1', port: 0 },
            optimizeDeps: { noDiscovery: true, include: [] },
            plugins: [laravel({ input }), mimar({ url: appUrl, stopWindow: 300, startTimeout: 5000 })],
        })
        await server.listen()
        for (let tries = 0; tries < 100 && !existsSync(join(root, 'public/hot')); tries++)
            await new Promise((resolve) => setTimeout(resolve, 20))
        hot = readFileSync(join(root, 'public/hot'), 'utf8').trim()
    })

    after(async () => {
        await server.close()
        // laravel-vite-plugin removes the hot file when the process exits; this process goes on.
        rmSync(join(root, 'public/hot'), { force: true })
        if (app.listening) await stop()
    })

    test('laravel-vite-plugin writes the hot file, and vite() points at the server it names', async () => {
        assert.match(hot, /^http:\/\/127\.0\.0\.1:\d+$/)
        const tags = String(assets().tags(['resources/css/app.css', 'resources/js/app.ts'], null))
        assert.deepEqual(urls(tags), [`${hot}/@vite/client`, `${hot}/resources/css/app.css`, `${hot}/resources/js/app.ts`])
        for (const url of urls(tags)) assert.equal((await fetch(url)).status, 200, url)
    })

    test('the server resolves app/resources/… and app/generated/… through the exports map', async () => {
        const app = await (await fetch(`${hot}/resources/js/app.ts`)).text()
        assert.match(app, /from "\/resources\/js\/lib\/greet\.ts"/)
        const home = await (await fetch(`${hot}/resources/js/pages/home.ts`)).text()
        assert.match(home, /from "\/\.mimar\/routes\.ts"/)
        assert.equal((await fetch(`${hot}/.mimar/routes.ts`)).status, 200)
    })

    /** The HMR messages the server sends while `work` runs and `wait` ms after. */
    async function messages(work: () => Promise<void> | void, wait: number): Promise<{ type: string; at: number }[]> {
        const socket = new WebSocket(hot.replace(/^http/, 'ws'), 'vite-hmr')
        const seen: { type: string; at: number }[] = []
        await new Promise<void>((resolve) => {
            socket.onmessage = (event) => {
                const message = JSON.parse(String(event.data)) as { type: string }
                if (message.type === 'connected') resolve()
                else seen.push({ type: message.type, at: performance.now() })
            }
        })
        await work()
        await new Promise((resolve) => setTimeout(resolve, wait))
        socket.close()
        return seen
    }

    const touch = (path: string) => {
        mkdirSync(join(root, path, '..'), { recursive: true })
        writeFileSync(join(root, path), `export const savedAt = ${performance.now()}\n`)
    }

    test('a change to a server file reloads the page once the restarted server answers, not before', async () => {
        let back = 0
        const seen = await messages(async () => {
            touch('app/http/handlers/posts.ts')
            // What `node --watch` does: the old server stops, and the new one answers a moment later.
            await stop()
            await new Promise((resolve) => setTimeout(resolve, 400))
            await listen(Number(new URL(appUrl).port))
            back = performance.now()
        }, 600)
        const reloads = seen.filter((message) => message.type === 'full-reload')
        assert.equal(reloads.length, 1, JSON.stringify(seen))
        assert.ok(reloads[0]!.at >= back, `reloaded ${Math.round(back - reloads[0]!.at)} ms before the server was back`)
    })

    test('a change that restarts nothing reloads after the stop window', async () => {
        const seen = await messages(() => touch('routes/web.ts'), 900)
        assert.equal(seen.filter((message) => message.type === 'full-reload').length, 1, JSON.stringify(seen))
    })

    /** Posts a page object to the server-rendering endpoint, as the application does. */
    async function renderOn(base: string, page: object): Promise<{ status: number; body: unknown }> {
        const response = await fetch(`${base}/__inertia_ssr`, {
            method: 'POST',
            body: JSON.stringify(page),
            headers: { 'content-type': 'application/json' },
        })
        const text = await response.text()
        return { status: response.status, body: text === '' ? null : (JSON.parse(text) as unknown) }
    }

    test('the mimar plugin renders posted pages with the default export of resources/js/ssr.ts', async () => {
        assert.deepEqual(await renderOn(hot, { component: 'Home', props: {} }), {
            status: 200,
            body: {
                head: ['<title data-inertia="">Home</title>'],
                body: '<div data-server-rendered="true" id="app"><a href="/">Hello, home</a></div>',
            },
        })
        assert.deepEqual(await renderOn(hot, { component: 'Broken', props: {} }), { status: 500, body: { error: 'window is not defined' } })
    })

    test("with Inertia's own Vite plugin in the config, its endpoint is left to it", async () => {
        const other = await createServer({
            ...quiet,
            server: { host: '127.0.0.1', port: 0 },
            optimizeDeps: { noDiscovery: true, include: [] },
            plugins: [{ name: '@inertiajs/vite' }, mimar({ url: appUrl, types: false })],
        })
        await other.listen()
        try {
            const base = other.resolvedUrls!.local[0]!.replace(/\/$/, '')
            assert.equal((await renderOn(base, { component: 'Home', props: {} })).status, 404)
        } finally {
            await other.close()
        }
    })

    test('a change to browser code is left to Vite', async () => {
        const seen = await messages(() => touch('resources/js/unused.ts'), 600)
        assert.deepEqual(
            seen.filter((message) => message.type === 'full-reload'),
            [],
        )
    })
})

describe('the generated routes before a build', () => {
    // The browser code imports app/generated/routes from .mimar, which a fresh clone does not have.
    const main = join(root, 'main.ts')
    after(() => {
        rmSync(main, { force: true })
        cpSync(join(fixture, '.mimar'), join(root, '.mimar'), { recursive: true })
    })

    test('the mimar plugin runs `node main.ts types` before bundling, and a failure stops the build', async () => {
        const routes = "export const routes = { home: () => ({ url: '/written-before-the-build', method: 'get' as const }) }\n"
        writeFileSync(
            main,
            "import { mkdirSync, writeFileSync } from 'node:fs'\n" +
                "if (process.argv[2] === 'types') {\n" +
                "    mkdirSync('.mimar', { recursive: true })\n" +
                `    writeFileSync('.mimar/routes.ts', ${JSON.stringify(routes)})\n` +
                '}\n',
        )
        rmSync(join(root, '.mimar'), { recursive: true, force: true })
        await build({ ...quiet, plugins: [laravel({ input }), mimar()] })
        assert.equal(readFileSync(join(root, '.mimar/routes.ts'), 'utf8'), routes)
        const manifest = JSON.parse(readFileSync(join(root, 'public/build/manifest.json'), 'utf8')) as Record<string, { file: string }>
        assert.match(
            readFileSync(join(root, 'public/build', manifest['resources/js/pages/home.ts']!.file), 'utf8'),
            /written-before-the-build/,
        )

        writeFileSync(main, "console.error('The routes could not be read.')\nprocess.exit(1)\n")
        await assert.rejects(
            build({ ...quiet, plugins: [laravel({ input }), mimar()] }),
            /mimar types failed[\s\S]*The routes could not be read\./,
        )
        await build({ ...quiet, plugins: [laravel({ input }), mimar({ types: false })] })
    })
})
