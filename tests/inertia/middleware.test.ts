// The Inertia middleware's protocol around the handler: the version check, redirects, flash data, validation errors,
// the history flags, error pages and the Vary header.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { abort, HttpError } from 'mimarjs'
import { back, type HttpRequest, json, redirect, text, TokenMismatchError } from 'mimarjs/http'
import { inertia } from 'mimarjs/inertia'
import { LogManager } from 'mimarjs/log'
import { anyone, input, v } from 'mimarjs/validation'
import { inertiaApp, partial, visit } from './app.ts'

const users = [{ id: 1, name: 'Ada' }]

class CardDeclined extends Error {
    status = 402
}
const UserForm = input({ name: v.string().required(), email: v.string().required().email() }).authorize(anyone)

describe('the asset version check', () => {
    test('a GET visit with another version gets a 409 with X-Inertia-Location, and the handler does not run', async () => {
        let calls = 0
        const app = await inertiaApp(
            (route) => {
                route.get('/users', () => {
                    calls++
                    return inertia.render('Users/Index', { users })
                })
            },
            { inertia: { version: 'v2' } },
        )
        const response = await app.get('/users?page=2', { headers: visit('v1') })
        response.assertStatus(409).assertHeader('x-inertia-location', 'http://localhost/users?page=2')
        response.assertHeader('x-inertia-version', 'v2').assertHeader('vary', 'X-Inertia').assertHeaderMissing('x-inertia')
        assert.equal(response.text, '')
        assert.equal(calls, 0)
    })

    test('a visit without a version header has none, which differs from the page’s', async () => {
        const app = await inertiaApp(
            (route) => {
                route.get('/', () => inertia.render('Home'))
            },
            { inertia: { version: 'v2' } },
        )
        ;(await app.get('/', { headers: visit() })).assertStatus(409)
    })

    test('the current version, a first visit and a visit that is not a GET pass', async () => {
        const app = await inertiaApp(
            (route) => {
                route.get('/users', () => inertia.render('Users/Index', { users }))
                route.post('/users', () => redirect('/users'))
            },
            { inertia: { version: 'v2' } },
        )
        ;(await app.get('/users', { headers: visit('v2') })).assertOk().assertInertia('Users/Index')
        ;(await app.get('/users')).assertOk().assertInertia('Users/Index')
        ;(await app.post('/users', { headers: visit('v1') })).assertRedirect('/users')
    })

    test('flash data is kept for the reload after a version change', async () => {
        const app = await inertiaApp(
            (route) => {
                route.post('/users', () => {
                    inertia.flash({ toast: 'Saved.' })
                    return redirect('/users')
                })
                route.get('/users', () => inertia.render('Users/Index', { users }))
            },
            { inertia: { version: 'v2' } },
        )
        ;(await app.post('/users', { headers: visit('v2') })).assertRedirect('/users')
        ;(await app.get('/users', { headers: visit('v1') })).assertStatus(409)
        ;(await app.get('/users', { headers: visit('v2') })).assertInertia('Users/Index', (page) => page.hasFlash('toast', 'Saved.'))
    })
})

