// Integration tests of the application: setup, the boot pipeline and its checks, providers, configuration,
// isolation, discovery, commands, HTTP and the CLI binary, against the fixture application in fixtures/app.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { Application, config, defineConfig, defineProvider, HttpError, now, resolve, StartupError } from 'mimarjs'
import { defineCommand } from 'mimarjs/console'
import { generateKey } from 'mimarjs/crypt'
import { type HttpRequest, json } from 'mimarjs/http'
import { createTestApp, defineTests } from 'mimarjs/testing'
import { tick } from 'mimarjs/task'
import { app as fixture, setup } from '../fixtures/app/bootstrap.ts'
import { services } from '../fixtures/app/config/services.ts'

const basePath = join(import.meta.dirname, '..', 'fixtures', 'app')
const key = generateKey()
// Sessions in the cookie: the fixture has no sessions table for the default driver.
const env = { APP_KEY: key, LOG_CHANNEL: 'null', SESSION_DRIVER: 'cookie' }

class Stripe {
    readonly key: string
    constructor(key: string) {
        this.key = key
    }
}

describe('setup', () => {
    test('create() reads nothing: a missing folder is found only at boot', async () => {
        const app = Application.configure({ basePath: '/nowhere/at/all' }).create()
        assert.equal(app.booted, false)
        await assert.rejects(app.fresh({ env: { APP_KEY: '' } }).boot(), StartupError)
    })

    test('builder methods return new builders', () => {
        const base = Application.configure({ basePath })
        const withRoutes = base.withRouting(() => {})
        assert.notEqual(base, withRoutes)
    })

    test('something that is not a provider is refused where it is listed', () => {
        assert.throws(() => Application.configure({ basePath }).withProviders([{ name: 'fake' } as never]), {
            code: 'E_NOT_A_PROVIDER',
            message:
                'withProviders() was given something that is not a provider at position 1. Make providers with defineProvider({ name, register, boot }).',
        })
    })

    test('members that need a booted application say so', () => {
        assert.throws(() => fixture.fresh().config, {
            message: 'app.config needs a booted application. Call await app.boot() first (app.run() and the test harness do).',
        })
    })
})

describe('boot', () => {
    test('every startup problem is reported at once', async () => {
        const show = (_request: HttpRequest<{ post: string }>) => json({})
        const other = (_request: HttpRequest<{ id: string }>) => json({})
        const app = Application.configure({ basePath })
            .withRouting((routing) => {
                routing.web((route) => {
                    route.get('/posts/{post}', show)
                    route.get('/posts/{id}', other)
                })
            })
            .withMiddleware((() => Promise.resolve()) as never)
            .withProviders([
                defineProvider({
                    name: 'billing',
                    register() {
                        throw new Error('BILLING_KEY is missing.')
                    },
                }),
            ])
            .withAuth((auth) => auth.pages({ login: '/login', home: '/home' } as never))
            .create()
            .fresh({ env: { APP_KEY: '', SERVER_PORT: 'eighty', LOG_CHANNEL: 'null' } })
        await assert.rejects(app.boot(), (error: unknown) => {
            assert.ok(error instanceof StartupError)
            assert.deepEqual(
                error.problems.map((problem) => problem.code),
                ['E_ENV', 'E_AUTH_SETUP', 'E_PROVIDER_FAILED', 'E_ASYNC_SETUP', 'E_ROUTE_CONFLICT', 'E_MISSING_APP_KEY'],
            )
            assert.match(
                error.message,
                /^Mimar could not start\. 6 problems were found:\n\n {2}1\. SERVER_PORT is "eighty", which is not a number\./,
            )
            assert.match(error.message, /The "billing" provider failed in register\(\): BILLING_KEY is missing\./)
            assert.match(error.message, /APP_KEY is missing\. Generate one with: npx mimar key:generate/)
            return true
        })
    })

    test('provider hooks run phase by phase: every config, then every register, then every boot', async () => {
        const calls: string[] = []
        const provider = (name: string) =>
            defineProvider({
                name,
                config: () => void calls.push(`${name}.config`),
                register: () => void calls.push(`${name}.register`),
                boot: async () => void calls.push(`${name}.boot`),
            })
        await Application.configure({ basePath })
            .withProviders([provider('a'), provider('b'), provider('c')])
            .create()
            .fresh({ env })
            .boot()
        assert.deepEqual(calls, [
            'a.config',
            'b.config',
            'c.config',
            'a.register',
            'b.register',
            'c.register',
            'a.boot',
            'b.boot',
            'c.boot',
        ])
    })

    test("a later registration wins: the application's provider over a package's, a test's override over both", async () => {
        const fromPackage = defineProvider({ name: 'package', register: (app) => app.singleton(Stripe, () => new Stripe('package')) })
        const fromApp = defineProvider({ name: 'app', register: (app) => app.singleton(Stripe, () => new Stripe('app')) })
        const app = Application.configure({ basePath }).withProviders([fromPackage, fromApp]).create()
        const booted = await app.fresh({ env }).boot()
        assert.equal(booted.resolve(Stripe).key, 'app')
        const overridden = await app.fresh({ env, register: (registrar) => registrar.instance(Stripe, new Stripe('test')) }).boot()
        assert.equal(overridden.resolve(Stripe).key, 'test')
    })

    test('a provider that fails in boot stops startup and is named', async () => {
        const app = Application.configure({ basePath })
            .withProviders([defineProvider({ name: 'mail', boot: async () => Promise.reject(new Error('cannot reach the SMTP server')) })])
            .create()
            .fresh({ env })
        await assert.rejects(app.boot(), { message: /The "mail" provider failed in boot\(\): cannot reach the SMTP server/ })
    })

    test('a provider resolving during register is told to wait for boot', async () => {
        const eager = defineProvider({
            name: 'eager',
            register(app) {
                app.singleton(Stripe, () => new Stripe('x'))
                ;(app as unknown as { resolve(key: unknown): unknown }).resolve?.(Stripe)
            },
        })
        const booted = await Application.configure({ basePath }).withProviders([eager]).create().fresh({ env }).boot()
        assert.equal(booted.resolve(Stripe).key, 'x')
    })
})

