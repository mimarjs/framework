// Sessions through HTTP: cookies, flash data, failed forms, back(), concurrency, limits. The drivers themselves are
// tested by the conformance suite.
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { describe, test } from 'node:test'
import { Application, type StartupError } from 'mimarjs'
import { back, type HttpRequest, json, redirect, text } from 'mimarjs/http'
import { log } from 'mimarjs/log'
import { errors, FileSessionStore, flash, MemorySessionStore, old, SessionTooLargeError, session } from 'mimarjs/session'
import { Encrypter, generateKey } from 'mimarjs/crypt'
import { createTestApp, type TestResponse } from 'mimarjs/testing'
import { testSessionDriver } from 'mimarjs/testing/conformance'
import { anyone, input, v } from 'mimarjs/validation'
import { join } from 'node:path'
import { setup } from '../fixtures/app/bootstrap.ts'

testSessionDriver('cookie', 'cookie')
testSessionDriver('memory', (context) => new MemorySessionStore(context.clock))
testSessionDriver('file', (context) => new FileSessionStore(join(context.basePath, 'sessions'), context.clock))

const SignUp = input({ email: v.string().required().email(), password: v.password().required().min(8), name: v.string() }).authorize(anyone)

const application = setup
    .withRouting((routing) => {
        routing.web((route) => {
            route.post('/cart', async () => {
                session.put('cart', [...session.get<number[]>('cart', []), 1])
                return json(session.get('cart'))
            })
            route.get('/cart', () => json(session.get('cart') ?? null))
            route.post('/save', () => redirect('/status').with('status', 'Saved.'))
            route.get('/status', () => json({ status: flash.get('status') ?? null }))
            route.get('/sign-up', () => json({ errors: errors.all(), email: old('email') ?? null, password: old('password') ?? null }))
            route.post('/sign-up', async (request: HttpRequest) => json(await request.validate(SignUp)))
            route.get('/errors', () =>
                json(
                    ['constructor', 'toString', 'email'].map((field) => ({
                        has: errors.has(field),
                        get: errors.get(field),
                        first: errors.first(field),
                        inAll: typeof errors.all()[field],
                    })),
                ),
            )
            route.get('/old', () =>
                json(
                    Object.fromEntries(
                        ['constructor', 'toString', 'name.constructor'].map((path) => [path, old(path) ?? typeof old(path)]),
                    ),
                ),
            )
            route.post('/back', () => back('/fallback'))
            route.post('/regenerate', () => {
                const before = session.id()
                session.regenerate()
                return json({ before, after: session.id() })
            })
            route.post('/big', () => {
                session.put('big', 'x'.repeat(5000))
                return json({})
            })
            route.post('/slow/{n}', async (request: HttpRequest<{ n: string }>) => {
                await wait(Number(request.param('n')) % 5)
                session.put(`key${request.param('n')}`, true)
                return json({})
            })
            route.get('/theme', (request: HttpRequest) => text(request.cookie('theme') ?? 'none').cookie('theme', 'dark'))
            route.get('/colour', (request: HttpRequest) => text(request.cookie('colour') ?? 'none'))
        })
        routing.api((route) => {
            route.get('/session', () => json(session.get('cart') ?? null))
        })
    })
    .create()

const app = (env: Record<string, string | undefined> = {}) => createTestApp(application, { env: { LOG_CHANNEL: 'null', ...env } })

