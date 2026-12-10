// Setting up authentication: what withAuth() accepts, the startup problems it reports, and how the middleware behaves
// without the pages or without a guard. Signing in against a database is in session-auth.ts.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { StartupError } from 'mimarjs'
import { auth, authenticate, authVia, confirmPassword, guest, verified } from 'mimarjs/auth'
import { json, text } from 'mimarjs/http'
import { Password } from 'mimarjs/hash'
import { column, Model } from 'mimarjs/model'
import type { Router } from 'mimarjs/routing'
import { createTestApp } from 'mimarjs/testing'
import { setup } from '../fixtures/app/bootstrap.ts'
import { home, showLogin, User } from './fixture.ts'

class Visitor extends Model('visitors', { id: column.id(), email: column.string() }) {}
class Member extends Model('members', { id: column.id(), username: column.string(), password: column.password() }) {}

const env = { LOG_CHANNEL: 'null' }

function routes(route: Router): void {
    route.get('/login', showLogin)
    route.get('/home', home)
    route.get('/private', () => text('private')).middleware(authenticate())
    route.get('/guests', () => text('guests')).middleware(guest())
    route.get('/verified', () => text('verified')).middleware(verified())
    route.get('/sensitive', () => text('sensitive')).middleware(confirmPassword())
    route.get('/whoami', () => json({ check: auth.check(), id: auth.id() }))
}

async function startupProblems(configure: Parameters<typeof setup.withAuth>[0], web: (route: Router) => void = routes) {
    const app = setup
        .withRouting((routing) => routing.web(web))
        .withAuth(configure)
        .create()
    try {
        const instance = await createTestApp(app, { env })
        await instance.app.close()
    } catch (error) {
        assert.ok(error instanceof StartupError, String(error))
        return error.problems.filter((problem) => problem.code === 'E_AUTH_SETUP').map((problem) => problem.message)
    }
    return []
}

describe('withAuth() problems are reported at startup', () => {
    test('a valid setup has none', async () => {
        assert.deepEqual(
            await startupProblems((auth) => {
                auth.session(User)
                auth.pages({ login: showLogin, home })
            }),
            [],
        )
    })

    test('the guard is set once', async () => {
        const problems = await startupProblems((auth) => {
            auth.session(User)
            auth.session(User)
        })
        assert.deepEqual(problems, ['auth.session() is called twice. There is one session guard: call it once, in bootstrap/app.ts.'])
    })

    test('the user model needs a password column and the column users sign in with', async () => {
        const problems = await startupProblems((auth) => auth.session(Visitor as never))
        assert.equal(problems.length, 1)
        assert.match(
            problems[0] ?? '',
            /Visitor has no password column, so nobody can sign in\. Declare it: password: column\.password\(\)\./,
        )
        const [email] = await startupProblems((auth) => auth.session(Member))
        assert.match(
            email ?? '',
            /Member has no email column to sign in with\. Declare it, or name another: auth\.session\(Member, \{ username: 'username' \}\)/,
        )
        assert.deepEqual(await startupProblems((auth) => auth.session(Member, { username: 'username' })), [])
        const [notModel] = await startupProblems((auth) => auth.session({} as never))
        assert.equal(notModel, 'auth.session() takes the user model: auth.session(User).')
    })

    test('pages are handlers, and each is on a route', async () => {
        const [urls] = await startupProblems((auth) => auth.pages({ login: '/login', home: '/home' } as never))
        assert.match(urls ?? '', /auth\.pages\(\) takes handlers, not URLs: login, home\./)
        const [missing] = await startupProblems((auth) => auth.pages({ login: showLogin } as never))
        assert.match(missing ?? '', /auth\.pages\(\) needs the login and home handlers/)
        const unrouted = () => text('nowhere')
        const [page] = await startupProblems((auth) => auth.pages({ login: showLogin, home, verificationNotice: unrouted }))
        assert.equal(page, 'auth.pages(): the verificationNotice page (unrouted) is not registered on any route. Add a GET route for it.')
    })
})

