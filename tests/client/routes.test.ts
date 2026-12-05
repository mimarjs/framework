// The browser's links: a generated route is callable for Inertia's `{ url, method }`, and builds the same URLs as the
// server's `route()` from the same arguments.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { clientRoute } from '../../src/client/index.ts'
import { Container } from '../../src/container/index.ts'
import { type HttpRequest, json } from '../../src/http/index.ts'
import { RouterRecorder } from '../../src/routing/router.ts'
import { RouteTable } from '../../src/routing/table.ts'
import { route } from '../../src/routing/urls.ts'
import { openScope } from '../../src/scope/index.ts'
import { systemClock } from '../../src/support/index.ts'

const handlers = {
    index: (_request: HttpRequest) => json([]),
    show: (_request: HttpRequest<{ post: string }>) => json({}),
    comment: (_request: HttpRequest<{ post: string; comment?: string }>) => json({}),
    file: (_request: HttpRequest<{ path: string }>) => json({}),
    store: (_request: HttpRequest) => json({}),
}

const paths = {
    index: '/posts',
    show: '/posts/{post}',
    comment: '/posts/{post}/comments/{comment?}',
    file: '/files/{path...}',
    store: '/posts',
} as const

const routes = {
    index: clientRoute<typeof handlers.index, 'get'>('get', paths.index),
    show: clientRoute<typeof handlers.show, 'get'>('get', paths.show),
    comment: clientRoute<typeof handlers.comment, 'get'>('get', paths.comment),
    file: clientRoute<typeof handlers.file, 'get'>('get', paths.file),
    store: clientRoute<typeof handlers.store, 'post'>('post', paths.store),
}

function server<T>(work: () => T): T {
    const recorder = new RouterRecorder('web', '')
    recorder.get(paths.index, handlers.index)
    recorder.get(paths.show, handlers.show)
    recorder.get(paths.comment, handlers.comment)
    recorder.get(paths.file, handlers.file)
    recorder.post(paths.store, handlers.store)
    const container = new Container()
    container.instance(RouteTable, new RouteTable(recorder.definitions, null))
    return openScope(
        { environment: 'testing', clock: systemClock, timeZone: 'UTC', resolve: container.resolve.bind(container), report: () => {} },
        'test',
    ).run(work)
}

describe('client routes', () => {
    test('a route is callable for Inertia, and has its URL, method and path', () => {
        assert.deepEqual(routes.show({ post: 42 }), { url: '/posts/42', method: 'get' })
        assert.deepEqual(routes.store(), { url: '/posts', method: 'post' })
        assert.equal(routes.show.url({ post: 42 }, { tab: 'comments' }), '/posts/42?tab=comments')
        assert.equal(routes.show.method, 'get')
        assert.equal(routes.show.path, '/posts/{post}')
        assert.ok(Object.isFrozen(routes.show))
    })

    test('the same arguments make the same URL as route() on the server', () => {
        const cases: [keyof typeof routes, Record<string, unknown>?, Record<string, unknown>?][] = [
            ['index'],
            ['index', {}, { page: 2, tags: ['a', 'b'], empty: null, gone: undefined, on: true }],
            ['show', { post: 42 }],
            ['show', { post: 'hello world/ü' }],
            ['show', { post: { id: 7 } }],
            ['comment', { post: 1 }],
            ['comment', { post: 1, comment: 2 }],
            ['comment', { post: 1, comment: null }],
            ['file', { path: 'a b/c.txt' }],
        ]
        for (const [name, params, query] of cases) {
            const browser = (routes[name].url as (...args: unknown[]) => string)(params, query)
            const expected = server(() => (route as (...args: unknown[]) => string)(handlers[name], params, query))
            assert.equal(browser, expected, `${name} ${JSON.stringify(params)} ${JSON.stringify(query)}`)
        }
    })

    test('a missing or unknown parameter, or a key that is not one, is an error naming the route', () => {
        assert.throws(() => (routes.show.url as () => string)(), { message: 'The route /posts/{post} needs the parameter `post`.' })
        assert.throws(() => routes.show.url({ post: 1, page: 2 } as never), {
            message: 'The route /posts/{post} has no parameter `page`. Pass query values in the second argument.',
        })
        assert.throws(() => routes.show.url({ post: { slug: 'x' } } as never), {
            message: 'The route /posts/{post}: the parameter `post` must be a string, a number or an object with an id.',
        })
    })
})