describe('redirects', () => {
    test('an empty response to an Inertia visit goes back, with a 303 after PUT', async () => {
        const app = await inertiaApp((route) => {
            route.put('/users/{id}', () => text(''))
            route.post('/users', () => text(''))
        })
        ;(await app.from('/users/1/edit').put('/users/1', { headers: visit() })).assertStatus(303).assertRedirect('/users/1/edit')
        ;(await app.from('/users/create').post('/users', { headers: visit() })).assertStatus(303).assertRedirect('/users/create')
    })

    test('an empty response to a request that is not an Inertia visit is left alone', async () => {
        const app = await inertiaApp((route) => {
            route.put('/users/{id}', () => text(''))
        })
        const response = await app.from('/users/1/edit').put('/users/1')
        response.assertOk()
        assert.equal(response.text, '')
    })

    test('a 302 after PUT, PATCH or DELETE becomes a 303, so the client follows it with a GET; after POST it stays', async () => {
        // Mimar's own redirects after a non-GET request are 303 already; this is for one given 302 explicitly.
        const app = await inertiaApp((route) => {
            route.put('/users/{id}', () => redirect('/users', 302))
            route.patch('/users/{id}', () => redirect('/users', 302))
            route.delete('/users/{id}', () => redirect('/users', 302))
            route.post('/users', () => redirect('/users', 302))
        })
        for (const method of ['PUT', 'PATCH', 'DELETE']) {
            ;(await app.request(method, '/users/1', { headers: visit() })).assertStatus(303).assertRedirect('/users')
            ;(await app.request(method, '/users/1')).assertStatus(302)
        }
        ;(await app.post('/users', { headers: visit() })).assertStatus(302)
    })

    test('a redirect to a URL with a fragment becomes a 409 with X-Inertia-Redirect, which the client visits', async () => {
        const app = await inertiaApp((route) => {
            route.get('/latest', () => redirect('/users#ada'))
            route.post('/comments', () => redirect('/posts/1#comment-5'))
        })
        for (const [method, path, target] of [
            ['GET', '/latest', 'http://localhost/users#ada'],
            ['POST', '/comments', 'http://localhost/posts/1#comment-5'],
        ] as const) {
            const response = await app.request(method, path, { headers: visit() })
            response.assertStatus(409).assertHeader('x-inertia-redirect', target).assertHeaderMissing('location')
            assert.equal(response.text, '')
        }
    })

    test('a redirect with a fragment is left alone for other requests and for prefetches', async () => {
        const app = await inertiaApp((route) => {
            route.get('/latest', () => redirect('/users#ada'))
            route.get('/elsewhere', () => redirect('/users'))
        })
        ;(await app.get('/latest')).assertStatus(302).assertRedirect('/users#ada')
        ;(await app.get('/latest', { headers: { ...visit(), purpose: 'prefetch' } })).assertStatus(302).assertRedirect('/users#ada')
        ;(await app.get('/elsewhere', { headers: visit() })).assertStatus(302).assertRedirect('/users')
    })

    test('inertia.location() sends an Inertia visit elsewhere with a 409, and other requests with a redirect', async () => {
        const app = await inertiaApp((route) => {
            route.get('/docs', () => inertia.location('https://example.com/docs'))
            route.get('/old', () => inertia.location('/foo'))
        })
        const visited = await app.get('/docs', { headers: visit() })
        visited.assertStatus(409).assertHeader('x-inertia-location', 'https://example.com/docs').assertHeaderMissing('location')
        ;(await app.get('/docs')).assertStatus(302).assertHeader('location', 'https://example.com/docs')
        ;(await app.get('/old', { headers: visit() })).assertHeader('x-inertia-location', '/foo')
    })
})

