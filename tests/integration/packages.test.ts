// Packages: the billing package in fixtures/billing-package contributes one of everything a provider can, and the
// application in fixtures/package-app installs it with one line in withProviders. Then: precedence between packages
// and the application, failures and duplicates named by provider, asset serving, the install command for pages, and
// a package's driver through the conformance suite.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { Application, defineProvider, StartupError } from 'mimarjs'
import { defineCommand } from 'mimarjs/console'
import { type DriverFactory, sqliteDriver } from 'mimarjs/db'
import { json } from 'mimarjs/http'
import { cache } from 'mimarjs/cache'
import { defineJob, NullQueueDriver } from 'mimarjs/queue'
import { vendorAsset } from 'mimarjs/routing'
import { createTestApp } from 'mimarjs/testing'
import { testCacheStore } from 'mimarjs/testing/conformance'
import { head, html } from 'mimarjs/view'
import {
    BillingClient,
    billing,
    billingCacheStore,
    billingConfig,
    chargeCustomer,
    PaymentDeclinedError,
    syncInvoices,
} from '../fixtures/billing-package/src/index.ts'
import { setup } from '../fixtures/package-app/bootstrap.ts'

const basePath = join(import.meta.dirname, '..', 'fixtures', 'package-app')
const packageAssets = join(import.meta.dirname, '..', 'fixtures', 'billing-package', 'assets')
const env = { LOG_CHANNEL: 'null', BILLING_CURRENCY: 'eur' }
const folders: string[] = []
const opened: Application[] = []
after(async () => {
    // Windows keeps a folder whose files are open, so the applications close their databases first.
    for (const app of opened) await app.close()
    for (const folder of folders) rmSync(folder, { recursive: true, force: true, maxRetries: 10 })
})

/** A copy of the fixture application in a temporary folder, with the framework linked, for commands that write into it. */
function copyOfApp(): string {
    const folder = mkdtempSync(join(tmpdir(), 'mimar-package-app-'))
    folders.push(folder)
    cpSync(basePath, folder, { recursive: true, filter: (source) => !source.startsWith(join(basePath, 'storage')) })
    mkdirSync(join(folder, 'node_modules'))
    symlinkSync(join(import.meta.dirname, '..', '..'), join(folder, 'node_modules', 'mimarjs'), 'junction')
    return folder
}

/** A service of the application, resolved in its scope: the billing client reads its section with config(). */
function client(app: { app: Application }): BillingClient {
    return app.app.scope(() => app.app.resolve(BillingClient))
}

const hash = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex').slice(0, 16)

