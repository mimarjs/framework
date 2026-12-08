// Error responses: the resolution order, custom and debug pages, no leaks outside debug mode; and the other M2 page
// features: maintenance mode, method spoofing, Precognition, head metadata, translations.
import assert from 'node:assert/strict'
import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { abort, HttpError, MimarError, StartupError } from 'mimarjs'
import { context, contextKey } from 'mimarjs'
import { html as htmlResponse, type HttpRequest, json, redirect, text, ThrottleError, TokenMismatchError } from 'mimarjs/http'
import { SessionTooLargeError } from 'mimarjs/session'
import { createTestApp } from 'mimarjs/testing'
import { anyone, input, v, ValidationError } from 'mimarjs/validation'
import { csrfField, head, html, methodField, t } from 'mimarjs/view'
import { setup } from '../fixtures/pages-app/bootstrap.ts'

class CardDeclined extends Error {
    status = 402
}

class Teapot extends Error {
    render() {
        return text('I render myself', 418)
    }
}

const secret = 'postgres://admin:hunter2@db.internal/app'

const builtIn: [string, () => unknown][] = [
    ['an Error with a secret', () => new Error(`connection to ${secret} failed`)],
    ['a TypeError', () => new TypeError(`Cannot read ${secret}`)],
    ['a MimarError', () => new MimarError('E_SOMETHING', `the key is ${secret}`)],
    ['an HttpError 500', () => new HttpError(500, `oops ${secret}`)],
    ['an HttpError 503', () => new HttpError(503, `down because ${secret}`)],
    ['a StartupError', () => new StartupError([{ code: 'E_X', message: `bad ${secret}` }])],
    ['a SessionTooLargeError', () => Object.assign(new SessionTooLargeError(9000), { message: `9000 bytes ${secret}` })],
    ['a thrown string', () => `just a string ${secret}`],
    ['a thrown object', () => ({ secret })],
]

const Contact = input({ email: v.string().required().email(), message: v.string().required().min(10) }).authorize(anyone)
const greeting = contextKey<string>('greeting')

const application = setup
    .withRouting((routing) => {
        routing.web((route) => {
            route.get('/throw/{index}', (request: HttpRequest<{ index: string }>) => {
                throw builtIn[Number(request.param('index'))]![1]()
            })
            route.get('/declined', () => {
                throw new CardDeclined('The card was declined.')
            })
            route.get('/teapot', () => {
                throw new Teapot()
            })
            route.get('/forbidden', () => abort(403, 'Only the author can do that.'))
            route.get('/missing', () => abort(404))
            route.get('/hostile', () => {
                context.set(greeting, '<img src=x onerror=alert(1)>')
                throw new Error('<script>alert("message")</script>')
            })
            route.post('/contact', async (request: HttpRequest) => {
                const form = await request.validate(Contact)
                return json({ sent: form.email })
            })
            route.put('/photos/{id}', (request: HttpRequest<{ id: string }>) => json({ method: request.method, id: request.param('id') }))
            route.delete('/photos/{id}', () => json({ deleted: true }))
            route.get('/form', () => htmlResponse(html`<form method="post">${csrfField()}${methodField('DELETE')}</form>`))
            route
                .get('/post', () => {
                    head.merge({ title: 'Hello <World>', description: 'A "post"', canonical: true })
                    return htmlResponse(html`<head>${head()}</head>`)
                })
                .head({ og: { type: 'article' }, robots: 'noindex' })
            route.get('/hello', () => text(t('Hello, :name!', { name: 'Ada' })))
            route.get('/home', () => redirect('/post'))
        })
        routing.health('/up')
    })
    .withExceptions((exceptions) => {
        exceptions.render(CardDeclined, (error) => json({ declined: error.message }, 402))
        exceptions.render(Teapot, () => text('the application renderer', 200))
        exceptions.dontFlash('message')
    })
    .create()

const app = (env: Record<string, string> = {}) => createTestApp(application, { env: { LOG_CHANNEL: 'null', ...env } })