describe('without auth.pages()', () => {
    const application = setup
        .withRouting((routing) => routing.web(routes))
        .withAuth((auth) => auth.session(User))
        .create()

    test('a guest gets 401 from authenticate(), in HTML and in JSON', async () => {
        const instance = await createTestApp(application, { env })
        ;(await instance.get('/private')).assertUnauthorized().assertSee('Unauthenticated.')
        ;(await instance.get('/private', { headers: { accept: 'application/json' } }))
            .assertUnauthorized()
            .assertJson({ message: 'Unauthenticated.' })
        await instance.app.close()
    })

    test('confirmPassword() answers 423 without a confirmPassword page, and 401 to a guest', async () => {
        const instance = await createTestApp(application, { env })
        const client = instance.actingAs({ id: 1 } as never)
        ;(await client.get('/sensitive')).assertStatus(423).assertSee('Password confirmation required.')
        ;(await client.get('/sensitive', { headers: { accept: 'application/json' } }))
            .assertStatus(423)
            .assertJson({ message: 'Password confirmation required.' })
        ;(await instance.get('/sensitive')).assertUnauthorized()
        await instance.app.close()
    })

    test('guest() sends a signed-in user to /', async () => {
        const instance = await createTestApp(application, { env })
        ;(await instance.get('/guests')).assertOk()
        ;(await instance.actingAs({ id: 1 } as never).get('/guests')).assertRedirect('/')
        await instance.app.close()
    })
})

describe('without emailVerifiedAt', () => {
    test('verified() explains what the model is missing', async () => {
        const application = setup
            .withRouting((routing) => routing.web(routes))
            .withAuth((auth) => auth.session(Member, { username: 'username' }))
            .create()
        const instance = await createTestApp(application, { env: { ...env, APP_DEBUG: 'true' } })
        const response = await instance.actingAs({ id: 1 } as never).get('/verified', { headers: { accept: 'application/json' } })
        response.assertServerError()
        assert.match(response.text, /verified\(\) reads emailVerifiedAt, and Member has no such column/)
        ;(await instance.get('/verified')).assertUnauthorized()
        await instance.app.close()
    })
})

describe('without a guard', () => {
    const application = setup
        .withRouting((routing) => {
            routing.web(routes)
            routing.api((route) => {
                const token = authVia((request) => (request.bearerToken() === 'secret' ? ({ id: 7 } as never) : null))
                route.get('/whoami', () => json({ check: auth.check(), id: auth.id() })).middleware(token)
            })
        })
        .create()

    test('the web group reads no user, and signing in says what to set up', async () => {
        const instance = await createTestApp(application, { env })
        ;(await instance.get('/whoami')).assertJson({ check: false, id: null })
        await assert.rejects(
            instance.app.scope(() => auth.attempt({ email: 'ada@example.com', password: new Password('secret-password') })),
            { code: 'E_AUTH_NOT_CONFIGURED', message: /auth\.attempt\(\) needs the session guard\. Set it up in bootstrap\/app\.ts/ },
        )
        await assert.rejects(
            instance.app.scope(() => auth.logout()),
            { code: 'E_AUTH_NO_SESSION' },
        )
        await instance.app.close()
    })

    test('authVia() works on its own', async () => {
        const instance = await createTestApp(application, { env })
        ;(await instance.withToken('secret').get('/api/whoami')).assertJson({ check: true, id: 7 })
        ;(await instance.get('/api/whoami')).assertJson({ check: false, id: null })
        await instance.app.close()
    })

    test('actingAs() still signs requests in', async () => {
        const instance = await createTestApp(application, { env })
        const client = instance.actingAs({ id: 3 } as never)
        ;(await client.get('/whoami')).assertJson({ check: true, id: 3 })
        ;(await client.get('/private')).assertOk()
        await client.assertAuthenticated()
        await instance.app.close()
    })
})