describe('a package installed in an application', () => {
    test('its configuration, services, routes, middleware, error renderer, head defaults and about section are there', async () => {
        const app = await createTestApp(setup.create(), { env })
        assert.equal(app.app.section(billingConfig).currency, 'eur')
        assert.equal(client(app).currency, 'eur')
        assert.equal(app.config.session.cookie, 'shop_session', "the application's config/session.ts beats the package's default")

        const portal = (await app.get('/billing/portal')).assertOk().assertHeader('x-billing', 'on')
        assert.deepEqual(portal.json(), { currency: 'eur', charges: 0 })
        assert.deepEqual((await app.get('/')).json(), { portal: '/billing/portal' }, 'the application links to the handler')
        ;(await app.post('/billing/webhook', { json: {} })).assertOk()
        const declined = await app.post('/billing/charge', { json: { amount: 0 } })
        assert.equal(declined.status, 402)
        assert.deepEqual(declined.json(), { message: 'A charge of 0 was declined.' })

        assert.deepEqual(app.app.scope(() => head.data()).meta, [{ name: 'billing', content: 'on' }])
        const about = (await app.app.command('about --json')).assertSuccessful()
        assert.deepEqual(JSON.parse(about.output).billing, { gateway: 'sandbox' })
    })

    test('its validation rule checks the inputs that name it, with its message in the languages it gives', async () => {
        const app = await createTestApp(setup.create(), { env })
        const refused = (await app.post('/billing/charge', { json: { amount: 5, invoice: 'nope' } })).assertUnprocessable()
        assert.deepEqual((refused.json() as { errors: unknown }).errors, { invoice: ['The invoice field must be an invoice number.'] })
        assert.deepEqual((await app.post('/billing/charge', { json: { amount: 5, invoice: 'INV-7' } })).assertOk().json(), { charged: 5 })

        const french = await createTestApp(setup.create(), { env: { ...env, APP_LOCALE: 'fr' } })
        const refusedInFrench = await french.post('/billing/charge', { json: { amount: 5, invoice: 'nope' } })
        assert.deepEqual((refusedInFrench.json() as { errors: unknown }).errors, {
            invoice: ['Le champ invoice doit être un numéro de facture.'],
        })
    })

    test('its definitions are registered under its name, and its command and schedule run', async () => {
        const app = await createTestApp(setup.create(), { env })
        const source = 'app.add() in the "billing" provider'
        const found = (kind: string, name: string) =>
            app.app.discovered.find((item) => item.kind === kind && item.name === name && item.source === source)
        for (const [kind, name] of [
            ['job', 'billing.charge'],
            ['event', 'billing.invoice-paid'],
            ['listener', 'billing.invoice-paid'],
            ['command', 'billing:sync'],
            ['command', 'billing:install'],
            ['workflow', 'billing.renew'],
            ['feature', 'billing.invoice-pdfs'],
            ['seeder', 'billing.plans'],
            ['tick', 'billing.flush-usage'],
        ] as const) {
            assert.ok(found(kind, name), `${kind} ${name} is registered from the package`)
        }
        assert.ok(app.app.discovered.some((item) => item.kind === 'schedule' && item.name.includes('billing:sync')))
        ;(await app.app.command('billing:sync')).assertSuccessful().assertOutputContains('Synced invoices in eur.')
        await app.app.scope(() => chargeCustomer.dispatch({ customer: 3, amount: 500 }))
        assert.deepEqual(client(app).charges, [{ customer: 3, amount: 500 }])
    })

    test('its health check joins the application health route', async () => {
        const healthy = await createTestApp(setup.create(), { env })
        ;(await healthy.get('/up')).assertOk()
        const app = await createTestApp(setup.create(), { env: { ...env, BILLING_KEY: 'unreachable' } })
        const down = await app.get('/up')
        assert.equal(down.status, 503)
        assert.match(down.text, /billing/)
    })

    test('its migrations run with the application, ordered by name', async () => {
        const folder = copyOfApp()
        const app = await createTestApp(Application.configure({ basePath: folder }).withProviders([billing()]).create(), {
            env: { ...env, DB_DATABASE: join(folder, 'database.sqlite') },
        })
        opened.push(app.app)
        const output = (await app.app.command('migrate --force')).assertSuccessful().output
        const order = ['create_shop_users_table', 'create_billing_invoices_table', 'create_shop_orders_table'].map((name) =>
            output.indexOf(name),
        )
        assert.ok(
            order.every((index) => index !== -1),
            output,
        )
        assert.deepEqual(
            [...order].sort((a, b) => a - b),
            order,
            output,
        )
    })

    test('the application passes options: a view of its own', async () => {
        const custom = billing({ invoiceView: (invoice) => html`<p>Our invoice ${invoice.number}</p>` })
        const app = await createTestApp(Application.configure({ basePath }).withProviders([custom]).create(), { env })
        ;(await app.get('/billing/invoice')).assertOk().assertSee('Our invoice INV-1')
        const standard = await createTestApp(setup.create(), { env })
        const page = (await standard.get('/billing/invoice')).assertOk()
        assert.match(page.text, new RegExp(`/vendor/billing/portal\\.css\\?id=${hash(join(packageAssets, 'portal.css'))}`))
    })
})