describe('sessions over HTTP', () => {
    for (const driver of ['cookie', 'memory', 'file']) {
        test(`values persist between requests (${driver})`, async () => {
            const instance = await app({ SESSION_DRIVER: driver })
            ;(await instance.post('/cart')).assertOk().assertJson([1])
            ;(await instance.post('/cart')).assertOk().assertJson([1, 1])
            ;(await instance.get('/cart')).assertJson([1, 1])
            await instance.app.close()
        })
    }

    test('the session cookie is HttpOnly, SameSite=Lax and lives as long as the session', async () => {
        const instance = await app()
        const response = await instance.get('/cart')
        const cookie = response.cookies().find((item) => item.name === 'mimar-session')
        assert.ok(cookie, 'the session cookie is set')
        assert.equal(cookie.attributes.httponly, true)
        assert.equal(cookie.attributes.samesite, 'Lax')
        assert.equal(cookie.attributes.path, '/')
        assert.equal(cookie.attributes['max-age'], '7200')
        assert.equal(cookie.attributes.secure, undefined)
        await instance.app.close()
    })

    test('a flashed value is there on the next request only', async () => {
        const instance = await app()
        ;(await instance.post('/save')).assertRedirect('/status').assertFlash('status', 'Saved.')
        ;(await instance.get('/status')).assertJson({ status: 'Saved.' })
        ;(await instance.get('/status')).assertJson({ status: null })
        await instance.app.close()
    })

    test('a failed form goes back with its errors and input, never the password', async () => {
        const instance = await app()
        await instance.get('/sign-up')
        const failed = await instance.post('/sign-up', {
            form: { email: 'nope', password: 'short', name: 'Ada' },
            headers: { accept: 'text/html' },
        })
        failed.assertRedirect('/sign-up').assertInvalid({ email: 'valid email', password: 'at least 8' })
        const form = await instance.get('/sign-up')
        form.assertJson({ email: 'nope', password: null })
        assert.deepEqual(Object.keys(form.json<{ errors: object }>().errors).sort(), ['email', 'password'])
        ;(await instance.get('/sign-up')).assertJson({ errors: {}, email: null })
        await instance.app.close()
    })

    test('errors gives the messages of the fields that failed, and nothing an object inherits', async () => {
        const instance = await app()
        const none = { has: false, get: [], first: null, inAll: 'undefined' }
        ;(await instance.get('/errors')).assertJson([none, none, none])
        await instance.post('/sign-up', { form: { email: 'nope', password: 'long enough' }, headers: { accept: 'text/html' } })
        const email = (await instance.get('/errors')).json<{ has: boolean; first: string; inAll: string }[]>()[2]!
        assert.deepEqual([email.has, email.inAll], [true, 'object'])
        assert.match(email.first, /valid email/)
        ;(await instance.get('/errors')).assertJson([none, none, none])
        await instance.app.close()
    })

    test('old() gives the fields that were sent, constructor included, and nothing an object inherits', async () => {
        const instance = await app()
        await instance.post('/sign-up', { form: { email: 'nope', name: 'Ada' }, headers: { accept: 'text/html' } })
        ;(await instance.get('/old')).assertJson({ constructor: 'undefined', toString: 'undefined', 'name.constructor': 'undefined' })
        await instance.post('/sign-up', { form: { email: 'nope', constructor: 'kept' }, headers: { accept: 'text/html' } })
        ;(await instance.get('/old')).assertJson({ constructor: 'kept', toString: 'undefined', 'name.constructor': 'undefined' })
        await instance.app.close()
    })

    test('back() goes to the Referer on this site, else the last page viewed, else the fallback', async () => {
        const instance = await app()
        ;(await instance.post('/back')).assertRedirect('/fallback')
        ;(await instance.from('http://localhost/cart?page=2').post('/back')).assertRedirect('/cart?page=2')
        ;(await instance.from('https://evil.example/').post('/back')).assertRedirect('/fallback')
        await instance.get('/status?tab=1')
        ;(await instance.post('/back')).assertRedirect('/status?tab=1')
        // JSON requests are not pages to come back to
        await instance.get('/cart', { headers: { accept: 'application/json' } })
        ;(await instance.post('/back')).assertRedirect('/status?tab=1')
        await instance.app.close()
    })

    test('regenerate() gives a new id; the old cookie no longer opens the session', async () => {
        const instance = await app({ SESSION_DRIVER: 'memory' })
        await instance.withSession({ cart: [9] }).get('/cart')
        const before = await instance.session()
        const ids = (await instance.post('/regenerate')).json<{ before: string; after: string }>()
        assert.notEqual(ids.after, ids.before)
        const now = await instance.session()
        assert.deepEqual(now.cart, [9])
        assert.notEqual(now._token, before._token)
        await instance.app.close()
    })

    test('the session cookie stays the same while its id does, until the key changes', async () => {
        const wire = (response: TestResponse) => response.cookies().find((item) => item.name === 'mimar-session')!.value
        const instance = await app({ SESSION_DRIVER: 'file' })
        const cookie = wire(await instance.post('/cart'))
        assert.equal(wire(await instance.post('/cart')), cookie)
        const rotated = await app({ SESSION_DRIVER: 'file', APP_KEY: generateKey(), APP_PREVIOUS_KEYS: instance.config.app.key })
        const moved = await rotated.withUnencryptedCookie('mimar-session', cookie).get('/cart')
        moved.assertJson([1, 1])
        assert.notEqual(wire(moved), cookie)
        assert.equal(rotated.app.resolve(Encrypter).forPurpose('session').isCurrent(wire(moved)), true)
        await instance.app.close()
        await rotated.app.close()
    })

    test('withSession() starts the request with values', async () => {
        const instance = await app()
        ;(await instance.withSession({ cart: [4, 5] }).get('/cart')).assertJson([4, 5])
        await instance.app.close()
    })

    test('the session expires after its lifetime', async () => {
        const instance = await app({ SESSION_LIFETIME: '30 minutes' })
        await instance.post('/cart')
        instance.travel('29 minutes')
        ;(await instance.get('/cart')).assertJson([1])
        instance.travel('31 minutes')
        ;(await instance.get('/cart')).assertExactJson(null)
        await instance.app.close()
    })

    test('concurrent requests on one session keep every write', async () => {
        const instance = await app({ SESSION_DRIVER: 'memory' })
        await instance.get('/cart')
        const responses = await Promise.all(Array.from({ length: 12 }, (_, n) => instance.post(`/slow/${n}`)))
        for (const response of responses) response.assertOk()
        const data = await instance.session()
        for (let n = 0; n < 12; n++) assert.equal(data[`key${n}`], true, `key${n} was kept`)
        await instance.app.close()
    })

    test('a cookie session larger than a cookie fails with the documented error', async () => {
        const instance = await app({ SESSION_DRIVER: 'cookie' })
        ;(await instance.post('/big')).assertServerError()
        assert.match(
            new SessionTooLargeError(5321).message,
            /^The session is 5321 bytes once encrypted, more than the 4096 bytes a browser keeps in a cookie\. .*SESSION_DRIVER=file\.$/,
        )
        const server = await app({ SESSION_DRIVER: 'memory' })
        ;(await server.post('/big')).assertOk()
        await instance.app.close()
        await server.app.close()
    })

    test('api routes have no session', async () => {
        const instance = await app({ APP_DEBUG: 'true' })
        const response = await instance.get('/api/session', { headers: { accept: 'application/json' } })
        response.assertServerError().assertSee('Move the route to routes/web.ts, or add startSession() to its middleware.')
        await instance.app.close()
    })

    test('the session helpers need a session', async () => {
        const instance = await app()
        await instance.app.scope(() => {
            assert.throws(() => session.get('x'), {
                code: 'E_SESSION_NOT_STARTED',
                message:
                    'session.get() needs a session, and this route has none. Move the route to routes/web.ts, or add startSession() to its middleware.',
            })
            assert.throws(() => session.put('when', Temporal.Now.instant() as never), { code: 'E_SESSION_NOT_STARTED' })
        })
        await instance.app.close()
    })
})