describe('configuration', () => {
    test("precedence: environment defaults, then providers' config hooks, then config/ files", async () => {
        const packageDefaults = defineProvider({
            name: 'package',
            config(settings) {
                settings.server.port = 7000
                settings.server.host = '0.0.0.0'
            },
        })
        const app = await setup.withProviders([packageDefaults]).create().fresh({ env }).boot()
        assert.equal(app.config.server.port, 9123) // config/server.ts runs last
        assert.equal(app.config.server.host, '0.0.0.0') // the provider's default stays where no file changes it
        assert.equal(app.section(services).greeting, 'Hello')
        const changed = await fixture.fresh({ env: { ...env, GREETING: 'Salaam', FIXTURE_PORT: '9999' } }).boot()
        assert.equal(changed.section(services).greeting, 'Salaam')
        assert.equal(changed.config.server.port, 9999)
    })

    test('configuration is frozen after boot, and config() reads it inside a scope', async () => {
        const app = await fixture.fresh({ env }).boot()
        assert.throws(() => {
            ;(app.config.server as { port: number }).port = 1
        }, TypeError)
        app.scope(() => {
            assert.equal(config().server.port, 9123)
            assert.equal(config(services).greeting, 'Hello')
        })
    })

    test('a package section is added in its provider and read by reference', async () => {
        const billing = defineConfig((settings) => ({ currency: settings.enum('BILLING_CURRENCY', ['usd', 'eur'], 'usd') }))
        const app = await setup
            .withProviders([defineProvider({ name: 'billing', config: (settings) => settings.add(billing) })])
            .create()
            .fresh({ env: { ...env, BILLING_CURRENCY: 'eur' } })
            .boot()
        assert.equal(app.section(billing).currency, 'eur')
    })
})

describe('isolation', () => {
    test('two applications in one process share nothing', async () => {
        const first = await fixture.fresh({ env: { ...env, APP_NAME: 'First' } }).boot()
        const second = await fixture.fresh({ env: { ...env, APP_NAME: 'Second' } }).boot()
        assert.equal(first.config.app.name, 'First')
        assert.equal(second.config.app.name, 'Second')
        first.container.instance(Stripe, new Stripe('first'))
        assert.equal(second.has(Stripe), false)
        assert.notEqual(first.routes, second.routes)
        await Promise.all([
            first.scope(async () => assert.equal(config().app.name, 'First')),
            second.scope(async () => assert.equal(config().app.name, 'Second')),
        ])
    })

    test('fresh() copies the setup, never the booted state', async () => {
        const booted = await fixture.fresh({ env }).boot()
        const copy = booted.fresh()
        assert.equal(copy.booted, false)
        assert.notEqual(copy.container, booted.container)
    })
})