describe('package assets', () => {
    test('are served under /vendor/<provider>/, cached for good when the link carries the current hash', async () => {
        const app = await createTestApp(setup.create(), { env })
        const css = (await app.get('/vendor/billing/portal.css')).assertOk().assertHeader('cache-control', 'public, max-age=3600')
        assert.match(css.headers.get('content-type') ?? '', /^text\/css/)
        assert.equal(css.text, readFileSync(join(packageAssets, 'portal.css'), 'utf8'))
        const link = app.app.scope(() => vendorAsset('billing', 'portal.css'))
        assert.equal(link, `/vendor/billing/portal.css?id=${hash(join(packageAssets, 'portal.css'))}`)
        ;(await app.get(link)).assertOk().assertHeader('cache-control', 'public, max-age=31536000, immutable')
        ;(await app.get('/vendor/billing/portal.css?id=stale')).assertHeader('cache-control', 'public, max-age=3600')
    })

    test("a file in the application's public/vendor/<provider>/ replaces the package's", async () => {
        const app = await createTestApp(setup.create(), { env })
        const replaced = join(basePath, 'public', 'vendor', 'billing', 'images', 'logo.svg')
        assert.match((await app.get('/vendor/billing/images/logo.svg')).assertOk().text, /width="2"/)
        assert.equal(
            app.app.scope(() => vendorAsset('billing', 'images/logo.svg')),
            `/vendor/billing/images/logo.svg?id=${hash(replaced)}`,
        )
    })

    test('hidden files and paths that leave the folder are not served', async () => {
        const app = await createTestApp(setup.create(), { env })
        ;(await app.get('/vendor/billing/.secret')).assertNotFound()
        ;(await app.get('/vendor/billing/%2e%2e/src/client.ts')).assertNotFound()
        ;(await app.get('/vendor/billing/..%2fsrc%2fclient.ts')).assertNotFound()
        ;(await app.get('/vendor/other/portal.css')).assertNotFound()
    })

    test('a link to an unknown provider, a missing file or a path outside the folder says what is wrong', async () => {
        const app = await createTestApp(setup.create(), { env })
        app.app.scope(() => {
            assert.throws(() => vendorAsset('shop', 'app.js'), {
                code: 'E_UNKNOWN_VENDOR_ASSETS',
                message: 'vendorAsset("shop", "app.js"): no provider serves assets named "shop". These do: billing.',
            })
            assert.throws(() => vendorAsset('billing', 'missing.js'), {
                code: 'E_VENDOR_ASSET_NOT_FOUND',
                message: `vendorAsset("billing", "missing.js"): the "billing" provider serves no file missing.js (it serves ${packageAssets}). Build the package's assets, or check the file's name.`,
            })
            assert.throws(() => vendorAsset('billing', '../src/client.ts'), {
                code: 'E_INVALID_VENDOR_ASSET',
                message:
                    'vendorAsset("billing", "../src/client.ts"): name the file by its path inside the package\'s folder, such as app.js or images/logo.svg, without .. or a hidden segment.',
            })
        })
        const bare = await createTestApp(Application.configure({ basePath }).create(), { env })
        bare.app.scope(() =>
            assert.throws(() => vendorAsset('billing', 'portal.css'), {
                message:
                    'vendorAsset("billing", "portal.css"): no provider serves assets named "billing". None does: a package serves its built files with app.routing().assets(folder) in its provider.',
            }),
        )
    })

    test('a missing folder, assets outside a provider and a name unfit for a link stop startup', async () => {
        const app = Application.configure({ basePath })
            .withRouting((routing) => {
                routing.assets('public')
            })
            .withProviders([
                defineProvider({ name: 'charts', register: (registrar) => void registrar.routing().assets('/no/such/folder') }),
                defineProvider({ name: 'pay portal', register: (registrar) => void registrar.routing().assets(packageAssets) }),
            ])
            .create()
        const error = await createTestApp(app, { env }).then(
            () => assert.fail('startup should fail'),
            (error: unknown) => error as StartupError,
        )
        assert.ok(error instanceof StartupError)
        const messages = error.problems.map((problem) => problem.message)
        assert.ok(
            messages.includes(
                'The "charts" provider serves assets from /no/such/folder, which is not a folder. Build the package\'s assets, or check the folder given to app.routing().assets().',
            ),
            messages.join('\n'),
        )
        assert.ok(
            messages.includes(
                'The "pay portal" provider serves assets, so its name is part of their links (/vendor/<name>/…). Name it with letters, digits, ".", "-" and "_".',
            ),
        )
        assert.ok(
            messages.includes(
                "routing.assets() was called outside a provider's register(). It serves a package's built files under /vendor/<provider name>/; the application's own files go in public/.",
            ),
        )
    })
})