describe('encrypted cookies', () => {
    test('cookies the application sets are encrypted, and read back decrypted', async () => {
        const instance = await app()
        const first = await instance.get('/theme')
        first.assertSee('none').assertCookie('theme', 'dark')
        const raw = first.cookies().find((item) => item.name === 'theme')!.value
        assert.notEqual(raw, 'dark')
        ;(await instance.get('/theme')).assertSee('dark')
        await instance.app.close()
    })

    test('an altered or moved cookie reads as absent', async () => {
        const instance = await app()
        ;(await instance.withUnencryptedCookie('theme', 'dark').get('/theme')).assertSee('none')
        const sealed = (await instance.get('/theme')).cookies().find((item) => item.name === 'theme')!.value
        ;(await instance.withUnencryptedCookie('colour', sealed).get('/colour')).assertSee('none')
        ;(await instance.withCookie('colour', 'blue').get('/colour')).assertSee('blue')
        const other = await app()
        ;(await other.withUnencryptedCookie('theme', sealed).get('/theme')).assertSee('none')
        await instance.app.close()
        await other.app.close()
    })

    test('a cookie set again with the value it came with is sent as it came, unless an older key made it', async () => {
        const instance = await app()
        const wire = (response: TestResponse, name: string) => response.cookies().find((item) => item.name === name)!.value
        const first = await instance.get('/theme')
        const second = await instance.get('/theme')
        second.assertSee('dark')
        assert.equal(wire(second, 'theme'), wire(first, 'theme'))
        assert.equal(wire(second, 'XSRF-TOKEN'), wire(first, 'XSRF-TOKEN'))
        // A new value is encrypted.
        ;(await instance.withUnencryptedCookie('theme', wire(first, 'theme')).get('/colour')).assertSee('none')

        // After a key rotation, a cookie made with the previous key is encrypted again with the new one.
        const rotated = await app({ APP_KEY: generateKey(), APP_PREVIOUS_KEYS: instance.config.app.key })
        const moved = await rotated.withUnencryptedCookie('theme', wire(first, 'theme')).get('/theme')
        moved.assertSee('dark')
        const value = wire(moved, 'theme')
        assert.notEqual(value, wire(first, 'theme'))
        assert.equal(rotated.app.resolve(Encrypter).forPurpose('cookies').isCurrent(value), true)
        await instance.app.close()
        await rotated.app.close()
    })
})

