// The asset tags from a hot file and from a build manifest, without running Vite: the manifest below is the one Vite 8
// wrote for tests/fixtures/vite-app (two entries sharing a chunk that has its own stylesheet, and a dynamic import).
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { Application, MimarError } from 'mimarjs'
import { html as htmlResponse, json, type Middleware } from 'mimarjs/http'
import { createTestApp, defineTests } from 'mimarjs/testing'
import { html } from 'mimarjs/view'
import {
    isServerFile,
    routeFiles,
    Vite,
    ViteEntryNotFoundError,
    ViteManifestNotFoundError,
    type ViteOptions,
    vite,
    viteReactRefresh,
} from 'mimarjs/vite'

const manifest = {
    '_greet-42pexEom.js': { file: 'assets/greet-42pexEom.js', name: 'greet', css: ['assets/greet-InxKrC58.css'] },
    '_greet-InxKrC58.css': { file: 'assets/greet-InxKrC58.css', src: '_greet-InxKrC58.css' },
    'resources/css/app.css': { file: 'assets/app-DL65rIRg.css', src: 'resources/css/app.css', isEntry: true },
    'resources/js/admin.ts': {
        file: 'assets/admin-BeCFAvXx.js',
        src: 'resources/js/admin.ts',
        isEntry: true,
        imports: ['_greet-42pexEom.js'],
    },
    'resources/js/app.ts': {
        file: 'assets/app-6wDVKjCf.js',
        src: 'resources/js/app.ts',
        isEntry: true,
        imports: ['_greet-42pexEom.js'],
        dynamicImports: ['resources/js/pages/home.ts'],
        css: ['assets/app-InxKrC58.css'],
    },
    'resources/js/pages/home.ts': {
        file: 'assets/home-BM8dM0o4.js',
        src: 'resources/js/pages/home.ts',
        isDynamicEntry: true,
        imports: ['_greet-42pexEom.js', 'resources/js/app.ts'],
    },
    'resources/images/logo.svg': { file: 'assets/logo-Bd9a3k2X.svg', src: 'resources/images/logo.svg' },
}

const roots: string[] = []
after(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true })
})

/** A project folder with a public directory, and the manifest and hot file given. */
function project(files: { manifest?: object | string; at?: string; hot?: string } = {}): string {
    const root = mkdtempSync(join(tmpdir(), 'mimar-vite-'))
    roots.push(root)
    mkdirSync(join(root, 'public'))
    if (files.manifest !== undefined) write(root, files.at ?? 'public/build/manifest.json', files.manifest)
    if (files.hot !== undefined) write(root, 'public/hot', files.hot)
    return root
}

function write(root: string, path: string, contents: object | string): void {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), typeof contents === 'string' ? contents : JSON.stringify(contents))
}

function tags(root: string, options: Partial<ViteOptions> = {}): Vite {
    return new Vite({
        publicPath: join(root, 'public'),
        hotFile: join(root, 'public/hot'),
        buildDirectory: 'build',
        assetUrl: null,
        watch: true,
        ...options,
    })
}