describe('the install command for pages', () => {
    test('copies the pages, refuses to replace them, and replaces them with --force', async () => {
        const folder = copyOfApp()
        const app = await createTestApp(Application.configure({ basePath: folder }).withProviders([billing()]).create(), { env })
        opened.push(app.app)
        const first = (await app.app.command('billing:install')).assertSuccessful()
        assert.equal(
            first.output.trim(),
            [
                'Created resources/js/pages/billing/Portal.tsx',
                'Created resources/js/pages/billing/components/Plan.tsx',
                'Link to the portal with route(portal).',
            ].join('\n'),
        )
        const copied = join(folder, 'resources', 'js', 'pages', 'billing', 'components', 'Plan.tsx')
        assert.equal(
            readFileSync(copied, 'utf8'),
            readFileSync(join(import.meta.dirname, '..', 'fixtures', 'billing-package', 'pages', 'components', 'Plan.tsx'), 'utf8'),
        )

        const again = await app.app.command('billing:install')
        assert.equal(again.exitCode, 1)
        assert.match(
            again.errorOutput,
            /billing:install has run here before: resources\/js\/pages\/billing\/Portal\.tsx and resources\/js\/pages\/billing\/components\/Plan\.tsx exist\. Pass --force to replace them\./,
        )
        const forced = (await app.app.command('billing:install --force')).assertSuccessful()
        assert.match(forced.output, /Replaced resources\/js\/pages\/billing\/Portal\.tsx/)
    })

    test('a definition that cannot work is refused where it is made', async () => {
        const { defineInstallCommand } = await import('mimarjs')
        assert.throws(() => defineInstallCommand({ name: 'shop:install', description: 'x', files: [] }), {
            code: 'E_INVALID_INSTALL_COMMAND',
            message:
                "defineInstallCommand(\"shop:install\"): give the files to copy: files: [{ from: new URL('../pages', import.meta.url), to: 'resources/js/pages/billing' }].",
        })
        assert.throws(() => defineInstallCommand({ name: 'shop:install', description: 'x', files: [{ from: 'pages', to: 'resources' }] }), {
            message:
                'defineInstallCommand("shop:install"): copy from an absolute path or a file: URL made from import.meta.url, not "pages".',
        })
        assert.throws(
            () => defineInstallCommand({ name: 'shop:install', description: 'x', files: [{ from: packageAssets, to: '../outside' }] }),
            {
                message:
                    'defineInstallCommand("shop:install"): copy to a folder inside the application, such as resources/js/pages/billing, not "../outside".',
            },
        )
    })
})

describe('precedence', () => {
    test("the application's provider replaces a package's binding, command and error renderer", async () => {
        const own = defineProvider({
            name: 'app',
            register(app) {
                app.singleton(BillingClient, () => new BillingClient('app-key', 'usd'))
                app.add(defineCommand({ name: 'billing:sync', description: 'Ours.', run: ({ io }) => io.line('the application sync') }))
                app.exceptions().render(PaymentDeclinedError, () => json({ declined: true }, 409))
            },
        })
        const app = await createTestApp(Application.configure({ basePath }).withProviders([billing(), own]).create(), { env })
        assert.equal(client(app).key, 'app-key')
        ;(await app.app.command('billing:sync')).assertOutputContains('the application sync')
        assert.equal((await app.post('/billing/charge', { json: { amount: 0 } })).status, 409)
    })

    test('a later provider beats an earlier one', async () => {
        const first = defineProvider({
            name: 'first',
            register: (app) => app.singleton(BillingClient, () => new BillingClient('first', 'usd')),
        })
        const second = defineProvider({
            name: 'second',
            register: (app) => app.singleton(BillingClient, () => new BillingClient('second', 'usd')),
        })
        const app = await createTestApp(Application.configure({ basePath }).withProviders([first, second]).create(), { env })
        assert.equal(client(app).key, 'second')
    })

    test("a package's route that an application route also answers stops startup, naming both", async () => {
        const app = Application.configure({ basePath })
            .withRouting((routing) => {
                routing.web((route) => {
                    route.get('/billing/portal', async () => json({ ours: true }))
                })
            })
            .withProviders([billing()])
            .create()
        await assert.rejects(createTestApp(app, { env }), (error: unknown) => {
            assert.ok(error instanceof StartupError)
            assert.ok(
                error.problems.some((problem) => problem.code === 'E_ROUTE_CONFLICT' && /GET \/billing\/portal/.test(problem.message)),
            )
            return true
        })
    })
})