describe('discovery and commands', () => {
    test('commands in app/console/commands are discovered and run inside the application', async () => {
        const app = await fixture.fresh({ env }).boot()
        assert.deepEqual(app.discovered, [{ kind: 'command', name: 'greet', source: 'app/console/commands/greet.ts greet' }])
        ;(await app.command('greet Ada')).assertSuccessful().assertOutputContains('Hello, Ada!')
        ;(await app.command(['greet'])).assertOutputContains('Hello, world!')
    })

    test('definitions added by a provider are registered like discovered ones', async () => {
        const hello = defineCommand({
            name: 'package:hello',
            description: 'From a package.',
            run: ({ io }) => io.line('hi from the package'),
        })
        const ticked = tick('package-flush', '1s', () => {})
        const app = await setup
            .withProviders([defineProvider({ name: 'package', register: (registrar) => registrar.add(hello, ticked) })])
            .create()
            .fresh({ env })
            .boot()
        ;(await app.command('package:hello')).assertOutputContains('hi from the package')
        assert.deepEqual(
            app.discovered.find((item) => item.kind === 'tick' && item.name === 'package-flush'),
            { kind: 'tick', name: 'package-flush', source: 'app.add() in the "package" provider' },
        )
    })

    test('built-in commands: list, route:list, env, about --json, key:generate --show, eval', async () => {
        const app = await fixture.fresh({ env: { ...env, APP_ENV: 'testing' } }).boot()
        ;(await app.command('list')).assertOutputContains('route:list').assertOutputContains('greet')
        const routes = await app.command('route:list --json')
        assert.deepEqual(
            (JSON.parse(routes.output) as { path: string }[]).map((row) => row.path),
            ['/items/{id}'],
        )
        ;(await app.command('env')).assertOutputContains('testing')
        const about = JSON.parse((await app.command('about --json')).output) as { routes: number; environment: { environment: string } }
        assert.equal(about.routes, 1)
        assert.equal(about.environment.environment, 'testing')
        assert.match((await app.command('key:generate --show')).output, /^base64:[A-Za-z0-9+/]{43}=\n$/)
        ;(await app.command(['eval', 'config().app.environment + " " + (1 + 1)'])).assertOutputContains("'testing 2'")
    })

    test("eval imports the application's own files by their app/ names, and leaves no file behind", async () => {
        const folder = mkdtempSync(join(tmpdir(), 'mimar-eval-'))
        writeFileSync(join(folder, 'package.json'), JSON.stringify({ name: 'app', type: 'module', exports: { './*': './app/*.ts' } }))
        mkdirSync(join(folder, 'app', 'support'), { recursive: true })
        writeFileSync(join(folder, 'app', 'support', 'answer.ts'), 'export const answer: number = 41\n')
        const app = await Application.configure({ basePath: folder }).create().fresh({ env }).boot()
        ;(await app.command(['eval', "(await import('app/support/answer')).answer + 1"])).assertOutputContains('42')
        ;(await app.command(['eval', 'missing.value'])).assertExitCode(1).assertErrorOutputContains('missing is not defined')
        assert.deepEqual(readdirSync(join(folder, '.mimar')), [])
        rmSync(folder, { recursive: true, force: true })
    })

    test('key:generate writes the key into .env, asking first in production', async (t) => {
        const folder = mkdtempSync(join(tmpdir(), 'mimar-key-'))
        t.after(() => rmSync(folder, { recursive: true, force: true }))
        writeFileSync(join(folder, '.env'), 'APP_NAME=Shop\nAPP_KEY=\n')
        const app = await Application.configure({ basePath: folder }).create().fresh({ env }).boot()
        ;(await app.command('key:generate')).assertSuccessful()
        assert.match(readFileSync(join(folder, '.env'), 'utf8'), /^APP_NAME=Shop\nAPP_KEY=base64:[A-Za-z0-9+/]{43}=\n$/)
        const production = await Application.configure({ basePath: folder })
            .create()
            .fresh({ env: { ...env, APP_ENV: 'production' } })
            .boot()
        ;(await production.command('key:generate')).assertExitCode(1).assertErrorOutputContains('Run again with --force')
    })
})