describe('tags from the build manifest', () => {
    test('an entry brings its stylesheets, the imported chunk’s stylesheet before its own, a preload for the shared chunk, then its script', () => {
        const root = project({ manifest })
        assert.equal(
            String(tags(root).tags(['resources/css/app.css', 'resources/js/app.ts'], null)),
            [
                '<link rel="stylesheet" href="/build/assets/app-DL65rIRg.css">',
                '<link rel="stylesheet" href="/build/assets/greet-InxKrC58.css">',
                '<link rel="stylesheet" href="/build/assets/app-InxKrC58.css">',
                '<link rel="modulepreload" href="/build/assets/greet-42pexEom.js">',
                '<script type="module" src="/build/assets/app-6wDVKjCf.js"></script>',
            ].join('\n'),
        )
    })

    test('two entries sharing a chunk list it once, and a dynamic import is not preloaded', () => {
        const output = String(tags(project({ manifest })).tags(['resources/js/app.ts', 'resources/js/admin.ts'], null))
        assert.equal(output.split('greet-42pexEom.js').length - 1, 1)
        assert.equal(output.split('greet-InxKrC58.css').length - 1, 1)
        assert.ok(output.includes('admin-BeCFAvXx.js') && output.includes('app-6wDVKjCf.js'))
        assert.ok(!output.includes('home-BM8dM0o4.js'))
    })

    test('ASSET_URL prefixes the URLs and the build directory can be another', () => {
        const root = project({ manifest, at: 'public/assets/manifest.json' })
        const output = String(
            tags(root, { buildDirectory: 'assets', assetUrl: 'https://cdn.example.com/' }).tags(['resources/js/admin.ts'], null),
        )
        assert.ok(output.includes('<script type="module" src="https://cdn.example.com/assets/assets/admin-BeCFAvXx.js"></script>'), output)
    })

    test('an empty build directory gives /file, never //file', () => {
        const root = project({ manifest, at: 'public/manifest.json' })
        assert.ok(
            String(tags(root, { buildDirectory: '' }).tags(['resources/js/admin.ts'], null)).includes('src="/assets/admin-BeCFAvXx.js"'),
        )
    })

    test('Vite’s own manifest place is read first, laravel-vite-plugin’s when it is the only one', () => {
        const root = project({ manifest: { ...manifest, 'resources/js/admin.ts': { file: 'assets/admin-plugin.js', isEntry: true } } })
        assert.ok(String(tags(root).tags(['resources/js/admin.ts'], null)).includes('admin-plugin.js'))
        write(root, 'public/build/.vite/manifest.json', manifest)
        assert.ok(String(tags(root).tags(['resources/js/admin.ts'], null)).includes('admin-BeCFAvXx.js'))
    })

    test('an entry the manifest lacks names the fix', () => {
        const error = (() => {
            try {
                tags(project({ manifest })).tags(['resources/js/missing.ts'], null)
            } catch (caught) {
                return caught
            }
        })()
        assert.ok(error instanceof ViteEntryNotFoundError)
        assert.equal(
            error.message,
            'resources/js/missing.ts is not in the Vite manifest. Add it to `input` in vite.config.ts and run npm run build.',
        )
    })

    test('no manifest names the commands to run', () => {
        const root = project()
        assert.throws(
            () => tags(root).tags(['resources/js/app.ts'], null),
            (error: unknown) => {
                assert.ok(error instanceof ViteManifestNotFoundError)
                assert.equal(error.path, join(root, 'public/build/.vite/manifest.json'))
                assert.match(error.message, /Run npm run build, or npm run dev for the development server\.$/)
                return true
            },
        )
    })

    test('integrity hashes the manifest carries are added to their tags, stylesheets found by file', () => {
        const signed = structuredClone(manifest) as Record<string, Record<string, unknown>>
        signed['_greet-42pexEom.js']!.integrity = 'sha384-js'
        signed['_greet-InxKrC58.css']!.integrity = 'sha384-css'
        const output = String(tags(project({ manifest: signed })).tags(['resources/js/admin.ts'], 'n0nce'))
        assert.ok(
            output.includes('<link rel="stylesheet" href="/build/assets/greet-InxKrC58.css" integrity="sha384-css" nonce="n0nce">'),
            output,
        )
        assert.ok(
            output.includes('<link rel="modulepreload" href="/build/assets/greet-42pexEom.js" integrity="sha384-js" nonce="n0nce">'),
            output,
        )
        assert.ok(output.includes('<script type="module" src="/build/assets/admin-BeCFAvXx.js" nonce="n0nce"></script>'), output)
    })

    test('asset() gives a processed file’s built URL', () => {
        const vite = tags(project({ manifest }), { assetUrl: 'https://cdn.example.com' })
        assert.equal(vite.asset('resources/images/logo.svg'), 'https://cdn.example.com/build/assets/logo-Bd9a3k2X.svg')
        assert.equal(vite.asset('/resources/images/logo.svg'), 'https://cdn.example.com/build/assets/logo-Bd9a3k2X.svg')
        assert.throws(() => vite.asset('resources/images/none.svg'), ViteEntryNotFoundError)
    })

    test('the manifest hash changes with every build, even one written within the same clock tick', () => {
        const root = project({ manifest })
        const path = join(root, 'public/build/manifest.json')
        // A coarse clock (Windows) can give a rebuilt manifest the modification time of the one before.
        const tick = new Date('2026-01-01T00:00:00Z')
        utimesSync(path, tick, tick)
        const vite = tags(root)
        const first = vite.manifestHash()
        assert.match(first ?? '', /^[0-9a-f]{32}$/)
        assert.equal(vite.manifestHash(), first)
        write(root, 'public/build/manifest.json', { ...manifest, extra: { file: 'assets/extra.js' } })
        utimesSync(path, tick, tick)
        assert.notEqual(vite.manifestHash(), first)
        assert.equal(tags(project()).manifestHash(), null)
    })

    test('watching rereads a rebuilt manifest; not watching keeps the first one read', () => {
        const root = project({ manifest })
        const watching = tags(root, { watch: true })
        const once = tags(root, { watch: false })
        watching.tags(['resources/js/admin.ts'], null)
        once.tags(['resources/js/admin.ts'], null)
        write(root, 'public/build/manifest.json', { ...manifest, 'resources/js/admin.ts': { file: 'assets/admin-NEW.js', isEntry: true } })
        assert.ok(String(watching.tags(['resources/js/admin.ts'], null)).includes('admin-NEW.js'))
        assert.ok(String(once.tags(['resources/js/admin.ts'], null)).includes('admin-BeCFAvXx.js'))
    })

    test('a manifest that is not JSON says so', () => {
        assert.throws(
            () => tags(project({ manifest: '{ not json' })).tags(['resources/js/app.ts'], null),
            (error: unknown) => {
                assert.ok(error instanceof MimarError)
                assert.equal(error.code, 'E_VITE_MANIFEST_INVALID')
                return true
            },
        )
    })
})