describe('failures and duplicates', () => {
    test('a provider that throws in register() or boot() stops startup and is named', async () => {
        const broken = defineProvider({
            name: 'broken',
            register() {
                throw new Error('the gateway SDK is missing')
            },
        })
        await assert.rejects(createTestApp(Application.configure({ basePath }).withProviders([broken]).create(), { env }), {
            message: /The "broken" provider failed in register\(\): the gateway SDK is missing/,
        })
        const failing = defineProvider({
            name: 'billing-check',
            boot() {
                throw new Error('BILLING_KEY is missing.')
            },
        })
        await assert.rejects(createTestApp(Application.configure({ basePath }).withProviders([failing]).create(), { env }), {
            message: /The "billing-check" provider failed in boot\(\): BILLING_KEY is missing\./,
        })
    })

    test('two providers adding one name are reported with both; two providers of one name too', async () => {
        const shop = defineProvider({ name: 'shop', register: (app) => app.add(defineJob({ name: 'billing.charge', handle() {} })) })
        const clash = defineProvider({ name: 'shop' })
        await assert.rejects(
            createTestApp(Application.configure({ basePath }).withProviders([billing(), shop, clash]).create(), { env }),
            (error: unknown) => {
                assert.ok(error instanceof StartupError)
                const messages = error.problems.map((problem) => problem.message)
                assert.ok(messages.includes('2 providers are named "shop". Each provider needs a unique name.'), messages.join('\n'))
                assert.ok(
                    messages.includes(
                        'Two jobs are named "billing.charge":\n  app.add() in the "billing" provider\n  app.add() in the "shop" provider',
                    ),
                    messages.join('\n'),
                )
                return true
            },
        )
    })
})

describe("a package's drivers", () => {
    test('the database and the queue take drivers registered with extend, and an unknown name lists them', async () => {
        const pushed: string[] = []
        const outbox = () =>
            Object.assign(new NullQueueDriver(), {
                push: async (_queue: string, envelope: string) => void pushed.push(envelope),
            })
        const libsql: DriverFactory = () => ({ ...sqliteDriver(), name: 'libsql' })
        const drivers = defineProvider({
            name: 'drivers',
            config(config) {
                config.queue.connections.outbox = { driver: 'outbox', queue: 'default' }
            },
            register(app) {
                app.db().extend('libsql', libsql)
                app.queue().extend('outbox', outbox)
            },
        })
        const folder = copyOfApp()
        const app = await createTestApp(Application.configure({ basePath: folder }).withProviders([billing(), drivers]).create(), {
            env: { ...env, DB_CONNECTION: 'libsql', DB_DATABASE: join(folder, 'database.sqlite'), QUEUE_CONNECTION: 'outbox' },
        })
        opened.push(app.app)
        ;(await app.app.command('migrate --force')).assertSuccessful()
        assert.ok(existsSync(join(folder, 'database.sqlite')))
        await app.app.scope(() => chargeCustomer.dispatch({ customer: 1, amount: 1 }))
        assert.equal(pushed.length, 1)
        assert.match(pushed[0]!, /billing\.charge/)

        await assert.rejects(
            createTestApp(Application.configure({ basePath }).withProviders([drivers]).create(), {
                env: { ...env, DB_CONNECTION: 'oracle' },
            }),
            {
                message:
                    /uses the driver "oracle", which does not exist\. Use sqlite, pgsql, mysql, mariadb or libsql, or register one with app\.db\(\)\.extend\(\)\./,
            },
        )
    })

    test("the package's cache store is the one the configuration names", async () => {
        const app = await createTestApp(setup.create(), { env: { ...env, CACHE_STORE: 'billing' } })
        assert.equal(app.config.cache.store, 'billing')
        await app.app.scope(async () => {
            await cache.put('plan', 'gold', '1 hour')
            assert.equal(await cache.get('plan'), 'gold')
        })
        await assert.rejects(createTestApp(Application.configure({ basePath }).create(), { env: { ...env, CACHE_STORE: 'billing' } }), {
            message: /CACHE_STORE is "billing", which is not a cache store/,
        })
    })

    test('the commands a package adds are listed with the rest', async () => {
        const app = await createTestApp(setup.create(), { env })
        ;(await app.app.command('list')).assertOutputContains(syncInvoices.name)
    })
})

testCacheStore('billing (a package store, registered with extend)', billingCacheStore, { shared: false })
