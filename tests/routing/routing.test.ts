import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { describe, test } from 'node:test'
import { Container } from '../../src/container/index.ts'
import { Encrypter } from '../../src/crypt/index.ts'
import { type HttpRequest, json, type Middleware, requestSlot } from '../../src/http/index.ts'
import { openScope } from '../../src/scope/index.ts'
import { TestClock } from '../../src/time/index.ts'
import { parsePath } from '../../src/routing/paths.ts'
import { RouterRecorder, type Router, where } from '../../src/routing/router.ts'
import { Routing } from '../../src/routing/routing.ts'
import { RouteTable } from '../../src/routing/table.ts'
import { redirectRoute, route, signedRoute, temporarySignedRoute, url } from '../../src/routing/urls.ts'

const posts = {
    index: (_request: HttpRequest) => json([]),
    create: (_request: HttpRequest) => json({}),
    store: (_request: HttpRequest) => json({}),
    show: (_request: HttpRequest<{ post: string }>) => json({}),
    edit: (_request: HttpRequest<{ post: string }>) => json({}),
    update: (_request: HttpRequest<{ post: string }>) => json({}),
    destroy: (_request: HttpRequest<{ post: string }>) => json({}),
}
const comments = { show: (_request: HttpRequest<{ post: string; comment?: string }>) => json({}) }
const files = { show: (_request: HttpRequest<{ path: string }>) => json({}) }
const users = {
    byNumber: (_request: HttpRequest<{ user: string }>) => json({}),
    byName: (_request: HttpRequest<{ user: string }>) => json({}),
}

function compile(routes: (route: Router) => void, group: 'web' | 'api' | null = 'web', prefix = ''): RouteTable {
    const recorder = new RouterRecorder(group, prefix)
    routes(recorder)
    return new RouteTable(recorder.definitions, recorder.fallbackDefinition)
}

describe('paths', () => {
    test('parameters, optional last parameters and the rest of the path', () => {
        assert.deepEqual(parsePath('/posts/{post}/comments/{comment?}'), [
            { kind: 'static', value: 'posts' },
            { kind: 'param', name: 'post', optional: false },
            { kind: 'static', value: 'comments' },
            { kind: 'param', name: 'comment', optional: true },
        ])
        assert.deepEqual(parsePath('/files/{path...}').at(-1), { kind: 'rest', name: 'path' })
        assert.deepEqual(parsePath('/'), [])
    })

    test('malformed paths say what to write instead', () => {
        assert.throws(() => parsePath('/posts/post-{id}'), { message: /A parameter fills a whole segment/ })
        assert.throws(() => parsePath('/{page?}/posts'), {
            message:
                'In /{page?}/posts, {page?} must be the last segment: only the last parameter can be optional or take the rest of the path.',
        })
        assert.throws(() => parsePath('/{a}/{a}'), { message: 'The route path /{a}/{a} uses the parameter {a} twice.' })
    })
})