describe('flash data', () => {
    test('inertia.flash() data reaches the page after a redirect, as page.flash, and only that page', async () => {
        const app = await inertiaApp((route) => {
            route.post('/users', () => {
                inertia.flash('toast', 'Saved.')
                inertia.flash({ user: { id: 2 } })
                return redirect('/users')
            })
            route.get('/users', () => inertia.render('Users/Index', { users }))
        })
        ;(await app.post('/users', { headers: visit() })).assertRedirect('/users')
        const page = (await app.get('/users', { headers: visit() })).inertiaPage()
        assert.deepStrictEqual(page.flash, { toast: 'Saved.', user: { id: 2 } })
        assert.equal((await app.get('/users', { headers: visit() })).inertiaPage().flash, undefined)
    })

    test('flash data from before and after render() is on the page that render() returns', async () => {
        const app = await inertiaApp((route) => {
            route.get('/users', () => {
                inertia.flash('before', 1)
                const page = inertia.render('Users/Index', { users })
                inertia.flash('after', 2)
                return page
            })
        })
        ;(await app.get('/users', { headers: visit() })).assertInertia('Users/Index', (page) =>
            page.hasFlash('before', 1).hasFlash('after', 2),
        )
        ;(await app.get('/users', { headers: visit() })).assertInertia('Users/Index', (page) =>
            page.hasFlash('before').missingFlash('nope'),
        )
    })

    test('flash data survives the redirects between the request that set it and the page', async () => {
        const app = await inertiaApp((route) => {
            route.post('/users', () => {
                inertia.flash({ toast: 'Saved.' })
                return redirect('/users/latest')
            })
            route.get('/users/latest', () => redirect('/users/1'))
            route.get('/users/{id}', () => inertia.render('Users/Show', { user: users[0] }))
        })
        ;(await app.followingRedirects().post('/users', { headers: visit() })).assertInertia('Users/Show', (page) =>
            page.hasFlash('toast', 'Saved.'),
        )
    })

    test('flash data survives a location response and the redirect back from an empty response', async () => {
        const app = await inertiaApp((route) => {
            route.post('/export', () => {
                inertia.flash({ toast: 'Exported.' })
                return inertia.location('/users')
            })
            route.put('/users/{id}', () => {
                inertia.flash({ toast: 'Updated.' })
                return text('')
            })
            route.get('/redirector', () => inertia.location('/users'))
            route.get('/users', () => inertia.render('Users/Index', { users }))
        })
        ;(await app.post('/export', { headers: visit() })).assertStatus(409)
        ;(await app.get('/redirector', { headers: visit() })).assertStatus(409)
        ;(await app.get('/users', { headers: visit() })).assertInertia('Users/Index', (page) => page.hasFlash('toast', 'Exported.'))
        ;(await app.from('/users').put('/users/1', { headers: visit() })).assertStatus(303)
        ;(await app.get('/users', { headers: visit() })).assertInertia('Users/Index', (page) => page.hasFlash('toast', 'Updated.'))
    })
})

describe('validation errors', () => {
    test('errors is always sent, an empty object without errors, even on a partial reload that leaves it out', async () => {
        const app = await inertiaApp((route) => {
            route.get('/users', () => inertia.render('Users/Index', { users, roles: () => ['admin'] }))
        })
        ;(await app.get('/users', { headers: visit() })).assertInertia('Users/Index', (page) => page.where('errors', {}))
        ;(await app.get('/users', { headers: partial('Users/Index', { only: ['roles'] }) })).assertInertia('Users/Index', (page) =>
            page.where('errors', {}).where('roles', ['admin']).missing('users'),
        )
    })

    test('a failed validation redirects back, and the page gets the first message of each field', async () => {
        const app = await inertiaApp((route) => {
            route.get('/users', () => inertia.render('Users/Index', { users }))
            route.post('/users', async (request: HttpRequest) => {
                await request.validate(UserForm)
                return redirect('/users')
            })
        })
        const response = await app.from('/users').post('/users', { headers: visit(), json: { name: '', email: 'not an email' } })
        response.assertRedirect('/users').assertInvalid(['name', 'email'])
        const page = (await app.get('/users', { headers: visit() })).inertiaPage()
        const errors = page.props.errors as Record<string, unknown>
        assert.deepStrictEqual(Object.keys(errors), ['name', 'email'])
        assert.equal(typeof errors.name, 'string')
        assert.match(String(errors.email), /email/)
    })

    test('withAllErrors sends every message of a field', async () => {
        for (const [withAllErrors, expected] of [
            [false, 'Too short.'],
            [true, ['Too short.', 'Taken.']],
        ] as const) {
            const app = await inertiaApp(
                (route) => {
                    route.post('/users', () => back().withErrors({ name: ['Too short.', 'Taken.'] }))
                    route.get('/users', () => inertia.render('Users/Index', { users }))
                },
                { inertia: { withAllErrors } },
            )
            await app.from('/users').post('/users', { headers: visit() })
            ;(await app.get('/users', { headers: visit() })).assertInertia('Users/Index', (page) => page.where('errors.name', expected))
        }
    })

    test('X-Inertia-Error-Bag puts the errors under the name the form asked for', async () => {
        const app = await inertiaApp((route) => {
            route.post('/users', () => back().withErrors({ name: 'Required.' }))
            route.get('/users', () => inertia.render('Users/Index', { users }))
        })
        const bag = { ...visit(), 'x-inertia-error-bag': 'createUser' }
        await app.from('/users').post('/users', { headers: bag })
        ;(await app.get('/users', { headers: bag })).assertInertia('Users/Index', (page) =>
            page.where('errors', { createUser: { name: 'Required.' } }),
        )
    })

    test('errors in named bags are sent by bag', async () => {
        const app = await inertiaApp((route) => {
            route.post('/login', () => back().withErrors({ email: 'Wrong.' }, 'login').withErrors({ name: 'Taken.' }, 'register'))
            route.get('/', () => inertia.render('Home'))
        })
        await app.from('/').post('/login', { headers: visit() })
        ;(await app.get('/', { headers: visit() })).assertInertia('Home', (page) =>
            page.where('errors', { login: { email: 'Wrong.' }, register: { name: 'Taken.' } }),
        )
    })

    test('a shared errors prop replaces the validation errors', async () => {
        const app = await inertiaApp(
            (route) => {
                route.get('/', () => inertia.render('Home'))
            },
            { inertia: { share: () => ({ errors: 'replaced' }) } },
        )
        ;(await app.get('/', { headers: visit() })).assertInertia('Home', (page) => page.where('errors', 'replaced'))
    })
})

