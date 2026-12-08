// Inertia pages: the page object for a first visit (in the root view) and for an Inertia visit (JSON), shared props,
// the asset version, and the checks inertia.render() makes.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { defineProvider, type MimarError } from 'mimarjs'
import { json } from 'mimarjs/http'
import { inertia } from 'mimarjs/inertia'
import { Paginator } from 'mimarjs/model'
import { type Html, html } from 'mimarjs/view'
import { Vite } from 'mimarjs/vite'
import { inertiaApp, partial, visit } from './app.ts'

const ada = { id: 1, name: 'Ada' }

/** A built application's Vite: a manifest hash, and tags that name the entries. */
class BuiltVite extends Vite {
    constructor() {
        super({ publicPath: '', hotFile: '', buildDirectory: 'build', assetUrl: null, watch: false })
    }

    override hotUrl(): string | null {
        return null
    }

    override tags(entries: readonly string[]): Html {
        return html`<script type="module" src="${`/build/${entries.join(',')}`}"></script>`
    }

    override reactRefresh(): Html {
        return html``
    }

    override manifestHash(): string | null {
        return 'f00dfeed'
    }
}

/** Runs `work` in a handler and answers the error it throws as JSON. */
function caught(work: () => unknown) {
    return () => {
        try {
            work()
            return json({ thrown: false })
        } catch (error) {
            return json({ code: (error as MimarError).code, message: (error as Error).message })
        }
    }
}

describe('the page object', () => {
    test('a first visit gets the root view, with the page object in a script tag the client reads', async () => {
        const app = await inertiaApp((route) => {
            route.get('/users/{id}', () => inertia.render('Users/Show', { user: ada }))
        })
        const response = await app.get('/users/1')
        response.assertOk().assertHeader('vary', 'X-Inertia').assertHeaderMissing('x-inertia')
        assert.match(response.header('content-type') ?? '', /^text\/html/)
        assert.ok(response.text.startsWith('<!doctype html>'))
        response.assertSee(
            '<script data-page="app" type="application/json">{"component":"Users\\/Show","props":{"errors":{},"user":{"id":1,"name":"Ada"}},"url":"\\/users\\/1","version":"","sharedProps":["errors"]}</script><div id="app"></div>',
        )
        // the client parses it back as it was
        const embedded = /<script data-page="app" type="application\/json">(.*?)<\/script>/.exec(response.text)![1]!
        assert.deepEqual(JSON.parse(embedded), {
            component: 'Users/Show',
            props: { errors: {}, user: ada },
            url: '/users/1',
            version: '',
            sharedProps: ['errors'],
        })
    })

    test('an Inertia visit gets the page object as JSON, marked with X-Inertia', async () => {
        const app = await inertiaApp((route) => {
            route.get('/users/{id}', () => inertia.render('Users/Show', { user: ada }))
        })
        const response = await app.get('/users/1', { headers: visit() })
        response.assertOk().assertHeader('x-inertia', 'true').assertHeader('vary', 'X-Inertia')
        assert.match(response.header('content-type') ?? '', /^application\/json/)
        assert.deepStrictEqual(response.json(), {
            component: 'Users/Show',
            props: { errors: {}, user: ada },
            url: '/users/1',
            version: '',
            sharedProps: ['errors'],
        })
    })

    test('the page keys come in the order the client adapter writes them, and a flag is sent only when set', async () => {
        const app = await inertiaApp((route) => {
            route.get('/everything', () => {
                inertia.flash({ toast: 'Hello' })
                inertia.encryptHistory()
                inertia.clearHistory()
                inertia.preserveFragment()
                return inertia.render('Home', {
                    posts: inertia.merge([1]),
                    notices: inertia.prepend([1]),
                    thread: inertia.deepMerge({ messages: [] }, { matchOn: 'messages.id' }),
                    stats: inertia.defer(() => 1),
                    people: inertia.scroll([], {
                        metadata: () => ({ pageName: 'page', previousPage: null, nextPage: null, currentPage: 1 }),
                    }),
                    settings: inertia.once(() => 1),
                })
            })
            route.get('/plain', () => inertia.render('Home'))
        })
        const page = (await app.get('/everything', { headers: visit() })).json<Record<string, unknown>>()
        assert.deepStrictEqual(Object.keys(page), [
            'component',
            'props',
            'url',
            'version',
            'sharedProps',
            'mergeProps',
            'prependProps',
            'deepMergeProps',
            'matchPropsOn',
            'deferredProps',
            'scrollProps',
            'onceProps',
            'clearHistory',
            'encryptHistory',
            'flash',
            'preserveFragment',
        ])
        assert.deepStrictEqual(Object.keys((await app.get('/plain', { headers: visit() })).json<object>()), [
            'component',
            'props',
            'url',
            'version',
            'sharedProps',
        ])
    })

    test('the URL is the path and the query string as the request had them', async () => {
        const app = await inertiaApp((route) => {
            route.get('/users', () => inertia.render('Users/Index', { users: [] }))
        })
        const response = await app.get('/users?sort=name&page=2', { headers: visit() })
        response.assertInertia('Users/Index', (page) => page.url('/users?sort=name&page=2'))
    })

    test('functions and promises are resolved at any depth; other objects go to the wire as they serialize', async () => {
        const app = await inertiaApp((route) => {
            route.get('/', () =>
                inertia.render('Home', {
                    count: () => 3,
                    later: async () => 'done',
                    promised: Promise.resolve('kept'),
                    nested: { list: [() => 'a', { deeper: () => ({ inner: async () => 'b' }) }] },
                    people: new Paginator({ data: [ada], total: 1, perPage: 10, currentPage: 1, path: '/' }),
                    when: Temporal.Instant.from('2026-12-05T10:00:00Z'),
                }),
            )
        })
        const response = await app.get('/', { headers: visit() })
        response.assertInertia('Home', (page) =>
            page
                .where('count', 3)
                .where('later', 'done')
                .where('promised', 'kept')
                .where('nested', { list: ['a', { deeper: { inner: 'b' } }] })
                .where('people.data', [ada])
                .where('people.currentPage', 1)
                .where('when', '2026-12-05T10:00:00Z'),
        )
    })

    test('a prop cannot end the script tag it is embedded in', async () => {
        const bio = '</script><script>alert(1)</script> & <!--'
        const app = await inertiaApp((route) => {
            route.get('/users/{id}', () => inertia.render('Users/Show', { user: { ...ada, bio } }))
        })
        const response = await app.get('/users/1')
        response.assertDontSee('</script><script>alert(1)').assertDontSee('<!--')
        response.assertInertia('Users/Show', (page) => page.where('user.bio', bio))
    })

    test('a page response keeps the status, headers and cookies set on the result of render()', async () => {
        const app = await inertiaApp((route) => {
            route.post('/users', () =>
                inertia.render('Users/Show', { user: ada }).status(201).header('x-request-id', 'abc').cookie('seen', 'yes'),
            )
        })
        for (const headers of [visit(), {}]) {
            const response = await app.post('/users', { headers })
            response.assertCreated().assertHeader('x-request-id', 'abc').assertCookie('seen', 'yes')
            response.assertInertia('Users/Show', (page) => page.where('user', ada))
        }
    })
})