describe('HTTP through the application', () => {
    test("in production, a host other than APP_URL's is refused", async () => {
        const app = await fixture.fresh({ env }).boot()
        const response = await app.fetch(new Request('http://evil.test/items/1', { headers: { accept: 'application/json' } }))
        assert.equal(response.status, 400)
        assert.deepEqual(await response.json(), { message: 'The host evil.test is not served by this application.' })
        assert.equal((await app.fetch(new Request('http://localhost:8000/items/1'))).status, 200)
    })

    test("outside local and testing, only APP_URL's host and its subdomains are served", async () => {
        const status = async (environment: string, url: string, appUrl = 'https://shop.example') => {
            const app = await fixture.fresh({ env: { ...env, APP_ENV: environment, APP_URL: appUrl } }).boot()
            return (await app.fetch(new Request(url))).status
        }
        for (const environment of ['production', 'staging', 'qa']) {
            assert.equal(await status(environment, 'https://shop.example/items/1'), 200, environment)
            assert.equal(await status(environment, 'https://eu.shop.example/items/1'), 200, environment)
            assert.equal(await status(environment, 'https://evil.test/items/1'), 400, environment)
            assert.equal(await status(environment, 'https://shop.example.evil.test/items/1'), 400, environment)
        }
        for (const environment of ['local', 'testing'])
            assert.equal(await status(environment, 'https://evil.test/items/1'), 200, environment)
        // An address has no subdomains.
        for (const appUrl of ['http://10.0.0.5:8000', 'http://[::1]:8000']) {
            assert.equal(await status('staging', `${appUrl}/items/1`, appUrl), 200, appUrl)
            assert.equal(await status('staging', 'http://evil.test/items/1', appUrl), 400, appUrl)
        }
        // A host the check cannot match is refused at boot, by the variable that holds it.
        await assert.rejects(fixture.fresh({ env: { ...env, APP_ENV: 'staging', APP_URL: 'https://shop.example.' } }).boot(), {
            code: 'E_INVALID_APP_URL',
            message:
                'APP_URL is "https://shop.example.", and its host "shop.example." cannot be matched against the requests\' Host. Outside local and testing, only requests for APP_URL\'s host are served: give it a host name without a trailing dot (shop.example) or an IP address.',
        })
        // So is an APP_URL that is not a URL with a host; local development and tests never read it at boot.
        for (const appUrl of ['shop.example', 'localhost:8000'])
            await assert.rejects(fixture.fresh({ env: { ...env, APP_ENV: 'staging', APP_URL: appUrl } }).boot(), {
                code: 'E_INVALID_APP_URL',
                message: `APP_URL is ${JSON.stringify(appUrl)}, which is not a URL with a host. Outside local and testing, only requests for APP_URL's host are served: give it a URL such as https://shop.example.`,
            })
        for (const environment of ['local', 'testing'])
            await fixture.fresh({ env: { ...env, APP_ENV: environment, APP_URL: 'shop.example' } }).boot()
    })

    test('routes from withRouting, the health route, and errors through withExceptions', async () => {
        class Declined extends Error {}
        class Noise extends Error {
            status = 500
        }
        const reported: unknown[] = []
        const app = await setup
            .withRouting((routing) => {
                routing.api((route) => {
                    route.get('/declined', () => Promise.reject(new Declined('card declined')))
                    route.get('/noise', () => Promise.reject(new Noise('ignored')))
                    route.get('/missing', () => Promise.reject(new HttpError(404)))
                })
            })
            .withExceptions((exceptions) => {
                exceptions.render(Declined, () => json({ declined: true }, 402))
                exceptions.dontReport(Noise)
                exceptions.report((error) => void reported.push(error))
            })
            .create()
            .fresh({ env: { ...env, APP_ENV: 'testing' } })
            .boot()
        const item = await app.fetch(new Request('http://app.test/items/5'))
        assert.deepEqual(await item.json(), { id: 5 })
        assert.equal((await app.fetch(new Request('http://app.test/up'))).status, 200)
        const declined = await app.fetch(new Request('http://app.test/api/declined'))
        assert.equal(declined.status, 402)
        assert.equal((await app.fetch(new Request('http://app.test/api/noise'))).status, 500)
        assert.equal((await app.fetch(new Request('http://app.test/api/missing'))).status, 404)
        assert.equal((await app.fetch(new Request('http://app.test/items/5'))).headers.get('x-content-type-options'), 'nosniff')
        assert.deepEqual(
            reported.map((error) => (error as Error).message),
            ['card declined'],
        )
    })
})