describe('matching', () => {
    test('static beats parameter beats rest, whatever the order', () => {
        const create = () => json('create')
        const table = compile((route) => {
            route.get('/files/{path...}', files.show)
            route.get('/posts/{post}', posts.show)
            route.get('/posts/create', create)
        })
        const created = table.match('GET', '/posts/create', 'x')
        assert.equal(created.kind === 'found' && created.route.handler, create)
        const shown = table.match('GET', '/posts/42', 'x')
        assert.ok(shown.kind === 'found')
        assert.deepEqual(shown.params, { post: '42' })
        const file = table.match('GET', '/files/a/b%20c.txt', 'x')
        assert.ok(file.kind === 'found')
        assert.deepEqual(file.params, { path: 'a/b c.txt' })
    })

    test('optional parameters match with and without the segment', () => {
        const table = compile((route) => route.get('/posts/{post}/comments/{comment?}', comments.show))
        const without = table.match('GET', '/posts/1/comments', 'x')
        const withIt = table.match('GET', '/posts/1/comments/9', 'x')
        assert.ok(without.kind === 'found' && withIt.kind === 'found')
        assert.deepEqual(without.params, { post: '1' })
        assert.deepEqual(withIt.params, { post: '1', comment: '9' })
    })

    test('constraints decide between routes; a failed constraint is no match', () => {
        const table = compile((route) => {
            route.get('/users/{user}', users.byName)
            route.get('/users/{user}', users.byNumber).where('user', where.number)
        })
        const byNumber = table.match('GET', '/users/42', 'x')
        const byName = table.match('GET', '/users/ada', 'x')
        assert.equal(byNumber.kind === 'found' && byNumber.route.handler, users.byNumber)
        assert.equal(byName.kind === 'found' && byName.route.handler, users.byName)
        assert.deepEqual(table.problems(), [])
        const only = compile((route) => route.get('/users/{user}', users.byNumber).where('user', where.in('1', '2')))
        assert.equal(only.match('GET', '/users/3', 'x').kind, 'not-found')
    })

    test('the path matches but the method does not: the allowed methods are listed', () => {
        const table = compile((route) => route.resource('/posts', posts))
        assert.deepEqual(table.match('DELETE', '/posts', 'x'), { kind: 'method-not-allowed', allowed: ['GET', 'POST'] })
        assert.deepEqual(table.match('GET', '/nothing', 'x'), { kind: 'not-found' })
    })

    test('resource registers the seven actions with the singular parameter', () => {
        const table = compile((route) => route.resource('/posts', posts))
        assert.deepEqual(
            table.list().map((row) => `${row.methods.join('|')} ${row.path}`),
            [
                'GET /posts',
                'POST /posts',
                'GET /posts/create',
                'DELETE /posts/{post}',
                'GET /posts/{post}',
                'PUT|PATCH /posts/{post}',
                'GET /posts/{post}/edit',
            ],
        )
        const words = compile((route) => route.resource('/blog-posts', { show: posts.show }, { parameter: 'post' }))
        assert.deepEqual(words.problems(), [])
        const snake = compile((route) => route.resource('/blog-posts', { destroy: () => json({}) }))
        assert.deepEqual(
            snake.list().map((row) => row.path),
            ['/blog-posts/{blog_post}'],
        )
    })

    test('groups add prefixes, middleware, constraints and limits', () => {
        const auth: Middleware = async (request, next) => next(request)
        const table = compile(
            (route) =>
                route.group({ prefix: '/admin', middleware: [auth], limits: { body: '10mb' }, timeout: '5s' }, (admin) => {
                    admin.get('/posts/{post}', posts.show).limits({ jsonDepth: 4 })
                }),
            'api',
            '/api',
        )
        const found = table.match('GET', '/api/admin/posts/1', 'x')
        assert.ok(found.kind === 'found')
        assert.deepEqual(found.route.middleware, [auth])
        assert.equal(found.route.group, 'api')
        assert.equal(found.route.limits.body, '10mb')
        assert.equal(found.route.limits.jsonDepth, 4)
        assert.equal(found.route.timeout, '5s')
    })

    test('two routes for the same request are a startup problem naming both', () => {
        const other = (_request: HttpRequest<{ id: string }>) => json({})
        const table = compile((route) => {
            route.get('/posts/{post}', posts.show)
            route.get('/posts/{id}', other)
        })
        const [problem] = table.problems()
        assert.equal(problem?.code, 'E_ROUTE_CONFLICT')
        assert.match(
            problem!.message,
            /^Two routes answer GET \/posts\/\{id\}:\n {2}.*routing\.test\.ts:\d+ show\n {2}.*routing\.test\.ts:\d+ other\nRemove one, or change one of the paths\.$/,
        )
    })

    test('a handler on two paths is a startup problem', () => {
        const table = compile((route) => {
            route.get('/', posts.index)
            route.get('/home', posts.index)
        })
        assert.equal(table.problems()[0]?.code, 'E_HANDLER_ON_TWO_ROUTES')
        assert.match(table.problems()[0]!.message, /^The handler index is registered on 2 routes/)
    })

    test('route files register through Routing, with groups and prefixes', () => {
        const routing = new Routing()
        routing
            .web((route) => route.get('/', posts.index))
            .api((route) => route.get('/posts/{post}', posts.show))
            .health('/up')
        const { definitions } = routing.collect()
        assert.deepEqual(
            definitions.map((definition) => [definition.group, definition.path]),
            [
                ['web', '/'],
                ['api', '/api/posts/{post}'],
            ],
        )
        assert.equal(routing.healthRoute?.path, '/up')
    })
})