describe('shared props', () => {
    test('the middleware shares props with every page; a page prop of the same name wins; sharedProps lists the shared keys', async () => {
        const app = await inertiaApp(
            (route) => {
                route.get('/', () => inertia.render('Home', { greeting: 'Hi', appName: 'From the page' }))
            },
            { inertia: { share: () => ({ appName: 'Mimar', auth: { user: null } }) } },
        )
        const page = (await app.get('/', { headers: visit() })).inertiaPage()
        assert.deepStrictEqual(page.props, { errors: {}, appName: 'From the page', auth: { user: null }, greeting: 'Hi' })
        assert.deepStrictEqual(page.sharedProps, ['errors', 'appName', 'auth'])
    })

    test('share() gets the request and may be async', async () => {
        const app = await inertiaApp(
            (route) => {
                route.get('/users', () => inertia.render('Users/Index', { users: [] }))
            },
            { inertia: { share: async (request) => ({ path: request.url.pathname }) } },
        )
        ;(await app.get('/users', { headers: visit() })).assertInertia('Users/Index', (page) => page.where('path', '/users'))
    })

    test('a package shares props with inertia.share() in its provider’s boot, under the middleware’s own', async () => {
        const app = await inertiaApp(
            (route) => {
                route.get('/', () => inertia.render('Home'))
            },
            {
                inertia: { share: () => ({ appName: 'The application' }) },
                configure: (builder) =>
                    builder.withProviders([
                        defineProvider({
                            name: 'package',
                            boot() {
                                inertia.share(() => ({ locale: 'en', appName: 'The package' }))
                            },
                        }),
                    ]),
            },
        )
        const page = (await app.get('/', { headers: visit() })).inertiaPage()
        assert.deepStrictEqual(page.props, { errors: {}, locale: 'en', appName: 'The application' })
        assert.deepStrictEqual(page.sharedProps, ['errors', 'locale', 'appName'])
    })

    test('a shared function is a prop like a page’s: a partial reload that leaves it out does not call it', async () => {
        let calls = 0
        const app = await inertiaApp(
            (route) => {
                route.get('/', () => inertia.render('Home', { greeting: 'Hi' }))
            },
            {
                inertia: {
                    share: () => ({
                        auth: () => {
                            calls++
                            return { user: ada }
                        },
                    }),
                },
            },
        )
        ;(await app.get('/', { headers: partial('Home', { only: ['greeting'] }) })).assertInertia('Home', (page) =>
            page.where('greeting', 'Hi').missing('auth').has('errors'),
        )
        assert.equal(calls, 0)
        ;(await app.get('/', { headers: visit() })).assertInertia('Home', (page) => page.where('auth.user', ada))
        assert.equal(calls, 1)
    })

    test('a top-level dotted key is unpacked into the nested props; a nested dotted key stays as it is', async () => {
        const app = await inertiaApp(
            (route) => {
                route.get('/', () => inertia.render('Home', { 'auth.user.can': { edit: true }, meta: { 'og.title': 'Mimar' } }))
            },
            { inertia: { share: () => ({ auth: { user: { name: 'Ada' } } }) } },
        )
        const page = (await app.get('/', { headers: visit() })).inertiaPage()
        assert.deepStrictEqual(page.props, {
            errors: {},
            auth: { user: { name: 'Ada', can: { edit: true } } },
            meta: { 'og.title': 'Mimar' },
        })
        assert.deepStrictEqual(page.sharedProps, ['errors', 'auth'])
    })

    test('a dotted key reaches into a shared function, which is called', async () => {
        const app = await inertiaApp(
            (route) => {
                route.get('/', () => inertia.render('Home', { 'auth.user.admin': true }))
            },
            { inertia: { share: () => ({ auth: () => ({ user: { name: 'Ada' } }) }) } },
        )
        ;(await app.get('/', { headers: visit() })).assertInertia('Home', (page) =>
            page.where('auth', { user: { name: 'Ada', admin: true } }),
        )
    })
})