describe('tags from the development server', () => {
    test('the hot file wins over the manifest: the Vite client first, then each entry from the server', () => {
        const vite = tags(project({ manifest, hot: 'http://[::1]:5173/\n' }))
        assert.equal(
            String(vite.tags(['resources/css/app.css', 'resources/js/app.ts'], null)),
            [
                '<script type="module" src="http://[::1]:5173/@vite/client"></script>',
                '<link rel="stylesheet" href="http://[::1]:5173/resources/css/app.css">',
                '<script type="module" src="http://[::1]:5173/resources/js/app.ts"></script>',
            ].join('\n'),
        )
        assert.equal(vite.asset('resources/images/logo.svg'), 'http://[::1]:5173/resources/images/logo.svg')
        assert.equal(vite.manifestHash(), null)
        assert.equal(vite.hotUrl(), 'http://[::1]:5173')
    })

    test('an entry the manifest lacks still loads from the server, since the server needs no manifest', () => {
        assert.ok(
            String(tags(project({ hot: 'http://localhost:5173' })).tags(['resources/js/new.ts'], null)).includes(
                'http://localhost:5173/resources/js/new.ts',
            ),
        )
    })

    test('the React Fast Refresh preamble points at the server, and is empty without one', () => {
        const preamble = String(tags(project({ hot: 'http://localhost:5173' })).reactRefresh('n0nce'))
        assert.ok(
            preamble.startsWith(
                '<script type="module" nonce="n0nce">\nimport RefreshRuntime from "http:\\/\\/localhost:5173\\/@react-refresh"\n',
            ),
            preamble,
        )
        assert.ok(preamble.includes('window.__vite_plugin_react_preamble_installed__ = true'))
        assert.equal(String(tags(project({ manifest })).reactRefresh(null)), '')
    })

    test('a hostile hot file cannot break out of the attribute', () => {
        const output = String(
            tags(project({ hot: 'http://localhost:5173"><script>alert(1)</script>' })).tags(['resources/js/app.ts'], null),
        )
        assert.ok(!output.includes('<script>alert(1)'), output)
        assert.ok(output.includes('&quot;&gt;&lt;script&gt;'), output)
    })

    test('starting and stopping the server is noticed while watching, and read once otherwise', () => {
        const root = project({ manifest })
        const watching = tags(root, { watch: true })
        const once = tags(root, { watch: false })
        assert.equal(watching.hotUrl(), null)
        assert.equal(once.hotUrl(), null)
        write(root, 'public/hot', 'http://localhost:5173')
        assert.equal(watching.hotUrl(), 'http://localhost:5173')
        assert.equal(once.hotUrl(), null)
        rmSync(join(root, 'public/hot'))
        assert.equal(watching.hotUrl(), null)
    })
})