describe('history', () => {
    test('a page is neither encrypted nor clears the history by default', async () => {
        const app = await inertiaApp((route) => {
            route.get('/', () => inertia.render('Home'))
        })
        const page = (await app.get('/', { headers: visit() })).inertiaPage()
        assert.equal(page.encryptHistory, undefined)
        assert.equal(page.clearHistory, undefined)
    })

    test('inertia.encryptHistory() encrypts the page’s history entry', async () => {
        const app = await inertiaApp((route) => {
            route.get('/', () => {
                inertia.encryptHistory()
                return inertia.render('Home')
            })
        })
        assert.equal((await app.get('/', { headers: visit() })).inertiaPage().encryptHistory, true)
    })

    test('INERTIA_ENCRYPT_HISTORY encrypts every page, and encryptHistory(false) opts one out', async () => {
        const app = await inertiaApp(
            (route) => {
                route.get('/', () => inertia.render('Home'))
                route.get('/public', () => {
                    inertia.encryptHistory(false)
                    return inertia.render('Home')
                })
            },
            { env: { INERTIA_ENCRYPT_HISTORY: 'true' } },
        )
        assert.equal((await app.get('/', { headers: visit() })).inertiaPage().encryptHistory, true)
        assert.equal((await app.get('/public', { headers: visit() })).inertiaPage().encryptHistory, undefined)
    })

    test('inertia.clearHistory() clears the history on the page, or on the page after a redirect', async () => {
        const app = await inertiaApp((route) => {
            route.get('/', () => {
                inertia.clearHistory()
                return inertia.render('Home')
            })
            route.post('/logout', () => {
                inertia.clearHistory()
                return redirect('/users')
            })
            route.get('/users', () => inertia.render('Users/Index', { users: [] }))
        })
        assert.equal((await app.get('/', { headers: visit() })).inertiaPage().clearHistory, true)
        await app.post('/logout', { headers: visit() })
        ;(await app.get('/users')).assertSee(
            '{"component":"Users\\/Index","props":{"errors":{},"users":[]},"url":"\\/users","version":"","sharedProps":["errors"],"clearHistory":true}',
        )
        assert.equal((await app.get('/users', { headers: visit() })).inertiaPage().clearHistory, undefined)
    })

    test('the URL fragment is dropped on a redirect by default; inertia.preserveFragment() keeps it on the next page', async () => {
        const app = await inertiaApp((route) => {
            route.post('/users', () => redirect('/users'))
            route.post('/users/keep', () => {
                inertia.preserveFragment()
                return redirect('/users')
            })
            route.get('/users', () => inertia.render('Users/Index', { users }))
        })
        await app.post('/users', { headers: visit() })
        assert.equal((await app.get('/users', { headers: visit() })).inertiaPage().preserveFragment, undefined)
        await app.post('/users/keep', { headers: visit() })
        assert.equal((await app.get('/users', { headers: visit() })).inertiaPage().preserveFragment, true)
    })
})