describe('the asset version', () => {
    test('is the build manifest’s hash by default, and the root view loads the entry with vite()', async () => {
        const app = await inertiaApp((route) => {
            route.get('/', () => inertia.render('Home', { greeting: 'Hi' }))
        })
        app.swap(Vite, new BuiltVite())
        const response = await app.get('/')
        response.assertSee('<script type="module" src="/build/resources/js/app.tsx"></script>')
        response.assertInertia('Home', (page) => page.version('f00dfeed'))
        ;(await app.get('/', { headers: visit('f00dfeed') })).assertOk().assertInertia('Home')
    })

    test('may be a string, a number or a function, and is sent as a string', async () => {
        for (const [version, sent] of [
            ['v2', 'v2'],
            [7, '7'],
            [async () => 'from a function', 'from a function'],
            [null, ''],
        ] as const) {
            const app = await inertiaApp(
                (route) => {
                    route.get('/', () => inertia.render('Home'))
                },
                { inertia: { version } },
            )
            ;(await app.get('/')).assertInertia('Home', (page) => page.version(sent))
            ;(await app.get('/', { headers: visit(sent) })).assertOk().assertHeader('x-inertia', 'true')
        }
    })
})

describe('inertia.render()', () => {
    test('in the testing environment, a component without a page file is an error that suggests the closest names', async () => {
        const app = await inertiaApp((route) => {
            route.get(
                '/typo',
                caught(() => inertia.render('Users/Shwo')),
            )
            route.get(
                '/unknown',
                caught(() => inertia.render('Billing/Invoices')),
            )
        })
        const typo = (await app.get('/typo')).json<{ code: string; message: string }>()
        assert.equal(typo.code, 'E_INERTIA_PAGE_NOT_FOUND')
        assert.match(typo.message, /there is no resources\/js\/pages\/Users\/Shwo\.tsx/)
        assert.match(typo.message, /Did you mean Users\/Show\?/)
        assert.doesNotMatch((await app.get('/unknown')).json<{ message: string }>().message, /Did you mean/)
    })

    test('pages: false, or the production environment, does not check', async () => {
        const unchecked = await inertiaApp(
            (route) => {
                route.get('/', () => inertia.render('Not/APage'))
            },
            { inertia: { pages: false } },
        )
        ;(await unchecked.get('/', { headers: visit() })).assertOk().assertInertia('Not/APage')
        const production = await inertiaApp(
            (route) => {
                route.get('/', () => inertia.render('Not/APage'))
            },
            { env: { APP_ENV: 'production' } },
        )
        ;(await production.get('/', { headers: visit() })).assertOk().assertInertia('Not/APage')
    })

    test('needs the Inertia middleware, and says where to add it', async () => {
        const app = await inertiaApp(() => {}, {
            configure: (builder) =>
                builder.withRouting((routing) => {
                    routing.api((route) => {
                        route.get(
                            '/page',
                            caught(() => inertia.render('Home')),
                        )
                    })
                }),
        })
        const error = (await app.get('/api/page')).json<{ code: string; message: string }>()
        assert.equal(error.code, 'E_INERTIA_NO_MIDDLEWARE')
        assert.match(error.message, /middleware\.web\.append\(HandleInertiaRequests\)/)
    })

    test('the root view can be replaced', async () => {
        const app = await inertiaApp(
            (route) => {
                route.get('/', () => inertia.render('Home', { greeting: 'Hi' }))
            },
            {
                inertia: {
                    rootView: ({ page, body }) =>
                        html`<!doctype html><html><head><title>${page.component}</title></head><body>${body}</body></html>`,
                },
            },
        )
        const response = await app.get('/')
        response.assertSee('<title>Home</title>').assertSee('<div id="app"></div></body>')
        response.assertInertia('Home', (page) => page.where('greeting', 'Hi'))
    })
})