describe('the test harness', () => {
    const test2 = defineTests(fixture, {
        env: { LOG_CHANNEL: 'null' },
        register: (registrar) => registrar.instance(Stripe, new Stripe('setup')),
    })

    test2('each test gets its own booted application, running inside its scope', async (app) => {
        assert.equal(app.config.app.environment, 'testing')
        assert.equal(resolve(Stripe).key, 'setup')
        ;(await app.get('/items/7')).assertOk().assertJson({ id: 7 }).assertHeader('content-type', 'application/json; charset=utf-8')
        ;(await app.get('/items/nope')).assertNotFound()
    })

    test2(
        'per-test overrides and swap',
        { env: { GREETING: 'Hi' }, register: (registrar) => registrar.instance(Stripe, new Stripe('per-test')) },
        async (app) => {
            assert.equal(config(services).greeting, 'Hi')
            assert.equal(resolve(Stripe).key, 'per-test')
            const fake = app.swap(Stripe, new Stripe('swapped'))
            assert.equal(resolve(Stripe), fake)
        },
    )

    test2("the clock is the test's to move", async (app) => {
        const start = app.freezeTime(Temporal.Instant.from('2026-01-01T00:00:00Z'))
        assert.equal(now().toString(), start.toString())
        app.travel('25 hours')
        assert.equal(now().toString(), '2026-01-02T01:00:00Z')
    })

    test('a failed assertion shows what the response was', async () => {
        const app = await createTestApp(fixture, { env: { LOG_CHANNEL: 'null' } })
        const response = await app.get('/items/1')
        assert.throws(() => response.assertStatus(201), {
            message: 'GET /items/1 answered 200, not 201.\n\nResponse 200 (application/json; charset=utf-8):\n{"id":1}',
        })
        await app.app.close()
    })
})

describe('the mimar binary', () => {
    const binary = join(import.meta.dirname, '..', '..', 'bin', 'mimar.js')
    const run = (args: string[], cwd = basePath) =>
        spawnSync(process.execPath, ['--conditions=mimar-source', binary, ...args], {
            cwd,
            encoding: 'utf8',
            env: { ...process.env, ...env, APP_ENV: 'local' },
        })

    test('runs a command of the application in the working directory, or the one --app names', () => {
        const here = run(['greet', 'Ada'])
        assert.equal(here.stdout, 'Hello, Ada!\n')
        assert.equal(here.status, 0)
        const elsewhere = run(['--app', basePath, 'greet', 'Bo'], tmpdir())
        assert.equal(elsewhere.stdout, 'Hello, Bo!\n')
    })

    test('without main.ts it says how to create an application', () => {
        const result = run(['list'], tmpdir())
        assert.equal(result.status, 1)
        assert.match(
            result.stderr,
            /There is no Mimar application in .* \(main\.ts was not found\)\.\nCreate one with: npx create-mimar@latest my-app\n/,
        )
    })

    test('a startup problem is printed readably and exits 1', () => {
        const result = spawnSync(process.execPath, ['--conditions=mimar-source', binary, 'greet'], {
            cwd: basePath,
            encoding: 'utf8',
            env: { ...process.env, APP_KEY: '', LOG_CHANNEL: 'null' },
        })
        assert.equal(result.status, 1)
        assert.equal(
            result.stderr,
            'Mimar could not start. 1 problem was found:\n\n  1. APP_KEY is missing. Generate one with: npx mimar key:generate\n',
        )
    })

    test('types runs without APP_KEY, as in the build stage of a container image, and warns of the problem', () => {
        const result = spawnSync(process.execPath, ['--conditions=mimar-source', binary, 'types', '--check'], {
            cwd: basePath,
            encoding: 'utf8',
            env: { ...process.env, APP_KEY: '', LOG_CHANNEL: 'null' },
        })
        assert.match(result.stderr, /^Warning: APP_KEY is missing\. Generate one with: npx mimar key:generate$/m)
        assert.doesNotMatch(result.stderr, /could not start/)
        assert.match(`${result.stdout}${result.stderr}`, /\.mimar\/routes\.ts (is up to date|is missing or out of date)/)
    })
})