describe('error pages', () => {
    const routes = (route: Parameters<Parameters<typeof inertiaApp>[0]>[0]) => {
        route.get('/crash', () => {
            throw new Error('a secret detail')
        })
        route.get('/forbidden', () => abort(403, 'Only the author can do that.'))
        route.get('/busy', () => {
            throw new HttpError(503, 'Back soon.', { 'retry-after': '60' })
        })
        route.post('/expired', () => {
            throw new TokenMismatchError()
        })
        route.get('/upstream', () => {
            throw Object.assign(new Error('the upstream failed'), { status: 502, headers: { 'x-upstream': 'leaked' } })
        })
        route.get('/users', () => inertia.render('Users/Index', { users }))
    }
    const options = { inertia: { errorPage: 'Error', share: () => ({ appName: 'Mimar' }) }, env: { APP_DEBUG: 'false' } }

    test('without an errorPage, errors render as they would without Inertia', async () => {
        const app = await inertiaApp(routes, { env: { APP_DEBUG: 'false' } })
        const response = await app.get('/crash', { headers: visit() })
        response.assertStatus(500).assertHeaderMissing('x-inertia').assertDontSee('a secret detail')
    })

    test('with an errorPage, an error renders that page with the status, and a server error hides its message', async () => {
        const app = await inertiaApp(routes, options)
        const response = await app.get('/crash', { headers: visit() })
        response.assertStatus(500).assertHeader('x-inertia', 'true').assertHeader('vary', 'X-Inertia').assertDontSee('a secret detail')
        assert.deepStrictEqual(response.json(), {
            component: 'Error',
            props: { errors: {}, appName: 'Mimar', status: 500, message: 'Server Error' },
            url: '/crash',
            version: '',
            sharedProps: ['errors', 'appName'],
        })
    })

    test('an HTTP error keeps its message and headers', async () => {
        const app = await inertiaApp(routes, options)
        ;(await app.get('/forbidden', { headers: visit() }))
            .assertForbidden()
            .assertInertia('Error', (page) => page.where('status', 403).where('message', 'Only the author can do that.'))
        ;(await app.get('/busy', { headers: visit() })).assertStatus(503).assertHeader('retry-after', '60')
        // Only an HttpError's status and headers are its own; another error's may be anything, such as an upstream reply's.
        ;(await app.get('/upstream', { headers: visit() }))
            .assertStatus(500)
            .assertHeaderMissing('x-upstream')
            .assertInertia('Error', (page) => page.where('message', 'Server Error'))
    })

    test('a first visit gets the error page in the root view', async () => {
        const app = await inertiaApp(routes, options)
        const response = await app.get('/forbidden', { headers: { accept: 'text/html' } })
        response.assertForbidden().assertSee('<div id="app"></div>')
        response.assertInertia('Error', (page) => page.where('status', 403))
    })

    test('an unknown URL renders the error page with the web stack’s middleware options, without its shared props', async () => {
        const app = await inertiaApp(routes, options)
        const response = await app.get('/nowhere', { headers: visit() })
        response.assertNotFound()
        assert.deepStrictEqual(response.json(), {
            component: 'Error',
            props: { errors: {}, status: 404, message: 'Not Found' },
            url: '/nowhere',
            version: '',
            sharedProps: ['errors'],
        })
    })

    test('debug mode, JSON requests, API routes and the application’s own renderers keep their responses', async () => {
        const debug = await inertiaApp(routes, { ...options, env: { APP_DEBUG: 'true' } })
        ;(await debug.get('/crash', { headers: visit() })).assertStatus(500).assertHeaderMissing('x-inertia')
        const app = await inertiaApp(routes, {
            ...options,
            configure: (builder) =>
                builder
                    .withRouting((routing) => {
                        routing.api((route) => {
                            route.get('/crash', () => {
                                throw new Error('api')
                            })
                        })
                    })
                    .withRouting((routing) => {
                        routing.web((route) => {
                            route.get('/declined', () => {
                                throw new CardDeclined('The card was declined.')
                            })
                        })
                    })
                    .withExceptions((exceptions) => {
                        exceptions.render(CardDeclined, (error) => json({ declined: error.message }, 402))
                    }),
        })
        ;(await app.get('/forbidden', { headers: { accept: 'application/json' } })).assertForbidden().assertHeaderMissing('x-inertia')
        ;(await app.get('/api/crash', { headers: visit() })).assertStatus(500).assertHeaderMissing('x-inertia')
        ;(await app.get('/declined', { headers: visit() })).assertStatus(402).assertJson({ declined: 'The card was declined.' })
    })

    test('an expired page (419) on an Inertia visit goes back, with a message for the page', async () => {
        const app = await inertiaApp(routes, options)
        ;(await app.from('/users').post('/expired', { headers: visit() })).assertRedirect('/users')
        ;(await app.get('/users', { headers: visit() })).assertInertia('Users/Index', (page) =>
            page.hasFlash('message', 'The page expired. Please try again.'),
        )
    })

    test('an error thrown while resolving a prop is reported, with the page and the prop', async () => {
        const app = await inertiaApp((route) => {
            route.get('/users', () =>
                inertia.render('Users/Index', {
                    users,
                    stats: inertia.defer(
                        () => {
                            throw new Error('the stats service is down')
                        },
                        { rescue: true },
                    ),
                }),
            )
        })
        const logs = app.resolve(LogManager).fake()
        ;(await app.get('/users', { headers: partial('Users/Index', { only: ['stats'] }) }))
            .assertOk()
            .assertInertia('Users/Index', (page) => page.missing('stats'))
        logs.assertLogged('error', /the stats service is down/)
    })
})

describe('the Vary header', () => {
    test('every response through the middleware varies on X-Inertia', async () => {
        const app = await inertiaApp((route) => {
            route.get('/', () => inertia.render('Home'))
            route.get('/data', () => json({ ok: true }))
            route.post('/users', () => redirect('/'))
        })
        ;(await app.get('/')).assertHeader('vary', 'X-Inertia')
        ;(await app.get('/data')).assertHeader('vary', 'X-Inertia')
        ;(await app.post('/users', { headers: visit() })).assertHeader('vary', 'X-Inertia')
    })

    test('existing values are kept, empty ones dropped, and X-Inertia is not repeated', async () => {
        const app = await inertiaApp((route) => {
            route.get('/language', () => json({}).header('vary', 'Accept-Language'))
            route.get('/empty', () => json({}).header('vary', 'Accept-Language, , '))
            route.get('/twice', () => json({}).header('vary', 'Accept, x-inertia'))
        })
        ;(await app.get('/language')).assertHeader('vary', 'Accept-Language, X-Inertia')
        ;(await app.get('/empty')).assertHeader('vary', 'Accept-Language, X-Inertia')
        ;(await app.get('/twice')).assertHeader('vary', 'Accept, x-inertia')
    })
})