describe('session configuration', () => {
    test('defaults and startup problems', async () => {
        // Tests keep sessions in memory unless they name a driver; an application's own default is database.
        const instance = await app({ APP_NAME: 'My Shop' })
        assert.equal(instance.config.session.driver, 'memory')
        await instance.app.close()
        const own = await app({ APP_NAME: 'My Shop', SESSION_DRIVER: undefined })
        assert.equal(own.config.session.cookie, 'my-shop-session')
        assert.equal(own.config.session.driver, 'database')
        assert.equal(own.config.session.secure, false)
        assert.equal(own.config.session.connection, null)
        assert.equal(own.config.session.table, 'sessions')
        await own.app.close()
        await assert.rejects(app({ SESSION_DRIVER: 'carrier-pigeon' }), (error: Error & { problems?: { message: string }[] }) => {
            assert.ok(
                error.problems?.some(
                    (problem) =>
                        problem.message ===
                        'SESSION_DRIVER is "carrier-pigeon", which is not a session driver. Use cookie, database, file, memory or redis, or register one with app.session().extend().',
                ),
            )
            return true
        })
        await assert.rejects(
            app({ SESSION_DRIVER: 'database', SESSION_CONNECTION: 'reporting' }),
            (error: Error & { problems?: { message: string }[] }) => {
                assert.ok(
                    error.problems?.some(
                        (problem) =>
                            problem.message ===
                            'SESSION_CONNECTION is "reporting", which is not a database connection. Use one of: default.',
                    ),
                )
                return true
            },
        )
        await assert.rejects(
            app({ SESSION_DRIVER: 'redis', SESSION_CONNECTION: 'sessions' }),
            (error: Error & { problems?: { message: string }[] }) => {
                assert.ok(
                    error.problems?.some(
                        (problem) =>
                            problem.message ===
                            'SESSION_CONNECTION is "sessions", which is not a Redis connection. Use one of: default, cache.',
                    ),
                )
                return true
            },
        )
        await assert.rejects(app({ SESSION_SAME_SITE: 'none' }), /SESSION_SAME_SITE is none, which browsers accept only on secure cookies/)
    })

    test('the server does not start while the database says the sessions table is missing', async () => {
        const env = { SESSION_DRIVER: 'database', DB_CONNECTION: 'sqlite', DB_DATABASE: ':memory:' }
        const instance = await app(env)
        const stop = new AbortController()
        const serve = () => instance.app.serve({ host: '127.0.0.1', port: 0, signal: stop.signal, onListening: () => stop.abort() })
        await assert.rejects(serve(), (error: StartupError) => {
            assert.deepEqual(error.problems, [
                {
                    code: 'E_NO_SESSION_TABLE',
                    message:
                        'SESSION_DRIVER is database, and the table "sessions" does not exist on the database connection "default". Make it with a migration that calls await session.createTable() (session from mimarjs/session), then run npx mimar migrate; or keep sessions elsewhere: SESSION_DRIVER=file.',
                },
            ])
            return true
        })
        // `serve` shows it as the problems found at boot are shown, and is not logged as an error.
        const logged = await instance.app.scope(async () => log.fake())
        ;(await instance.app.command('serve --host 127.0.0.1 --port 0'))
            .assertExitCode(1)
            .assertErrorOutputContains('Mimar could not start. 1 problem was found:')
            .assertErrorOutputContains('SESSION_DRIVER is database, and the table "sessions" does not exist')
        assert.deepEqual(logged.records, [])
        await instance.app.scope(() => session.createTable())
        await serve()
        assert.equal(stop.signal.aborted, true, 'the server listened')
        await instance.app.close()

        // An application whose routes never use the session (an API) starts without the table.
        const api = Application.configure({ basePath: join(import.meta.dirname, '..', 'fixtures', 'app') })
            .withRouting((routing) => routing.api((route) => route.get('/ping', () => json({}))))
            .create()
        const apiOnly = await createTestApp(api, { env: { LOG_CHANNEL: 'null', ...env } })
        const listened = new AbortController()
        await apiOnly.app.serve({ host: '127.0.0.1', port: 0, signal: listened.signal, onListening: () => listened.abort() })
        assert.equal(listened.signal.aborted, true, 'the server listened')
        await apiOnly.app.close()

        // A database that cannot be reached says nothing here: requests and the health route report it.
        const unreachable = await app({
            SESSION_DRIVER: 'database',
            DB_CONNECTION: 'pgsql',
            DB_HOST: '127.0.0.1',
            DB_PORT: '1',
            DB_DATABASE: 'none',
        })
        const later = new AbortController()
        await unreachable.app.serve({ host: '127.0.0.1', port: 0, signal: later.signal, onListening: () => later.abort() })
        assert.equal(later.signal.aborted, true, 'the server listened')
        await unreachable.app.close()
    })

    test('the database driver without its table says how to make it', async () => {
        const instance = await app({ SESSION_DRIVER: 'database', DB_CONNECTION: 'sqlite', DB_DATABASE: ':memory:' })
        const logged = await instance.app.scope(async () => log.fake())
        ;(await instance.post('/cart')).assertServerError()
        const message =
            'The database session driver keeps sessions in the table "sessions", which does not exist. Make it with a migration that calls await session.createTable() (session from mimarjs/session), then run npx mimar migrate; or keep sessions elsewhere: SESSION_DRIVER=file.'
        logged.assertLogged('error', message)
        const reported = logged.records.find((record) => record.message === message)
        assert.equal((reported?.context.error as { code?: string } | undefined)?.code, 'E_NO_SESSION_TABLE')
        await instance.app.scope(() => session.createTable())
        ;(await instance.post('/cart')).assertOk().assertJson([1])
        await instance.app.close()
    })
})