describe('error responses', () => {
    test('with APP_DEBUG off, no error leaks its message or stack, in any format', async () => {
        const instance = await app({ APP_DEBUG: 'false' })
        for (const [index, [name]] of builtIn.entries()) {
            for (const accept of ['text/html', 'application/json', 'text/plain']) {
                const response = await instance.get(`/throw/${index}`, { headers: { accept } })
                assert.ok(response.status >= 500, `${name} as ${accept} answered ${response.status}`)
                assert.ok(!response.text.includes('hunter2'), `${name} as ${accept} leaked the secret:\n${response.text}`)
                assert.ok(!/\bat .+:\d+:\d+/.test(response.text), `${name} as ${accept} leaked a stack:\n${response.text}`)
            }
        }
        await instance.app.close()
    })

    test("4xx keep their message; 5xx use the application's 5xx page", async () => {
        const instance = await app()
        ;(await instance.get('/forbidden', { headers: { accept: 'application/json' } }))
            .assertForbidden()
            .assertExactJson({ message: 'Only the author can do that.' })
        ;(await instance.get('/missing', { headers: { accept: 'text/html' } })).assertNotFound().assertSee('<h1>Lost? (404 Not Found)</h1>')
        ;(await instance.get('/no-such-page', { headers: { accept: 'text/html' } })).assertNotFound().assertSee('Lost?')
        ;(await instance.get('/throw/0', { headers: { accept: 'text/html' } }))
            .assertStatus(500)
            .assertSee('<h1>Our fault (500)</h1><p>Server Error</p>')
        ;(await instance.get('/forbidden', { headers: { accept: 'text/html' } })).assertForbidden().assertSee('403 Forbidden')
        await instance.app.close()
    })

    test("resolution order: the error's own render(), then the application's renderers, then its status", async () => {
        const instance = await app()
        ;(await instance.get('/teapot')).assertStatus(418).assertSee('I render myself')
        ;(await instance.get('/declined')).assertStatus(402).assertExactJson({ declined: 'The card was declined.' })
        await instance.app.close()
    })

    test('the debug page shows the error and its source, and escapes everything it prints', async () => {
        const instance = await app({ APP_DEBUG: 'true' })
        const page = await instance.get('/hostile', { headers: { accept: 'text/html', cookie: 'secret-cookie=hunter2' } })
        page.assertStatus(500)
        page.assertSee('&lt;script&gt;alert(&quot;message&quot;)&lt;/script&gt;')
        page.assertDontSee('<script>alert(')
        page.assertDontSee('<img src=x')
        page.assertSee('errors.test.ts')
        page.assertSee('class="line current"')
        page.assertSee('[redacted]')
        page.assertDontSee('hunter2')
        page.assertSee('greeting')
        const json = await instance.get('/throw/0', { headers: { accept: 'application/json' } })
        assert.equal(json.json<{ exception: string }>().exception, 'Error')
        await instance.app.close()
    })

    test('built-in errors and their statuses', () => {
        assert.equal(new TokenMismatchError().status, 419)
        assert.equal(new ThrottleError({ limit: 1, retryAfter: 1 }).status, 429)
        assert.equal(new ValidationError({ a: ['x'] }).status, 422)
    })
})

describe('validation failures', () => {
    test('a browser form goes back with errors and input, except fields in dontFlash', async () => {
        const instance = await app()
        await instance.get('/form')
        const response = await instance.post('/contact', {
            form: { email: 'ada@example.com', message: 'short' },
            headers: { accept: 'text/html' },
        })
        response.assertRedirect('/form').assertInvalid({ message: 'at least 10' })
        assert.deepEqual(response.session()._old_input, { email: 'ada@example.com' })
        await instance.app.close()
    })

    test('Precognition: validates only, answers 204 or 422, and filters by Precognition-Validate-Only', async () => {
        const instance = await app()
        const headers = { precognition: 'true', accept: 'application/json' }
        const passed = await instance.post('/contact', { headers, json: { email: 'ada@example.com', message: 'long enough message' } })
        passed.assertNoContent().assertHeader('precognition-success', 'true').assertHeader('vary', 'Precognition')
        const failed = await instance.post('/contact', { headers, json: { email: 'nope', message: 'short' } })
        failed.assertUnprocessable().assertHeader('precognition', 'true').assertInvalid(['email', 'message'])
        const onlyEmail = await instance.post('/contact', {
            headers: { ...headers, 'precognition-validate-only': 'email' },
            json: { email: 'ada@example.com', message: '' },
        })
        onlyEmail.assertNoContent()
        const emailFails = await instance.post('/contact', {
            headers: { ...headers, 'precognition-validate-only': 'email' },
            json: { email: 'x', message: '' },
        })
        emailFails.assertUnprocessable().assertValid(['message']).assertInvalid('email')
        await instance.app.close()
    })
})