describe('vite() in an application', () => {
    const root = project({ manifest })
    const application = Application.configure({ basePath: root })
        .withRouting((routing) => {
            routing.web((route) => {
                route.get('/page', () => htmlResponse(html`<head>${viteReactRefresh()}${vite('resources/js/admin.ts')}</head>`))
                // As the guide puts it: a middleware makes the nonce before the page renders, and sends it after.
                const contentSecurityPolicy: Middleware = async (request, next) => {
                    const nonce = vite.useCspNonce()
                    const response = await next(request)
                    return response.header('content-security-policy', `script-src 'nonce-${nonce}'`)
                }
                route
                    .get('/secure', () => {
                        assert.equal(vite.useCspNonce(), vite.cspNonce())
                        return htmlResponse(html`<head>${vite('resources/js/admin.ts')}</head>`)
                    })
                    .middleware(contentSecurityPolicy)
                route.get('/given', () => htmlResponse(html`${vite.useCspNonce('mine')}|${vite('resources/js/admin.ts')}`))
                route.get('/info', () =>
                    json({
                        hot: vite.isRunningHot(),
                        hash: vite.manifestHash(),
                        logo: vite.asset('resources/images/logo.svg'),
                        nonce: vite.cspNonce(),
                    }),
                )
            })
        })
        .create()
    const app = (env: Record<string, string> = {}) => createTestApp(application, { env: { LOG_CHANNEL: 'null', ...env } })

    test('renders the build’s tags from the application’s public directory, with ASSET_URL', async () => {
        const response = await (await app({ ASSET_URL: 'https://cdn.example.com' })).get('/page')
        response.assertOk()
        assert.ok(
            response.text.includes('<script type="module" src="https://cdn.example.com/build/assets/admin-BeCFAvXx.js"></script>'),
            response.text,
        )
        assert.ok(!response.text.includes('@react-refresh'))
    })

    test('a nonce made in a request goes on every tag and into the header; another request has none', async () => {
        const instance = await app()
        const response = await instance.get('/secure')
        const nonce = /script-src 'nonce-([\w-]+)'/.exec(response.headers.get('content-security-policy') ?? '')?.[1]
        assert.ok(nonce !== undefined && nonce.length >= 22)
        assert.equal(response.text.split(`nonce="${nonce}"`).length - 1, 3)
        assert.equal(((await instance.get('/info')).json() as { nonce: unknown }).nonce, null)
        assert.ok(
            (await instance.get('/given')).text.startsWith(
                'mine|<link rel="stylesheet" href="/build/assets/greet-InxKrC58.css" nonce="mine">',
            ),
        )
    })

    test('useCspNonce() outside a request says why it cannot work', async () => {
        const instance = await app()
        instance.app.scope(() => {
            assert.throws(
                () => vite.useCspNonce(),
                (error: unknown) => error instanceof MimarError && error.code === 'E_VITE_OUTSIDE_REQUEST',
            )
        }, 'test')
    })

    test('withoutVite() renders a page with neither a build nor the development server', async () => {
        const bare = Application.configure({ basePath: project() })
            .withRouting((routing) => {
                routing.web((route) => {
                    route.get('/page', () =>
                        htmlResponse(html`<head>${viteReactRefresh()}${vite('resources/js/app.ts')}</head>${vite.asset('logo.svg')}`),
                    )
                })
            })
            .create()
        const instance = await createTestApp(bare, { env: { LOG_CHANNEL: 'null' } })
        ;(await instance.get('/page')).assertStatus(500)
        const response = await instance.withoutVite().get('/page')
        response.assertOk()
        assert.equal(response.text, '<head></head>')
    })

    describe('defineTests() with withoutVite', () => {
        const bare = Application.configure({ basePath: project() })
            .withRouting((routing) => {
                routing.web((route) => {
                    route.get('/page', () => htmlResponse(html`<head>${vite('resources/js/app.ts')}</head>`))
                })
            })
            .create()
        const viteless = defineTests(bare, { env: { LOG_CHANNEL: 'null' }, withoutVite: true })
        viteless("renders every test's pages with neither a build nor the development server", async (app) => {
            const response = await app.get('/page')
            response.assertOk()
            assert.equal(response.text, '<head></head>')
        })
    })

    test('VITE_HOT_FILE moves the hot file, and asset(), isRunningHot() and manifestHash() follow it', async () => {
        write(root, 'storage/vite.hot', 'http://localhost:5174')
        const hot = (await (await app({ VITE_HOT_FILE: 'storage/vite.hot' })).get('/info')).json() as Record<string, unknown>
        assert.deepEqual(hot, { hot: true, hash: null, logo: 'http://localhost:5174/resources/images/logo.svg', nonce: null })
        const built = (await (await app()).get('/info')).json() as Record<string, unknown>
        assert.equal(built.hot, false)
        assert.match(String(built.hash), /^[0-9a-f]{32}$/)
        assert.equal(built.logo, '/build/assets/logo-Bd9a3k2X.svg')
    })
})

describe("the server's files", () => {
    test('code, JSON and .env in the server’s folders are; a database, a log, a swap file and browser code are not', () => {
        const server = [
            'app/http/handlers/posts.ts',
            'app/legacy.mjs',
            'routes/web.ts',
            'bootstrap/app.ts',
            'config/app.ts',
            'database/migrations/0001_create_users.ts',
            'lang/en.json',
            'resources/views/errors/404.ts',
            'main.ts',
            '.env',
        ]
        for (const path of server) assert.ok(isServerFile(path), path)
        const others = [
            'database/database.sqlite',
            'database/database.sqlite-wal',
            'app/.posts.ts.swp',
            'app/posts.ts~',
            'resources/js/app.tsx',
            'storage/logs/mimar.log',
            '.env.example',
            'public/hot',
        ]
        for (const path of others) assert.ok(!isServerFile(path), path)
        assert.ok(isServerFile('routes/web.ts', routeFiles))
        assert.ok(!isServerFile('config/app.ts', routeFiles), 'configuration does not decide the routes')
    })
})