describe('URL generation', () => {
    const key = randomBytes(32)

    function run<T>(table: RouteTable, work: () => T): T {
        const container = new Container()
        container.instance(RouteTable, table)
        container.instance(Encrypter, new Encrypter(key))
        const clock = new TestClock()
        clock.freeze(Temporal.Instant.from('2026-12-04T12:00:00Z'))
        return openScope(
            { environment: 'testing', clock, timeZone: 'UTC', resolve: container.resolve.bind(container), report: () => {} },
            'test',
        ).run(work)
    }

    const table = compile((route) => {
        route.resource('/posts', posts)
        route.get('/posts/{post}/comments/{comment?}', comments.show)
        route.get('/files/{path...}', files.show)
    })

    test('paths from handlers, with parameters, models and query', () => {
        run(table, () => {
            assert.equal(route(posts.index), '/posts')
            assert.equal(route(posts.index, {}, { page: 2, tags: ['a', 'b'], empty: null }), '/posts?page=2&tags=a&tags=b')
            assert.equal(route(posts.show, { post: 42 }), '/posts/42')
            assert.equal(route(posts.show, { post: { id: 7 } }), '/posts/7')
            class Article {
                static routeKey = 'slug'
                id = 1
                slug = 'hello world'
            }
            assert.equal(route(posts.show, { post: new Article() as never }), '/posts/hello%20world')
            // Without a route key, the model's primary key, which need not be `id`.
            class Badge {
                static primaryKey = 'uuid'
                static routeKey: string | undefined = undefined
                uuid = '0b1c'
            }
            assert.equal(route(posts.show, { post: new Badge() as never }), '/posts/0b1c')
            assert.equal(route(comments.show, { post: 1 }), '/posts/1/comments')
            assert.equal(route(comments.show, { post: 1, comment: 2 }), '/posts/1/comments/2')
            assert.equal(route(files.show, { path: 'a b/c.txt' }), '/files/a%20b/c.txt')
        })
    })

    test('mistakes are named', () => {
        run(table, () => {
            const orphan = (_request: HttpRequest) => json({})
            assert.throws(() => route(orphan), {
                code: 'E_HANDLER_NOT_ROUTED',
                message:
                    "route(): orphan is not registered on any route, so there is no URL for it. Register it in a route file: route.get('/path', orphan).",
            })
            assert.throws(() => route(posts.show, {} as never), { message: 'route(): the route /posts/{post} needs the parameter `post`.' })
            assert.throws(() => route(posts.show, { post: 1, page: 2 } as never), {
                message: 'route(): the route /posts/{post} has no parameter `page`. Pass query values in the third argument.',
            })
        })
    })

    test('a parameter cannot change the path: empty, "." and ".." are refused', () => {
        run(table, () => {
            // `/posts/..` is `/` to a browser and to the router, and a signature would be made for that path.
            for (const post of ['', '.', '..']) {
                assert.throws(() => route(posts.show, { post }), { code: 'E_INVALID_ROUTE_PARAMETER' }, JSON.stringify(post))
                assert.throws(() => signedRoute(posts.show, { post }), { code: 'E_INVALID_ROUTE_PARAMETER' })
            }
            for (const path of ['../../admin', 'a/../b', 'a//b', '/a', 'a/', 'a/.']) {
                assert.throws(() => route(files.show, { path }), { code: 'E_INVALID_ROUTE_PARAMETER' }, path)
            }
            assert.throws(() => route(files.show, { path: '..' }), {
                message:
                    'route(): the parameter `path` is "..", which would change the path. A parameter, or a segment of the rest of the path, cannot be empty, "." or "..".',
            })
            // Dots inside a segment are only characters.
            assert.equal(route(files.show, { path: '.well-known/a..b/c.' }), '/files/.well-known/a..b/c.')
            assert.equal(route(posts.show, { post: '...' }), '/posts/...')
            assert.equal(route(posts.show, { post: 'a/b' }), '/posts/a%2Fb')
        })
    })

    test('absolute URLs use the current request, or the application URL', () => {
        run(table, () => assert.equal(url.route(posts.show, { post: 1 }), 'http://localhost:8000/posts/1'))
        const request = {
            url: new URL('https://shop.test/posts?x=1'),
            method: 'POST',
            header: () => 'https://shop.test/cart',
        } as unknown as HttpRequest
        run(table, () =>
            requestSlot.with(request, () => {
                assert.equal(url.to('/pricing'), 'https://shop.test/pricing')
                assert.equal(url.current(), 'https://shop.test/posts?x=1')
                assert.equal(url.previous(), 'https://shop.test/cart')
                const response = redirectRoute(posts.show, { post: 3 })
                assert.equal(response.statusCode, 303)
                assert.equal(response.headers.location, '/posts/3')
            }),
        )
    })

    test('url.to() makes URLs on this site only', () => {
        const request = { url: new URL('https://shop.test/posts'), method: 'GET', header: () => null } as unknown as HttpRequest
        const to = (path: string) => run(table, () => requestSlot.with(request, () => url.to(path)))
        assert.equal(to('/pricing?plan=pro#faq'), 'https://shop.test/pricing?plan=pro#faq')
        assert.equal(to('pricing'), 'https://shop.test/pricing')
        assert.equal(to('https://shop.test/cart'), 'https://shop.test/cart')
        assert.equal(to('//shop.test/cart'), 'https://shop.test/cart')
        for (const path of [
            '//evil.test/x',
            'https://evil.test/',
            'http://shop.test/cart',
            'https://shop.test.evil.test/',
            '/\\evil.test',
            ' //evil.test',
            '/\t/evil.test',
            'javascript:alert(1)',
            'mailto:ada@example.com',
        ]) {
            assert.throws(() => to(path), { code: 'E_EXTERNAL_URL' }, path)
        }
        assert.throws(() => to('//evil.test/x'), {
            message:
                'url.to() makes URLs on this site, and "//evil.test/x" is on another (https://evil.test). Give it a path such as \'/pricing\'; write a URL to another site out in full.',
        })
        // A blob: URL has the origin of the page that made it, and is still not a page of this site.
        assert.throws(() => to('blob:https://shop.test/0b1c'), {
            code: 'E_EXTERNAL_URL',
            message:
                'url.to() makes http and https URLs on this site, and "blob:https://shop.test/0b1c" is a blob: URL. Give it a path such as \'/pricing\'.',
        })
        // Outside a request, the application URL is the site.
        assert.equal(
            run(table, () => url.to('/pricing')),
            'http://localhost:8000/pricing',
        )
        assert.throws(() => run(table, () => url.to('https://evil.test/')), { code: 'E_EXTERNAL_URL' })
    })

    test('url.previous() is the Referer only when it is a web page of this site', () => {
        const previous = (referer: string) => {
            const request = { url: new URL('https://shop.test/posts'), method: 'GET', header: () => referer } as unknown as HttpRequest
            return run(table, () => requestSlot.with(request, () => url.previous('/home')))
        }
        assert.equal(previous('https://shop.test/cart?x=1'), 'https://shop.test/cart?x=1')
        for (const referer of [
            'https://evil.test/cart',
            'https://shop.test.evil.test/cart',
            'https://evil.test/https://shop.test/',
            'javascript://shop.test/%0aalert(1)',
            'data://shop.test/x',
            'not a url',
        ]) {
            assert.equal(previous(referer), 'https://shop.test/home', referer)
        }
    })

    test('signed URLs verify, expire, and refuse changes', async () => {
        const { verifySignedUrl } = await import('../../src/http/index.ts')
        run(table, () => {
            const signed = new URL(signedRoute(posts.show, { post: 5 }, { ref: 'mail' }))
            assert.equal(verifySignedUrl(signed), true)
            const changed = new URL(signed)
            changed.searchParams.set('ref', 'other')
            assert.equal(verifySignedUrl(changed), false)
            // The path is signed: the signature for post 5 is no signature for post 6, nor for another route.
            for (const pathname of ['/posts/6', '/posts/5/edit', '/files/posts/5', '/posts/5/']) {
                const moved = new URL(signed)
                moved.pathname = pathname
                assert.equal(verifySignedUrl(moved), false, pathname)
            }
            const temporary = new URL(temporarySignedRoute(posts.show, '30 minutes', { post: 5 }))
            assert.equal(
                temporary.searchParams.get('expires'),
                String(Temporal.Instant.from('2026-12-04T12:30:00Z').epochMilliseconds / 1000),
            )
            assert.equal(verifySignedUrl(temporary), true)
        })
        const later = new URL(run(table, () => temporarySignedRoute(posts.show, '1s', { post: 5 })))
        const container = new Container()
        container.instance(Encrypter, new Encrypter(key))
        const clock = new TestClock()
        clock.freeze(Temporal.Instant.from('2026-12-04T12:00:05Z'))
        openScope(
            { environment: 'testing', clock, timeZone: 'UTC', resolve: container.resolve.bind(container), report: () => {} },
            'test',
        ).run(() => assert.equal(verifySignedUrl(later), false))
    })
})