describe('maintenance mode', () => {
    test('down answers 503 with Retry-After; the secret lets a browser in; up ends it', async () => {
        const instance = await app()
        const file = join(instance.app.basePath, 'storage', 'framework', 'down')
        try {
            const down = await instance.command('down', ['--secret=let-me-in-a1b2c3d4', '--retry=60'])
            down.assertSuccessful()
            down.assertOutputContains('maintenance mode')
            ;(await instance.get('/post', { headers: { accept: 'text/html' } }))
                .assertStatus(503)
                .assertHeader('retry-after', '60')
                .assertSee('Our fault (503)')
            // the health route still answers, so the load balancer keeps the instance
            ;(await instance.get('/up')).assertOk()
            ;(await instance.get('/let-me-in-a1b2c3d4')).assertRedirect('/')
            ;(await instance.get('/post')).assertOk()
            ;(await instance.command('up')).assertSuccessful()
            assert.equal(existsSync(file), false)
            ;(await instance.withUnencryptedCookie('mimar_maintenance', '').get('/post')).assertOk()
        } finally {
            rmSync(file, { force: true })
        }
        await instance.app.close()
    })

    test('down refuses a secret shorter than 16 characters, and stays up', async () => {
        const instance = await app()
        const file = join(instance.app.basePath, 'storage', 'framework', 'down')
        try {
            for (const secret of ['let-me-in', '123456789012345', '']) {
                ;(await instance.command('down', [`--secret=${secret}`]))
                    .assertExitCode(1)
                    .assertErrorOutputContains(
                        'The secret must be at least 16 characters long, so it cannot be guessed. Run "npx mimar down --with-secret" to have one made for you.',
                    )
                assert.equal(existsSync(file), false, secret)
            }
            ;(await instance.command('down', ['--secret=1234567890123456'])).assertSuccessful()
        } finally {
            rmSync(file, { force: true })
        }
        await instance.app.close()
    })

    test('down --with-secret makes up a secret and prints the link that lets a browser in', async () => {
        const instance = await app()
        const file = join(instance.app.basePath, 'storage', 'framework', 'down')
        try {
            const down = await instance.command('down', ['--with-secret'])
            down.assertSuccessful()
            const link = /Visit (\S+) to use it anyway/.exec(down.output)?.[1]
            assert.ok(link !== undefined, down.output)
            const secret = new URL(link).pathname.slice(1)
            assert.match(secret, /^[\w-]{24}$/)
            ;(await instance.get('/post')).assertStatus(503)
            ;(await instance.get(`/${secret}`)).assertRedirect('/')
            ;(await instance.get('/post')).assertOk()
        } finally {
            rmSync(file, { force: true })
        }
        await instance.app.close()
    })
})

describe('forms', () => {
    test('a POST with _method is routed as PUT or DELETE', async () => {
        const instance = await app()
        ;(await instance.post('/photos/7', { form: { _method: 'PUT' } })).assertJson({ method: 'PUT', id: '7' })
        ;(await instance.post('/photos/7?_method=DELETE')).assertJson({ deleted: true })
        ;(await instance.post('/photos/7', { form: { _method: 'GET' } })).assertStatus(405)
        await instance.app.close()
    })

    test('csrfField() and methodField()', async () => {
        const instance = await app()
        const response = await instance.get('/form')
        const token = (await instance.session())._token as string
        response.assertSee(`<input type="hidden" name="_token" value="${token}"><input type="hidden" name="_method" value="DELETE">`)
        assert.throws(() => methodField('GET' as never), { message: 'methodField() takes PUT, PATCH or DELETE, not GET.' })
        await instance.app.close()
    })
})

describe('head metadata and translations', () => {
    test("defaults, the route's and the request's own, escaped", async () => {
        const instance = await app()
        const response = await instance.get('/post')
        response.assertSee('<title>Hello &lt;World&gt; · Fixture</title>')
        response.assertSee('<meta name="description" content="A &quot;post&quot;">')
        response.assertSee('<meta name="robots" content="noindex">')
        response.assertSee('<link rel="canonical" href="http://localhost:8000/post">')
        response.assertSee('<meta property="og:type" content="article">')
        response.assertSee('<meta property="og:site_name" content="Fixture">')
        await instance.app.close()
    })

    test('canonical: true is built on APP_URL, whatever Host the request names', async () => {
        const instance = await app({ APP_URL: 'https://acme.test/app' })
        const response = await instance.get('/post?page=2', { headers: { host: 'evil.example' } })
        response.assertSee('<link rel="canonical" href="https://acme.test/post">')
        response.assertSee('<meta property="og:url" content="https://acme.test/post">')
        response.assertDontSee('evil.example')
        await instance.app.close()
    })

    test('canonical: true needs an http or https APP_URL', async () => {
        for (const url of ['acme.test', 'localhost:8000', 'ftp://acme.test']) {
            const instance = await app({ APP_URL: url, APP_DEBUG: 'true' })
            const response = await instance.get('/post', { headers: { accept: 'application/json' } })
            response.assertStatus(500)
            assert.equal(
                response.json<{ message: string }>().message,
                `canonical: true builds the page's URL on APP_URL, which must be an http or https URL such as https://example.com, not "${url}".`,
            )
            await instance.app.close()
        }
    })

    test('t() uses lang/<locale>.json', async () => {
        const french = await app({ APP_LOCALE: 'fr' })
        ;(await french.get('/hello')).assertSee('Bonjour, Ada !')
        const english = await app()
        ;(await english.get('/hello')).assertSee('Hello, Ada!')
        await french.app.close()
        await english.app.close()
    })
})
