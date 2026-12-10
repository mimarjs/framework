import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request as httpRequest } from 'node:http'
import { type AddressInfo, connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { after, describe, test } from 'node:test'
import { Container } from '../../src/container/index.ts'
import { Encrypter } from '../../src/crypt/index.ts'
import { HttpError, MimarError } from '../../src/errors/index.ts'
import { Password } from '../../src/hash/index.ts'
import { type Router, RouterRecorder, RouteTable } from '../../src/routing/index.ts'
import { context, contextKey, defer, requestUrlSlot, scope } from '../../src/scope/index.ts'
import { systemClock } from '../../src/support/index.ts'
import { buildForm, parseForm } from '../../src/http/form.ts'
import { HttpKernel, type KernelOptions } from '../../src/http/kernel.ts'
import { MaintenanceMode, maintenance, spoofMethod } from '../../src/http/maintenance.ts'
import { cors, defineMiddleware, securityHeaders, trustHosts } from '../../src/http/middleware.ts'
import { HttpRequest } from '../../src/http/request.ts'
import { back, events, HttpResponse, json, redirect, stream, text } from '../../src/http/response.ts'
import { statusOf } from '../../src/http/render.ts'
import { HttpServer } from '../../src/http/server.ts'
import type { Middleware } from '../../src/http/types.ts'
import { collectGarbage } from '../fixtures/gc.ts'

/** A folder for the tests' files: a public folder, and a file next to it that must never be served. */
const folder = mkdtempSync(join(tmpdir(), 'mimar-kernel-'))
after(() => rmSync(folder, { recursive: true, force: true }))
const publicDirectory = join(folder, 'public')
mkdirSync(join(publicDirectory, 'css'), { recursive: true })
writeFileSync(join(publicDirectory, 'css', 'app.css'), 'public')
writeFileSync(join(publicDirectory, '100%.txt'), 'percent')
writeFileSync(join(folder, 'secret.txt'), 'outside the public folder')
// Dotfiles a deploy can leave in the public folder, and the one folder of them that is meant to be served.
mkdirSync(join(publicDirectory, '.git'))
mkdirSync(join(publicDirectory, '.well-known'))
writeFileSync(join(publicDirectory, '.env'), 'APP_KEY=hidden')
writeFileSync(join(publicDirectory, '.git', 'config'), 'hidden')
writeFileSync(join(publicDirectory, 'css', '.hidden.css'), 'hidden')
writeFileSync(join(publicDirectory, '.well-known', 'security.txt'), 'Contact: mailto:security@example.com')
writeFileSync(join(publicDirectory, '.well-known', '.private'), 'hidden')
// Names that only start like the exception.
mkdirSync(join(publicDirectory, '.well-knownx'))
writeFileSync(join(publicDirectory, '.well-knownx', 'a.txt'), 'hidden')
writeFileSync(join(publicDirectory, '.well-known.bak'), 'hidden')

function kernel(routes: (route: Router) => void, options: Partial<KernelOptions> & { group?: 'web' | 'api' | null } = {}) {
    const reported: unknown[] = []
    const recorder = new RouterRecorder(options.group ?? 'web', options.group === 'api' ? '/api' : '')
    routes(recorder)
    const table = new RouteTable(recorder.definitions, recorder.fallbackDefinition)
    const container = new Container()
    const app = {
        clock: systemClock,
        environment: 'testing',
        timeZone: 'UTC',
        resolve: container.resolve.bind(container),
        report: (error: unknown) => void reported.push(error),
    }
    const instance = new HttpKernel({
        app,
        matcher: table,
        middleware: { global: [], web: [], api: [] },
        errors: { render: async () => null, report: (error) => void reported.push(error), debug: false },
        trustedProxies: [],
        appUrl: 'http://localhost:8000',
        ...options,
    })
    const call = (path: string, init: RequestInit = {}) => instance.fetch(new Request(`http://app.test${path}`, init))
    return { kernel: instance, call, reported, container }
}

/** Whether a Location header sends a browser somewhere on http://app.test. */
function staysOnSite(location: string | null): boolean {
    return location !== null && !/^\/[/\\]/.test(location) && new URL(location, 'http://app.test/page').origin === 'http://app.test'
}

describe('routing outcomes', () => {
    test('a handler answers; HEAD is answered from GET with no body', async () => {
        const { call } = kernel((route) =>
            route.get('/posts/{post}', (request: HttpRequest<{ post: string }>) => json({ post: request.paramInt('post') })),
        )
        const response = await call('/posts/42')
        assert.equal(response.status, 200)
        assert.deepEqual(await response.json(), { post: 42 })
        const head = await call('/posts/42', { method: 'HEAD' })
        assert.equal(head.status, 200)
        assert.equal(await head.text(), '')
        assert.equal((await call('/posts/abc')).status, 404)
    })

    test('405 lists the allowed methods; OPTIONS answers with them', async () => {
        const { call } = kernel((route) => route.get('/posts', () => json([])))
        const response = await call('/posts', { method: 'DELETE' })
        assert.equal(response.status, 405)
        assert.equal(response.headers.get('allow'), 'GET, HEAD, OPTIONS')
        const options = await call('/posts', { method: 'OPTIONS' })
        assert.equal(options.status, 204)
        assert.equal(options.headers.get('allow'), 'GET, HEAD, OPTIONS')
    })

    test('a trailing slash redirects GET with 308 and is ignored for other methods', async () => {
        const { call } = kernel((route) => {
            route.get('/posts', () => json([]))
            route.post('/posts', () => json({}, 201))
        })
        const response = await call('/posts/?page=2', { redirect: 'manual' })
        assert.equal(response.status, 308)
        assert.equal(response.headers.get('location'), '/posts?page=2')
        assert.equal((await call('/posts/', { method: 'POST' })).status, 201)
    })

    test('the trailing-slash redirect stays on the site, however the path is spelled', async () => {
        const { call } = kernel((route) => route.get('/', () => text('home')))
        for (const path of ['//evil.com/', '///evil.com/', '/\\evil.com/', '/%2F%2Fevil.com/', '/%5Cevil.com/']) {
            const response = await call(path, { redirect: 'manual' })
            assert.equal(response.status, 308, path)
            const location = response.headers.get('location')
            assert.ok(staysOnSite(location), `${path} redirected to ${location}`)
        }
        assert.equal((await call('//evil.com/', { redirect: 'manual' })).headers.get('location'), '/evil.com')
    })

    test('request.path is the path the router matched, however the client spelled it', async () => {
        const seen: string[] = []
        const { call } = kernel((route) => route.get('/admin/users', (request) => (seen.push(request.path), text('ok'))))
        for (const path of ['/admin/users', '/%61dmin/users', '//admin//users', '/admin/%75sers'])
            assert.equal((await call(path)).status, 200)
        assert.deepEqual(seen, ['/admin/users', '/admin/users', '/admin/users', '/admin/users'])
    })

    test("request.path spells a static segment as the route does, and drops a non-GET request's trailing slash", async () => {
        const seen: string[] = []
        const { call } = kernel((route) => {
            route.get('/a+b/x', (request) => (seen.push(request.path), text('ok')))
            route.post('/admin', (request) => (seen.push(request.path), text('ok')))
            route.get(
                '/files/{name}',
                (request: HttpRequest<{ name: string }>) => (seen.push(`${request.path} ${request.param('name')}`), text('ok')),
            )
        })
        for (const [method, path] of [
            ['GET', '/a+b/x'],
            ['GET', '/a%2Bb/x'],
            ['GET', '/a%2bb/x'],
            ['POST', '/admin/'],
            ['POST', '/admin//'],
            ['GET', '/files/a%2Bb'],
        ] as const) {
            assert.equal((await call(path, { method })).status, 200, `${method} ${path}`)
        }
        // A parameter keeps the spelling it was sent with; its decoded value is in params.
        assert.deepEqual(seen, ['/a+b/x', '/a+b/x', '/a+b/x', '/admin', '/admin', '/files/a%2Bb a+b'])
    })

    test("before routing, request.path is the path as sent: maintenance's except list fails closed for other spellings", async () => {
        const mode = new MaintenanceMode(join(folder, 'down-spellings'))
        mode.activate({ time: 1, secret: null, retry: null })
        after(() => mode.deactivate())
        const { call } = kernel(
            (route) => {
                route.get('/a+b/x', () => text('ok'))
                route.post('/status', () => text('ok'))
            },
            { middleware: { global: [maintenance({ mode, except: ['/a+b/x', '/status'] })], web: [], api: [] } },
        )
        assert.equal((await call('/a+b/x')).status, 200)
        assert.equal((await call('/status', { method: 'POST' })).status, 200)
        // Not the spelling the list names: the request is refused, not let through.
        assert.equal((await call('/a%2Bb/x')).status, 503)
        assert.equal((await call('/status/', { method: 'POST' })).status, 503)
    })

    test('the public folder serves its files and nothing outside it', async () => {
        const { call } = kernel(() => {}, { publicDirectory })
        assert.equal(await (await call('/css/app.css')).text(), 'public')
        assert.equal(await (await call('/100%25.txt')).text(), 'percent')
        for (const path of [
            '/..%2Fsecret.txt',
            '/css/..%2F..%2Fsecret.txt',
            '/css%2F..%2F..%2Fsecret.txt',
            '/%2e%2e%2fsecret.txt',
            '/..%5Csecret.txt',
            '/css/app.css%00',
            `/${encodeURIComponent(join(folder, 'secret.txt'))}`,
        ]) {
            const response = await call(path)
            assert.equal(response.status, 404, path)
            assert.ok(!(await response.text()).includes('outside the public folder'), path)
        }
    })

    test('route.static() serves its folder and nothing outside it', async () => {
        const { call, reported } = kernel((route) => route.static('/assets', publicDirectory))
        assert.equal(await (await call('/assets/css/app.css')).text(), 'public')
        // The router decodes the path once; a second decode would read `%25` as the start of an escape.
        assert.equal(await (await call('/assets/100%25.txt')).text(), 'percent')
        for (const path of [
            '/assets/..%2Fsecret.txt',
            '/assets/css/..%2F..%2F..%2Fsecret.txt',
            '/assets/%2e%2e%2fsecret.txt',
            '/assets/..%5C..%5Csecret.txt',
            '/assets/css/app.css%00',
            `/assets/${encodeURIComponent(join(folder, 'secret.txt'))}`,
        ]) {
            const response = await call(path)
            assert.equal(response.status, 404, path)
            assert.ok(!(await response.text()).includes('outside the public folder'), path)
        }
        assert.deepEqual(reported, [])
    })

    test('the public folder and route.static() serve no dotfile, except under .well-known', async () => {
        const folders = [
            { prefix: '', ...kernel(() => {}, { publicDirectory }) },
            { prefix: '/assets', ...kernel((route) => route.static('/assets', publicDirectory)) },
        ]
        for (const { prefix, call } of folders) {
            const served = await call(`${prefix}/.well-known/security.txt`)
            assert.equal(served.status, 200, prefix)
            assert.equal(await served.text(), 'Contact: mailto:security@example.com')
            for (const path of [
                '/.env',
                '/%2eenv',
                '/%2Eenv',
                '/.git/config',
                '/%2Egit/config',
                '/.git%2Fconfig',
                '/css/.hidden.css',
                '/css/%2ehidden.css',
                '/css%2F.hidden.css',
                '/.well-known/.private',
                '/.well-known%2F.private',
                '/.well-knownx/a.txt',
                '/.well-known.bak',
            ]) {
                const response = await call(`${prefix}${path}`)
                assert.equal(response.status, 404, `${prefix}${path}`)
                assert.ok(!(await response.text()).includes('hidden'), `${prefix}${path}`)
            }
        }
    })

    test('the fallback route answers what nothing else does', async () => {
        const { call } = kernel((route) => {
            route.get('/', () => text('home'))
            route.fallback(() => text('custom not found', 404))
        })
        const response = await call('/missing')
        assert.equal(response.status, 404)
        assert.equal(await response.text(), 'custom not found')
    })

    test('an unsupported method is 501 and never reaches a handler', async () => {
        let reached = false
        const { call } = kernel((route) => route.any('/x', () => ((reached = true), text('x'))))
        assert.equal((await call('/x', { method: 'PROPFIND' })).status, 501)
        assert.equal(reached, false)
    })

    test('answers made before the global stack carry the fixed security headers', async () => {
        const { kernel: instance, call } = kernel(() => {}, { health: { path: '/up', checks: [] } })
        const answers = [
            await call('/up'),
            await call('/x', { method: 'PROPFIND' }),
            await instance.fetch(new Request('http://app.test/', { headers: { host: 'local host' } })),
        ]
        assert.deepEqual(
            answers.map((response) => response.status),
            [200, 501, 400],
        )
        for (const response of answers) {
            assert.equal(response.headers.get('x-content-type-options'), 'nosniff', String(response.status))
            assert.equal(response.headers.get('referrer-policy'), 'strict-origin-when-cross-origin', String(response.status))
            assert.equal(response.headers.get('x-frame-options'), 'SAMEORIGIN', String(response.status))
        }
    })

    test('the health route answers before any middleware, and reports failing checks', async () => {
        let ranMiddleware = false
        const global: Middleware = async (request, next) => ((ranMiddleware = true), next(request))
        const ok = kernel(() => {}, { health: { path: '/up', checks: [] }, middleware: { global: [global], web: [], api: [] } })
        const up = await ok.call('/up')
        assert.equal(up.status, 200)
        assert.deepEqual(await up.json(), { status: 'up' })
        assert.equal(ranMiddleware, false)
        const failing = kernel(() => {}, {
            health: {
                path: '/up',
                checks: [
                    { name: 'database', run: async () => Promise.reject(new Error('down')) },
                    { name: 'cache', run: async () => {} },
                ],
            },
        })
        const down = await failing.call('/up')
        assert.equal(down.status, 503)
        assert.deepEqual(await down.json(), { status: 'down', failed: ['database'] })
        assert.equal((failing.reported[0] as Error).message, 'down')
    })
})

describe('safety limits', () => {
    test('a body over the route limit is 413 and never reaches the handler', async () => {
        let reached = false
        const { call } = kernel((route) => route.post('/upload', () => ((reached = true), text('ok'))).limits({ body: '1kb' }))
        const response = await call('/upload', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ data: 'x'.repeat(2000) }),
        })
        assert.equal(response.status, 413)
        assert.equal(reached, false)
    })

    test('the limit holds while the body streams in, without a Content-Length', async () => {
        const { call } = kernel((route) =>
            route.post('/upload', async (request) => text(String((await request.bytes()).length))).limits({ body: '1kb' }),
        )
        const body = new ReadableStream({
            start(controller) {
                for (let index = 0; index < 5; index++) controller.enqueue(new Uint8Array(400))
                controller.close()
            },
        })
        const response = await call('/upload', { method: 'POST', body, duplex: 'half' } as RequestInit)
        assert.equal(response.status, 413)
    })

    test('malformed JSON is 400, too-deep JSON is 400, prototype keys are 400', async () => {
        const { call } = kernel((route) => route.post('/data', async (request) => json(await request.json())))
        const send = (body: string) =>
            call('/data', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body })
        assert.equal((await send('{"a":')).status, 400)
        assert.equal((await send('[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[1]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]')).status, 400)
        const proto = await send('{"__proto__":{"admin":true}}')
        assert.equal(proto.status, 400)
        assert.deepEqual(await proto.json(), { message: 'The JSON body contains the forbidden key "__proto__".' })
        assert.equal((await send('{"a":{"\\u005f_proto__":{"admin":true}}}')).status, 400)
        // Parsed objects have no prototype, so constructor and prototype are keys like any other.
        const kept = await send('{"constructor":{"prototype":{"admin":true}},"prototype":1}')
        assert.deepEqual(await kept.json(), { constructor: { prototype: { admin: true } }, prototype: 1 })
        assert.equal(({} as Record<string, unknown>).admin, undefined)
        assert.deepEqual(await (await send('{"a":[1,{"b":2}]}')).json(), { a: [1, { b: 2 }] })
    })

    test('a body read before routing (method spoofing) still keeps to the route limit', async () => {
        let reached = false
        const { call } = kernel((route) => route.post('/small', () => ((reached = true), text('ok'))).limits({ body: '1kb' }), {
            middleware: { global: [spoofMethod()], web: [], api: [] },
        })
        const response = await call('/small', {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body: `name=${'x'.repeat(100_000)}`,
        })
        assert.equal(response.status, 413)
        assert.equal(reached, false)
    })

    test('a body read before routing (method spoofing) may be as large as the largest route at its path allows', async () => {
        const { call } = kernel(
            (route) => {
                route.post('/videos', async (request) => text(`post ${(await request.bytes()).length}`))
                route.put('/videos', async (request) => text(`put ${(await request.bytes()).length}`)).limits({ body: '10mb' })
                route.post('/notes', async (request) => text(`post ${(await request.bytes()).length}`))
            },
            { middleware: { global: [spoofMethod()], web: [], api: [] } },
        )
        const send = (path: string, body: string) =>
            call(path, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body })
        const large = 'x'.repeat(3 * 1024 * 1024)
        const put = await send('/videos', `_method=PUT&file=${large}`)
        assert.equal(put.status, 200)
        assert.equal(await put.text(), `put ${large.length + 17}`)
        // read under the PUT route's limit, then held to the POST route's own
        assert.equal((await send('/videos', `file=${large}`)).status, 413)
        assert.equal((await send('/videos/', `_method=PUT&file=${large}`)).status, 200)
        // no route allows more than the default
        assert.equal((await send('/notes', `_method=PUT&file=${large}`)).status, 413)
    })

    test('the media type decides how a body is read, never a word elsewhere in Content-Type', async () => {
        const { call } = kernel((route) =>
            route.post('/data', async (request) => {
                const { data, source } = await HttpRequest.parsedBody(request)
                return json({ data, source, isJson: request.isJson() })
            }),
        )
        const send = async (type: string, body: string) =>
            (await call('/data', { method: 'POST', headers: { 'content-type': type }, body })).json()
        assert.deepEqual(await send('text/plain; a=/json', '{"x":1}'), { data: {}, source: 'form', isJson: false })
        assert.deepEqual(await send('text/plain; a=application/x-www-form-urlencoded', 'x=1'), { data: {}, source: 'form', isJson: false })
        assert.deepEqual(await send('Application/JSON; charset=utf-8', '{"x":1}'), { data: { x: 1 }, source: 'json', isJson: true })
        assert.deepEqual(await send('application/vnd.api+json', '{"x":1}'), { data: { x: 1 }, source: 'json', isJson: true })
        assert.deepEqual(await send('application/x-www-form-urlencoded; charset=utf-8', 'x=1'), {
            data: { x: '1' },
            source: 'form',
            isJson: false,
        })
    })

    test('a JSON or form body declared in a charset other than UTF-8 is refused with 415', async () => {
        let ran = false
        const { call } = kernel((route) => {
            route.post('/data', async (request) => json({ data: (await HttpRequest.parsedBody(request)).data }))
            route.post('/text', async (request) => ((ran = true), text(await request.text())))
        })
        const send = (type: string, body: string) =>
            call('/data', { method: 'POST', headers: { 'content-type': type, accept: 'application/json' }, body })
        for (const [type, body] of [
            ['application/json; charset=utf-16', '{"a":1}'],
            ['application/json;charset="ISO-8859-1"', '{"a":1}'],
            ['application/x-www-form-urlencoded; charset=windows-1252', 'a=%E9'],
        ]) {
            const response = await send(type!, body!)
            assert.equal(response.status, 415, type)
            assert.match(
                ((await response.json()) as { message: string }).message,
                /^The request body is declared in the charset "[\w-]+": send JSON and forms in UTF-8\.$/,
            )
        }
        assert.deepEqual(await (await send('application/json; charset=utf-16', '{"a":1}')).json(), {
            message: 'The request body is declared in the charset "utf-16": send JSON and forms in UTF-8.',
        })
        // refused before the handler runs, even one that reads the body as text
        const refused = await call('/text', { method: 'POST', headers: { 'content-type': 'application/json; charset=utf-16' }, body: '{}' })
        assert.equal(refused.status, 415)
        assert.equal(ran, false)
        for (const type of [
            'application/json; charset=UTF-8',
            'application/json; charset="utf-8"',
            'application/json; charset=us-ascii',
            'application/json',
        ]) {
            assert.deepEqual(await (await send(type, '{"a":1}')).json(), { data: { a: 1 } }, type)
        }
        // the accessors that parse, outside the kernel's checks
        const request = new HttpRequest({
            method: 'POST',
            url: new URL('http://app.test/'),
            headers: new Headers({ 'content-type': 'application/json; charset=utf-16' }),
            ip: '127.0.0.1',
            id: 'x',
            signal: new AbortController().signal,
            body: (async function* () {
                yield new TextEncoder().encode('{}')
            })(),
            raw: null,
        })
        await assert.rejects(request.json(), { status: 415 })
        await assert.rejects(HttpRequest.parsedBody(request), { status: 415 })
    })

    test('form field names never reach a prototype, and lists stay within the field limit', () => {
        const limits = { maxFields: 1000, maxDepth: 32 }
        for (const body of ['a[__proto__][x]=1', '__proto__[x]=1', '__proto__=1', 'a[b][__proto__]=1']) {
            assert.throws(
                () => parseForm(body, limits),
                (error: unknown) => {
                    assert.ok(error instanceof HttpError && error.status === 400, `${body}: ${String(error)}`)
                    assert.match(error.message, /forbidden key/)
                    return true
                },
            )
        }
        assert.throws(() => buildForm([['a[__proto__][x]', '1']], limits), { status: 400 })
        assert.equal(({} as Record<string, unknown>).x, undefined)
        // Containers have no prototype, so constructor and prototype are keys like any other.
        const kept = parseForm('constructor=1&a[constructor][prototype][x]=2&a[prototype]=3', limits)
        assert.equal(Object.getPrototypeOf(kept), null)
        assert.equal(kept.constructor, '1')
        const a = kept.a as Record<string, unknown>
        assert.equal(Object.getPrototypeOf(a), null)
        assert.equal(a.prototype, '3')
        assert.deepEqual(JSON.parse(JSON.stringify(a.constructor)), { prototype: { x: '2' } })
        assert.equal(({} as Record<string, unknown>).x, undefined)
        assert.equal(Object.prototype.constructor, Object)
        // An index is a position in the list, up to 10,000; the holes it leaves count as items.
        assert.throws(() => parseForm('a[10001]=1', { maxFields: 100_000, maxDepth: 32 }), { status: 400 })
        assert.throws(() => parseForm('a0[999]=1&a1[999]=1', limits), {
            status: 413,
            message: "The form's lists have more than 1000 items.",
        })
        const rows = parseForm('items[0][name]=a&items[2][name]=c&tags[]=x&tags[]=y', limits)
        assert.equal((rows.items as unknown[]).length, 3)
        assert.deepEqual(rows.tags, ['x', 'y'])
    })

    test('reading the body counts against the route timeout, wherever it is read', { timeout: 5000 }, async () => {
        /** A body that sends a space every 20 ms, for two seconds. */
        const trickle = () => {
            let sent = 0
            return new ReadableStream<Uint8Array>({
                async pull(controller) {
                    await wait(20)
                    if (++sent > 100) controller.close()
                    else controller.enqueue(new Uint8Array([0x20]))
                },
            })
        }
        let reached = false
        const readsBody: Middleware = async (request, next) => {
            await request.text()
            return next(request)
        }
        const { call } = kernel(
            (route) => {
                route.post('/json', () => ((reached = true), text('ok'))).timeout('100ms')
                route.post('/raw', async (request) => text(await request.text())).timeout('100ms')
                route
                    .post('/middleware', () => ((reached = true), text('ok')))
                    .middleware(readsBody)
                    .timeout('100ms')
                route.put('/spoofed', () => ((reached = true), text('ok'))).timeout('100ms')
            },
            { middleware: { global: [spoofMethod()], web: [], api: [] } },
        )
        const send = async (path: string, type: string) => {
            const started = performance.now()
            const response = await call(path, {
                method: 'POST',
                headers: { 'content-type': type, accept: 'application/json' },
                body: trickle(),
                duplex: 'half',
            } as RequestInit)
            return { status: response.status, elapsed: performance.now() - started }
        }
        for (const [path, type] of [
            ['/json', 'application/json'],
            ['/raw', 'text/plain'],
            ['/middleware', 'text/plain'],
            // read by spoofMethod before routing, on the clock of the route it may reach
            ['/spoofed', 'application/x-www-form-urlencoded'],
        ] as const) {
            const { status, elapsed } = await send(path, type)
            assert.equal(status, 503, path)
            assert.ok(elapsed < 1000, `${path} answered after ${Math.round(elapsed)} ms`)
        }
        assert.equal(reached, false)
    })

    test('a form read before routing at a path without routes keeps to the default route timeout', { timeout: 5000 }, async (t) => {
        const { call } = kernel((route) => route.get('/page', () => text('page')), {
            middleware: { global: [spoofMethod()], web: [], api: [] },
        })
        t.mock.timers.enable({ apis: ['setTimeout'] })
        const answer = call('/nowhere', {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
            // a body that never arrives
            body: new ReadableStream({ pull: () => new Promise(() => {}) }),
            duplex: 'half',
        } as RequestInit).then((response) => response.status)
        const settled = async () => {
            for (let turn = 0; turn < 50; turn++) await new Promise((resolve) => setImmediate(resolve))
            return Promise.race([answer, 'waiting'])
        }
        assert.equal(await settled(), 'waiting')
        t.mock.timers.tick(29_000)
        assert.equal(await settled(), 'waiting')
        t.mock.timers.tick(1_000)
        assert.equal(await settled(), 503)
    })

    test('a handler does not start once its route has run out of time in middleware', async () => {
        let started = false
        const slow: Middleware = async (request, next) => {
            await wait(100)
            return next(request)
        }
        const { call } = kernel((route) =>
            route
                .get('/late', () => ((started = true), text('ok')))
                .middleware(slow)
                .timeout('30ms'),
        )
        assert.equal((await call('/late')).status, 503)
        await wait(150)
        assert.equal(started, false)
    })

    test('a route timeout answers 503, aborts the signal and reports', async () => {
        let aborted = false
        const { call, reported } = kernel((route) =>
            route
                .get('/slow', async (request) => {
                    request.signal.addEventListener('abort', () => (aborted = true))
                    await wait(200)
                    return text('late')
                })
                .timeout('20ms'),
        )
        const response = await call('/slow', { headers: { accept: 'application/json' } })
        assert.equal(response.status, 503)
        assert.deepEqual(await response.json(), { message: 'Server Error' })
        assert.match((reported[0] as Error).message, /The request took longer than 20ms/)
        await wait(10)
        assert.equal(aborted, true)
    })

    test('a mounted handler gets the route body limit and timeout', async () => {
        let aborted = false
        let reached = false
        // A mounted app that answers its own errors, as most do: the kernel's answer wins for a body over the limit.
        const echo = async (request: Request) => {
            reached = true
            try {
                return new Response(await request.text())
            } catch {
                return new Response('bad body', { status: 400 })
            }
        }
        const { call } = kernel(
            (route) => {
                route.mount('/echo', echo).limits({ body: '1kb' })
                route
                    .mount('/slow', async (request) => {
                        request.signal.addEventListener('abort', () => (aborted = true))
                        await wait(300)
                        return new Response('late')
                    })
                    .timeout('50ms')
            },
            { middleware: { global: [spoofMethod()], web: [], api: [] } },
        )
        const chunks = (count: number) =>
            new ReadableStream<Uint8Array>({
                start(controller) {
                    for (let index = 0; index < count; index++) controller.enqueue(new Uint8Array(400).fill(0x61))
                    controller.close()
                },
            })
        const post = (path: string, init: RequestInit) => call(path, { method: 'POST', duplex: 'half', ...init } as RequestInit)
        assert.equal(await (await post('/echo/x', { body: 'hello' })).text(), 'hello')
        assert.equal((await post('/echo/x', { body: chunks(2) })).status, 200)
        // over the limit while it streams, and by its Content-Length (refused before the mounted handler runs)
        assert.equal((await post('/echo/x', { body: chunks(5) })).status, 413)
        reached = false
        assert.equal((await post('/echo/x', { headers: { 'content-length': '2000' }, body: 'x'.repeat(2000) })).status, 413)
        assert.equal(reached, false)
        // a form body spoofMethod read before routing still reaches the mounted handler
        const form = await post('/echo/x', { headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'a=1' })
        assert.equal(await form.text(), 'a=1')
        const slow = await call('/slow')
        assert.equal(slow.status, 503)
        assert.equal(aborted, true)
    })

    test("a mounted handler's fetch response keeps its body through a garbage collection", async () => {
        // Fetch cancels the unread body of a Response that is collected. The kernel answers with a new Response around that
        // body, so it keeps the handler's Response until the body is read.
        const upstream = createServer((_request, response) => void response.end('from upstream'))
        await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
        const { port } = upstream.address() as AddressInfo
        try {
            const { call } = kernel((route) => route.mount('/proxy', () => fetch(`http://127.0.0.1:${port}/`)))
            const response = await call('/proxy/page')
            await collectGarbage()
            assert.equal(await response.text(), 'from upstream')
        } finally {
            upstream.closeAllConnections()
            await new Promise<void>((resolve) => upstream.close(() => resolve()))
        }
    })

    test('request.stream() keeps to the route body limit, and gives the body once', async () => {
        const { call } = kernel((route) =>
            route
                .post('/proxy', async (request) => {
                    let size = 0
                    for await (const chunk of request.stream()) size += chunk.byteLength
                    return text(String(size))
                })
                .limits({ body: '1kb' }),
        )
        const body = (count: number) =>
            new ReadableStream<Uint8Array>({
                start(controller) {
                    for (let index = 0; index < count; index++) controller.enqueue(new Uint8Array(400))
                    controller.close()
                },
            })
        const post = (path: string, count: number) =>
            call(path, { method: 'POST', headers: { accept: 'application/json' }, body: body(count), duplex: 'half' } as RequestInit)
        assert.equal(await (await post('/proxy', 2)).text(), '800')
        const over = await post('/proxy', 5)
        assert.equal(over.status, 413)
        assert.deepEqual(await over.json(), { message: 'The request body is larger than the 1kb limit.' })
        assert.throws(
            () => {
                const request = new HttpRequest({
                    method: 'POST',
                    url: new URL('http://app.test/'),
                    headers: new Headers(),
                    ip: '127.0.0.1',
                    id: 'x',
                    signal: new AbortController().signal,
                    body: body(1),
                    raw: null,
                })
                request.stream()
                request.stream()
            },
            { code: 'E_BODY_READ', message: 'The request body was already read; it can be streamed or read once.' },
        )
    })

    test('handlers that answer at once, throw at once or answer in time are handled as any other', async () => {
        const { call, reported } = kernel((route) => {
            route.get('/now', () => text('now'))
            route.get('/throws', () => {
                throw new HttpError(403, 'No.')
            })
            route.get(
                '/thenable',
                () =>
                    // biome-ignore lint/suspicious/noThenProperty: a handler may return any thenable, not only a promise
                    ({ then: (resolve: (value: unknown) => void) => resolve(text('thenable')) }) as unknown as Promise<HttpResponse>,
            )
            route
                .get('/in-time', async () => {
                    await wait(5)
                    return text('in time')
                })
                .timeout('1s')
            route
                .get('/fails-in-time', async () => {
                    await wait(5)
                    throw new Error('broken')
                })
                .timeout('1s')
        })
        assert.equal(await (await call('/now')).text(), 'now')
        assert.equal((await call('/throws')).status, 403)
        assert.equal(await (await call('/thenable')).text(), 'thenable')
        assert.equal(await (await call('/in-time')).text(), 'in time')
        assert.equal((await call('/fails-in-time')).status, 500)
        assert.equal(reported.length, 1)
        assert.equal((reported[0] as Error).message, 'broken')
    })
})

describe('responses', () => {
    test('keep their headers with lower-case names, frozen, however they are given', () => {
        const frozen = new HttpResponse(200, { kind: 'text', text: '' }, Object.freeze({ 'X-Trace': 'a' }))
        assert.deepEqual(frozen.headers, { 'x-trace': 'a' })
        assert.ok(Object.isFrozen(frozen.headers))
        const given: Record<string, string> = { 'content-type': 'text/plain' }
        const copied = new HttpResponse(200, { kind: 'text', text: '' }, given)
        given['content-type'] = 'changed'
        assert.equal(copied.headers['content-type'], 'text/plain')
        const response = text('a')
        assert.equal(response.withHeaders({}), response)
        const added = response.withHeaders({ 'X-A': '1' })
        assert.equal(added.headers['x-a'], '1')
        assert.equal(added.headers['content-type'], 'text/plain; charset=utf-8')
        assert.ok(Object.isFrozen(added.headers))
        assert.equal(response.headers['x-a'], undefined)
        assert.throws(() => response.withHeaders({ 'x-a': 'a\r\nb' }), { code: 'E_INVALID_HEADER' })
        assert.ok(Object.isFrozen(response.cookies) && Object.isFrozen(response.session))
    })
})

describe('errors', () => {
    test('content negotiation: JSON for API clients, HTML for browsers, text otherwise', async () => {
        const { call } = kernel((route) => route.get('/fail', () => Promise.reject(new HttpError(403, 'Only the author can do that.'))))
        const asJson = await call('/fail', { headers: { accept: 'application/json' } })
        assert.equal(asJson.status, 403)
        assert.deepEqual(await asJson.json(), { message: 'Only the author can do that.' })
        const asHtml = await call('/fail', { headers: { accept: 'text/html' } })
        assert.match(await asHtml.text(), /<h1>403 Forbidden<\/h1><p>Only the author can do that\.<\/p>/)
        const asText = await call('/fail', { headers: { accept: 'text/plain' } })
        assert.equal(await asText.text(), '403 Only the author can do that.\n')
    })

    test('api routes always answer JSON', async () => {
        const { call } = kernel((route) => route.get('/fail', () => Promise.reject(new HttpError(404))), { group: 'api' })
        const response = await call('/api/fail', { headers: { accept: 'text/html' } })
        assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8')
    })

    test('an unexpected error is a 500 that hides its message outside debug, and is reported once', async () => {
        const failing = () => Promise.reject(new Error('database password is hunter2'))
        const production = kernel((route) => route.get('/fail', failing))
        const response = await production.call('/fail', { headers: { accept: 'application/json' } })
        assert.equal(response.status, 500)
        assert.deepEqual(await response.json(), { message: 'Server Error' })
        assert.equal(production.reported.length, 1)
        const debug = kernel((route) => route.get('/fail', failing), {
            errors: { render: async () => null, report: () => {}, debug: true },
        })
        const detailed = (await (await debug.call('/fail', { headers: { accept: 'application/json' } })).json()) as {
            message: string
            trace: string[]
        }
        assert.equal(detailed.message, 'database password is hunter2')
        assert.ok(detailed.trace.length > 0)
    })

    test('4xx errors are not reported; an error with render() renders itself; app renderers come first', async () => {
        class CardDeclined extends Error {
            status = 402
            render() {
                return json({ declined: true }, 402)
            }
        }
        class Teapot extends Error {}
        const { call, reported } = kernel(
            (route) => {
                route.get('/card', () => Promise.reject(new CardDeclined('declined')))
                route.get('/teapot', () => Promise.reject(new Teapot('short and stout')))
                route.get('/missing', () => Promise.reject(new HttpError(404)))
            },
            {
                errors: {
                    render: async (error) => (error instanceof Teapot ? text('I am a teapot', 418) : null),
                    report: () => {},
                    debug: false,
                },
            },
        )
        assert.deepEqual(await (await call('/card')).json(), { declined: true })
        assert.equal((await call('/teapot')).status, 418)
        await call('/missing')
        assert.deepEqual(reported, [])
    })

    test("only the framework's errors carry their status to the visitor; another error's status is a reported 500", async () => {
        class Upstream extends Error {
            status = 404
        }
        const leaky = Object.assign(new Error('upstream said: token=sk_live_123 at http://10.0.0.5/internal'), { status: 403 })
        const { call, reported } = kernel((route) => {
            route.get('/leaky', () => Promise.reject(leaky))
            route.get('/upstream', () => Promise.reject(new Upstream('GET /v1/charges/ch_9 returned 404')))
            route.get('/abort', () => Promise.reject(new HttpError(403, 'Only the author can do that.')))
            route.get('/conflict', () => Promise.reject(new MimarError('E_TAKEN', 'That name is taken.', { status: 409 })))
        })
        for (const path of ['/leaky', '/upstream']) {
            const response = await call(path, { headers: { accept: 'application/json' } })
            assert.equal(response.status, 500, path)
            assert.deepEqual(await response.json(), { message: 'Server Error' }, path)
        }
        assert.deepEqual(reported.length, 2)
        assert.equal(reported[0], leaky)
        const forbidden = await call('/abort', { headers: { accept: 'application/json' } })
        assert.equal(forbidden.status, 403)
        assert.deepEqual(await forbidden.json(), { message: 'Only the author can do that.' })
        const conflict = await call('/conflict', { headers: { accept: 'application/json' } })
        assert.equal(conflict.status, 409)
        assert.deepEqual(await conflict.json(), { message: 'That name is taken.' })
        assert.equal(reported.length, 2)
        assert.equal(statusOf(leaky), 500)
        assert.equal(statusOf(new HttpError(429)), 429)
        assert.equal(statusOf({ status: 404 }), 500)
        assert.equal(statusOf(Object.assign(new Error('renders itself'), { status: 402, render: () => null })), 402)
    })

    test('a handler that returns something other than a response is a clear 500', async () => {
        const { call, reported } = kernel((route) => route.get('/oops', (() => ({ not: 'a response' })) as never))
        assert.equal((await call('/oops')).status, 500)
        assert.match((reported[0] as Error).message, /The handler for GET \/oops returned object, not a response/)
    })

    test('a Password in a JSON response is refused, naming where it was', async () => {
        const { call, reported } = kernel((route) => route.get('/user', () => json({ user: { name: 'Ada', password: new Password('x') } })))
        assert.equal((await call('/user')).status, 500)
        assert.equal(
            (reported[0] as Error).message,
            'A Password was about to be sent to the client at `user.password`. Remove it from the response.',
        )
    })

    test('the path to a refused Password goes through lists, maps and objects that serialize themselves', async () => {
        const row = { toJSON: () => ({ name: 'Grace', secret: new Password('y') }) }
        const { call, reported } = kernel((route) =>
            route.get('/team', () => json({ teams: [{ members: [] }, { members: [{ name: 'Ada' }, row] }], index: new Map([['a', 1]]) })),
        )
        assert.equal((await call('/team')).status, 500)
        assert.equal(
            (reported[0] as Error).message,
            'A Password was about to be sent to the client at `teams[1].members[1].secret`. Remove it from the response.',
        )
    })
})

describe('cookies a browser would refuse', () => {
    test('are a rendered error page, not a failure while the response is written', async () => {
        const { call, reported } = kernel((route) => route.get('/bad', () => text('ok').cookie('a', 'v', { path: '/; Domain=evil.com' })))
        const response = await call('/bad', { headers: { accept: 'text/html' } })
        assert.equal(response.status, 500)
        assert.equal(response.headers.get('set-cookie'), null)
        assert.match(await response.text(), /<title>500 Internal Server Error<\/title>/)
        assert.equal((reported[0] as MimarError).code, 'E_INVALID_COOKIE')
    })

    test('are judged by the scheme of the request: a __Host- cookie needs https', async () => {
        const { kernel: instance, call, reported } = kernel((route) => route.get('/host', () => text('ok').cookie('__Host-a', 'v')))
        const secure = await instance.fetch(new Request('https://app.test/host'))
        assert.equal(secure.status, 200)
        assert.equal(secure.headers.get('set-cookie'), '__Host-a=v; Path=/; Secure; HttpOnly; SameSite=Lax')
        assert.equal((await call('/host')).status, 500)
        assert.match(
            (reported[0] as Error).message,
            /^The cookie "__Host-a" has the __Host- prefix, which browsers accept only on secure cookies/,
        )
    })

    test('set by an error renderer, fall back to the built-in error response', async () => {
        const reported: unknown[] = []
        const { call } = kernel((route) => route.get('/bad', () => text('ok').cookie('a', 'v', { maxAge: 1.5 })), {
            errors: {
                render: async () => text('custom', 500).cookie('b', 'v', { maxAge: Number.NaN }),
                report: (error) => void reported.push(error),
                debug: false,
            },
        })
        const response = await call('/bad', { headers: { accept: 'application/json' } })
        assert.equal(response.status, 500)
        assert.deepEqual(await response.json(), { message: 'Server Error' })
        assert.deepEqual(
            reported.map((error) => (error as Error).message),
            [
                'The maxAge of the cookie "a" must be a whole number of seconds.',
                'The maxAge of the cookie "b" must be a whole number of seconds.',
            ],
        )
    })

    test('are a rendered error over a Node server too', async () => {
        const { kernel: instance } = kernel((route) => route.get('/bad', () => text('ok').cookie('a', 'v', { maxAge: 1.5 })))
        const server = new HttpServer(instance, { host: '127.0.0.1', port: 0, shutdownTimeoutMs: 1000 })
        const address = await server.listen()
        try {
            const response = await fetch(`http://127.0.0.1:${address.port}/bad`, { headers: { accept: 'application/json' } })
            assert.equal(response.status, 500)
            assert.deepEqual(await response.json(), { message: 'Server Error' })
        } finally {
            await server.stop()
        }
    })
})

describe('the request in the kernel', () => {
    test('each request gets its own scope, id, and deferred work after the response', async () => {
        const team = contextKey<number>('team')
        const ran: string[] = []
        const { call } = kernel((route) =>
            route.get('/', (request) => {
                context.set(team, 1)
                defer(() => void ran.push(`deferred ${scope().kind}`))
                request.onFinish(() => void ran.push('finished'))
                return json({ id: request.id, kind: scope().kind })
            }),
        )
        const [first, second] = await Promise.all([call('/'), call('/')])
        const a = (await first!.json()) as { id: string; kind: string }
        const b = (await second!.json()) as { id: string; kind: string }
        assert.notEqual(a.id, b.id)
        assert.equal(a.kind, 'request')
        await wait(5)
        assert.deepEqual(ran.sort(), ['deferred request', 'deferred request', 'finished', 'finished'])
    })

    test("the request's URL is in the scope, for code below the HTTP layer (paginators)", async () => {
        const { call } = kernel((route) =>
            route.get('/posts', (request) => json({ same: requestUrlSlot.get() === request.url, href: requestUrlSlot.get()?.href })),
        )
        const response = await call('/posts?page=2')
        assert.deepEqual(await response!.json(), { same: true, href: 'http://app.test/posts?page=2' })
        assert.equal(requestUrlSlot.get(), undefined)
    })

    test('trustHosts(): a host is that host only, *.host its subdomains only', async () => {
        const status = async (hosts: string[], host: string) => {
            const { kernel: instance } = kernel((route) => route.get('/', () => text('ok')), {
                middleware: { global: [trustHosts(hosts)], web: [], api: [] },
            })
            return (await instance.fetch(new Request('http://app.test/', { headers: { host } }))).status
        }
        for (const host of ['example.com', 'EXAMPLE.com', 'example.com:8080']) assert.equal(await status(['example.com'], host), 200, host)
        for (const host of ['a.example.com', 'evilexample.com', 'example.com.evil.com', 'example.com.']) {
            assert.equal(await status(['example.com'], host), 400, host)
        }
        for (const host of ['a.example.com', 'A.b.Example.com:443']) assert.equal(await status(['*.example.com'], host), 200, host)
        for (const host of ['example.com', 'evilexample.com', 'a.example.com.evil.com']) {
            assert.equal(await status(['*.example.com'], host), 400, host)
        }
        assert.equal(await status(['example.com', '*.example.com'], 'example.com'), 200)
        assert.equal(await status(['example.com', '*.example.com'], 'shop.example.com'), 200)
        assert.equal(await status(['[::1]'], '[::1]:3000'), 200)
        for (const pattern of ['*', '*example.com', 'a.*.com', 'example.*', '', '*.']) {
            assert.throws(() => trustHosts([pattern]), { code: 'E_INVALID_TRUSTED_HOST' }, pattern)
        }
        assert.throws(() => trustHosts(['*example.com']), {
            message:
                'trustHosts(): "*example.com" is not a host pattern. Write a host (example.com) for that host only, or *.example.com for its subdomains.',
        })
    })

    test('a Host header that is not a host is refused, and never changes the path that is routed', async () => {
        const routes = (route: Router) => {
            route.get('/public', () => text('public'))
            route.get('/admin/users', () => text('admin'))
        }
        const plain = kernel(routes)
        const guarded = kernel(routes, { middleware: { global: [trustHosts(['localhost'])], web: [], api: [] } })
        const proxied = kernel(routes, { trustedProxies: ['10.0.0.1'] })
        const hosts = [
            'localhost/admin/users?',
            'localhost/admin/users#',
            'localhost?/admin',
            'localhost#x',
            'localhost\\admin',
            'evil.com@localhost',
            'local host',
        ]
        for (const host of hosts) {
            for (const { kernel: instance } of [plain, guarded]) {
                const response = await instance.fetch(new Request('http://app.test/public', { headers: { host } }))
                assert.equal(response.status, 400, host)
                assert.notEqual(await response.text(), 'admin', host)
            }
            const forwarded = await proxied.kernel.fetch(
                new Request('http://app.test/public', { headers: { 'x-forwarded-host': host } }),
                '10.0.0.1',
            )
            assert.equal(forwarded.status, 400, `X-Forwarded-Host: ${host}`)
        }
        for (const host of ['localhost', 'localhost:8080', '127.0.0.1:3000', '[::1]:3000', 'my_service.internal']) {
            const response = await plain.kernel.fetch(new Request('http://app.test/public', { headers: { host } }))
            assert.equal(await response.text(), 'public', host)
        }
        // A forwarded host from a client that is not a trusted proxy is not read at all.
        const ignored = await plain.kernel.fetch(
            new Request('http://app.test/public', { headers: { 'x-forwarded-host': 'x/admin/users?' } }),
        )
        assert.equal(await ignored.text(), 'public')
    })

    test('the client address is the right-most X-Forwarded-For entry that is not a trusted proxy', async () => {
        const address = async (proxies: string[], peer: string, chain: string) => {
            const { kernel: instance } = kernel((route) => route.get('/', (request) => text(request.ip)), { trustedProxies: proxies })
            return (await instance.fetch(new Request('http://app.test/', { headers: { 'x-forwarded-for': chain } }), peer)).text()
        }
        // What the client wrote is to the left of what the proxies added.
        assert.equal(await address(['10.0.0.1'], '10.0.0.1', '6.6.6.6, 203.0.113.9'), '203.0.113.9')
        assert.equal(await address(['10.0.0.0/8'], '10.0.0.1', '6.6.6.6, 203.0.113.9, 10.0.0.7'), '203.0.113.9')
        assert.equal(await address(['10.0.0.1'], '::ffff:10.0.0.1', '203.0.113.9'), '203.0.113.9')
        // Trusting every address trusts the peer only: the entry it added, not one the client wrote.
        assert.equal(await address(['*'], '10.0.0.1', '6.6.6.6, 203.0.113.9'), '203.0.113.9')
        // A proxy may add a port; a value that is not an address is never the client's address.
        assert.equal(await address(['10.0.0.1'], '10.0.0.1', '203.0.113.9:4711'), '203.0.113.9')
        assert.equal(await address(['10.0.0.1'], '10.0.0.1', '[2001:db8::1]:443'), '2001:db8::1')
        assert.equal(await address(['10.0.0.1'], '10.0.0.1', 'not-an-ip<script>'), '10.0.0.1')
        assert.equal(await address(['10.0.0.0/8'], '10.0.0.1', '203.0.113.9, nonsense, 10.0.0.7'), '10.0.0.7')
        assert.equal(await address([], '198.51.100.1', '6.6.6.6'), '198.51.100.1')
    })

    test('fetch() without a peer address reads the client as 127.0.0.1, but never as a trusted proxy', async () => {
        const handler = (request: HttpRequest) => json({ ip: request.ip, url: request.url.toString(), id: request.id })
        const headers = {
            'x-forwarded-for': '203.0.113.9',
            'x-forwarded-proto': 'https',
            'x-forwarded-host': 'shop.example',
            'x-request-id': 'edge-123',
        }
        for (const proxies of [['127.0.0.1'], ['*']]) {
            const { kernel: instance } = kernel((route) => route.get('/', handler), { trustedProxies: proxies })
            const defaulted = (await (await instance.fetch(new Request('http://app.test/', { headers }))).json()) as Record<string, unknown>
            assert.equal(defaulted.ip, '127.0.0.1', proxies.join())
            assert.equal(defaulted.url, 'http://app.test/', proxies.join())
            assert.notEqual(defaulted.id, 'edge-123', proxies.join())
            // Given by the caller, the same address is a proxy like any other.
            const given = (await (await instance.fetch(new Request('http://app.test/', { headers }), '127.0.0.1')).json()) as Record<
                string,
                unknown
            >
            assert.deepEqual(given, { ip: '203.0.113.9', url: 'https://shop.example/', id: 'edge-123' }, proxies.join())
        }
    })

    test('forwarded headers are honoured only from trusted proxies', async () => {
        const handler = (request: HttpRequest) =>
            json({ ip: request.ip, url: request.url.toString(), id: request.id, secure: request.isSecure() })
        const headers = {
            'x-forwarded-for': '203.0.113.9, 10.0.0.2',
            'x-forwarded-proto': 'https',
            'x-forwarded-host': 'shop.example',
            'x-request-id': 'edge-123',
        }
        const untrusted = kernel((route) => route.get('/', handler))
        const direct = (await (
            await untrusted.kernel.fetch(new Request('http://app.test/', { headers }), '198.51.100.1')
        ).json()) as Record<string, unknown>
        assert.equal(direct.ip, '198.51.100.1')
        assert.equal(direct.url, 'http://app.test/')
        assert.notEqual(direct.id, 'edge-123')
        const trusted = kernel((route) => route.get('/', handler), { trustedProxies: ['10.0.0.0/8'] })
        const proxied = (await (await trusted.kernel.fetch(new Request('http://app.test/', { headers }), '10.0.0.5')).json()) as Record<
            string,
            unknown
        >
        assert.deepEqual(proxied, { ip: '203.0.113.9', url: 'https://shop.example/', id: 'edge-123', secure: true })
    })

    test('middleware wraps the handler in order, and group middleware applies to its group', async () => {
        const order: string[] = []
        const tag =
            (name: string): Middleware =>
            async (request, next) => {
                order.push(`${name} in`)
                const response = await next(request)
                order.push(`${name} out`)
                return response.header(`x-${name}`, '1')
            }
        const { call } = kernel((route) => route.get('/', () => (order.push('handler'), text('ok'))).middleware(tag('route')), {
            middleware: { global: [tag('global')], web: [tag('web')], api: [tag('api')] },
        })
        const response = await call('/')
        assert.deepEqual(order, ['global in', 'web in', 'route in', 'handler', 'route out', 'web out', 'global out'])
        assert.equal(response.headers.get('x-api'), null)
    })

    test('without() leaves a group middleware out for one route', async () => {
        const stamp = defineMiddleware(() => async (request, next) => (await next(request)).header('x-stamp', '1'), 'stamp')
        const { call } = kernel(
            (route) => {
                route.get('/stamped', () => text('a'))
                route.get('/plain', () => text('b')).without(stamp)
            },
            { middleware: { global: [], web: [stamp()], api: [] } },
        )
        assert.equal((await call('/stamped')).headers.get('x-stamp'), '1')
        assert.equal((await call('/plain')).headers.get('x-stamp'), null)
    })

    test('built-in middleware: security headers and CORS', async () => {
        const { call } = kernel((route) => route.get('/api/posts', () => json([])), {
            middleware: { global: [securityHeaders(), cors()], web: [], api: [] },
        })
        const response = await call('/api/posts', { headers: { origin: 'https://other.test' } })
        assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
        assert.equal(response.headers.get('access-control-allow-origin'), '*')
        const preflight = await call('/api/posts', {
            method: 'OPTIONS',
            headers: { origin: 'https://other.test', 'access-control-request-method': 'POST' },
        })
        assert.equal(preflight.status, 204)
        assert.match(preflight.headers.get('access-control-allow-methods') ?? '', /POST/)
    })

    test('cors() with a list of origins answers those origins only', async () => {
        const { call } = kernel((route) => route.get('/api/posts', () => json([])), {
            middleware: { global: [cors({ origins: ['https://good.test'], credentials: true })], web: [], api: [] },
        })
        const good = await call('/api/posts', { headers: { origin: 'https://good.test' } })
        assert.equal(good.headers.get('access-control-allow-origin'), 'https://good.test')
        assert.equal(good.headers.get('access-control-allow-credentials'), 'true')
        for (const origin of ['https://evil.test', 'null', 'https://good.test.evil.test', 'http://good.test']) {
            const refused = await call('/api/posts', { headers: { origin } })
            assert.equal(refused.headers.get('access-control-allow-origin'), null, origin)
            assert.equal(refused.headers.get('access-control-allow-credentials'), null, origin)
            const preflight = await call('/api/posts', {
                method: 'OPTIONS',
                headers: { origin, 'access-control-request-method': 'DELETE' },
            })
            assert.equal(preflight.headers.get('access-control-allow-origin'), null, origin)
        }
    })

    test('cors() refuses credentials for any origin: they need a list', () => {
        for (const options of [{ credentials: true }, { origins: ['https://good.test', '*'], credentials: true }]) {
            assert.throws(() => cors(options), { code: 'E_CORS_CREDENTIALS_FOR_ANY_ORIGIN' })
        }
        assert.throws(() => cors({ credentials: true }), {
            message:
                "cors(): credentials: true needs the list of origins that may read responses made with the visitor's cookies; with `*`, any site could. Name them: cors({ origins: ['https://app.example.com'], credentials: true }).",
        })
        cors({ origins: ['https://good.test'], credentials: true })
        cors({ credentials: false })
    })

    test('cors() with a list sends Vary: Origin on every answer, added to the Vary the response has', async () => {
        const { call } = kernel(
            (route) => {
                route.get('/api/posts', () => json([]).header('vary', 'Accept-Language'))
                route.get('/api/plain', () => json([]))
            },
            { middleware: { global: [cors({ origins: ['https://good.test'] })], web: [], api: [] } },
        )
        // Allowed, refused, and without an Origin: each answer depends on the Origin header, so a cache must keep them apart.
        for (const headers of [{ origin: 'https://good.test' }, { origin: 'https://evil.test' }, {} as Record<string, string>]) {
            assert.equal((await call('/api/posts', { headers })).headers.get('vary'), 'Accept-Language, Origin', JSON.stringify(headers))
            assert.equal((await call('/api/plain', { headers })).headers.get('vary'), 'Origin', JSON.stringify(headers))
        }
        const refused = await call('/api/posts', {
            method: 'OPTIONS',
            headers: { origin: 'https://evil.test', 'access-control-request-method': 'DELETE' },
        })
        assert.equal(refused.headers.get('vary'), 'Origin')
        // `*` answers every origin alike: nothing varies.
        const open = kernel((route) => route.get('/api/posts', () => json([]).header('vary', 'Accept-Language')), {
            middleware: { global: [cors()], web: [], api: [] },
        })
        const any = await open.call('/api/posts', { headers: { origin: 'https://other.test' } })
        assert.equal(any.headers.get('access-control-allow-origin'), '*')
        assert.equal(any.headers.get('vary'), 'Accept-Language')
    })

    test('redirects stay on the site unless asked; streams and events are written as they come', async () => {
        const { call } = kernel((route) => {
            route.get('/out', () => redirect('https://evil.example/'))
            route.get('/away', () => redirect.away('https://partner.example/'))
            route.get('/stream', () =>
                stream(async (write) => {
                    await write('a')
                    await write('b')
                }),
            )
            route.get('/events', () =>
                events(
                    (async function* () {
                        yield { data: { n: 1 }, event: 'tick', id: '1' }
                    })(),
                ),
            )
        })
        assert.equal((await call('/out')).status, 500)
        assert.equal((await call('/away', { redirect: 'manual' })).headers.get('location'), 'https://partner.example/')
        assert.equal(await (await call('/stream')).text(), 'ab')
        assert.equal(await (await call('/events')).text(), 'id: 1\nevent: tick\ndata: {"n":1}\n\n')
    })

    test('redirect() judges a target the way a browser resolves it', async () => {
        const { call, reported } = kernel((route) => route.get('/pages/go', (request) => redirect(request.url.searchParams.get('to')!)))
        const go = (to: string) => call(`/pages/go?to=${encodeURIComponent(to)}`, { redirect: 'manual' })
        // A browser reads `\` as `/`, drops tabs and line breaks anywhere and spaces in front: each of these is evil.com.
        const elsewhere = ['/\\evil.com', '\\\\evil.com', '/\t/evil.com', ' //evil.com', '/\n/evil.com', '\t//evil.com', '//evil.com']
        for (const to of [
            ...elsewhere,
            'https:evil.com',
            'https://evil.com/',
            'javascript:alert(1)',
            'data:text/html,x',
            'http://app.test:81/',
        ]) {
            const response = await go(to)
            assert.equal(response.status, 500, JSON.stringify(to))
            assert.equal(response.headers.get('location'), null)
        }
        assert.ok(reported.every((error) => error instanceof MimarError && error.code === 'E_EXTERNAL_REDIRECT'))
        // What is sent is the resolved target on this site, never the caller's text.
        const sent = async (to: string) => (await go(to)).headers.get('location')
        assert.equal(await sent('/dashboard?tab=1#top'), '/dashboard?tab=1#top')
        assert.equal(await sent('/.//evil.com'), '/evil.com')
        assert.equal(await sent('/a\tb'), '/ab')
        assert.equal(await sent('next'), '/pages/next')
        assert.equal(await sent('http://app.test/home'), '/home')
        assert.equal(await sent('https://app.test/secure'), 'https://app.test/secure')
        for (const to of ['/.//evil.com', '/a\tb', 'next']) assert.ok(staysOnSite(await sent(to)), to)
    })

    test('back() passes over a Referer that would leave the site, instead of failing', async () => {
        const { call } = kernel((route) => route.get('/back', () => back('/home')))
        const from = async (referer: string) => (await call('/back', { headers: { referer }, redirect: 'manual' })).headers.get('location')
        assert.equal(await from('http://app.test/posts?page=2'), '/posts?page=2')
        assert.equal(await from('http://app.test//evil.com/x'), '/home')
        assert.equal(await from('http://evil.com/x'), '/home')
    })

    test('maintenance mode lets in only browsers that visited the secret, for this time down', async () => {
        const mode = new MaintenanceMode(join(folder, 'down'))
        const { call, container } = kernel((route) => route.get('/', () => text('home')), {
            middleware: { global: [maintenance({ mode })], web: [], api: [] },
        })
        const encrypter = new Encrypter(randomBytes(32))
        container.instance(Encrypter, encrypter)
        const visit = (path: string, cookie?: string) => call(path, { redirect: 'manual', headers: cookie ? { cookie } : {} })
        try {
            mode.activate({ time: 1, secret: 'let-me-in', retry: 60 })
            assert.equal((await visit('/')).status, 503)
            assert.equal((await visit('/let-me-i')).status, 503)
            const entry = await visit('/let-me-in')
            assert.equal(entry.status, 302)
            const cookie = entry.headers.getSetCookie()[0]!.split(';')[0]!
            assert.match(cookie, /^mimar_maintenance=/)
            assert.equal((await visit('/', cookie)).status, 200)
            // made up, or made for another secret
            assert.equal((await visit('/', 'mimar_maintenance=let-me-in')).status, 503)
            const other = encrypter.forPurpose('maintenance').sign('1:another-secret')
            assert.equal((await visit('/', `mimar_maintenance=${other}`)).status, 503)
            // down again, with the same secret: the cookie of the last time does not let the browser in
            mode.activate({ time: 2, secret: 'let-me-in', retry: 60 })
            assert.equal((await visit('/', cookie)).status, 503)
            // an empty secret is no secret: the home page is not a way in
            mode.activate({ time: 3, secret: '', retry: null })
            const home = await visit('/')
            assert.equal(home.status, 503)
            assert.deepEqual(home.headers.getSetCookie(), [])
        } finally {
            mode.deactivate()
        }
    })

    test('method spoofing turns a POST into PUT, PATCH or DELETE, and nothing else', async () => {
        const { call } = kernel(
            (route) => {
                for (const method of ['get', 'post', 'put', 'patch', 'delete'] as const) route[method]('/photos/7', () => text(method))
            },
            { middleware: { global: [spoofMethod()], web: [], api: [] } },
        )
        const send = async (method: string, path: string, headers: Record<string, string> = {}, body?: string) =>
            (await call(path, { method, headers, ...(body === undefined ? {} : { body }) })).text()
        const form = { 'content-type': 'application/x-www-form-urlencoded' }
        assert.equal(await send('POST', '/photos/7', form, '_method=PUT'), 'put')
        assert.equal(await send('POST', '/photos/7', form, '_method=patch'), 'patch')
        assert.equal(await send('POST', '/photos/7?_method=DELETE'), 'delete')
        for (const wanted of ['GET', 'HEAD', 'OPTIONS', 'TRACE', 'POST', 'CONNECT']) {
            assert.equal(await send('POST', '/photos/7', form, `_method=${wanted}`), 'post', wanted)
        }
        // Only a POST changes, only from the query or an urlencoded body.
        assert.equal(await send('GET', '/photos/7?_method=DELETE'), 'get')
        assert.equal(await send('PUT', '/photos/7?_method=DELETE'), 'put')
        assert.equal(await send('POST', '/photos/7', { 'content-type': 'application/json' }, '{"_method":"DELETE"}'), 'post')
        assert.equal(await send('POST', '/photos/7', { 'x-http-method-override': 'DELETE' }), 'post')
        assert.equal(
            await send('POST', '/photos/7', { 'content-type': 'text/plain; x=application/x-www-form-urlencoded' }, '_method=DELETE'),
            'post',
        )
        const get = new HttpRequest({
            method: 'GET',
            url: new URL('http://app.test/'),
            headers: new Headers(),
            ip: '127.0.0.1',
            id: 'x',
            signal: new AbortController().signal,
            body: null,
            raw: null,
        })
        assert.throws(() => HttpRequest.overrideMethod(get, 'DELETE'), { code: 'E_METHOD_OVERRIDE' })
    })
})

describe('the server', () => {
    async function serve(routes: (route: Router) => void, shutdownTimeoutMs = 1000) {
        const { kernel: instance } = kernel(routes)
        const server = new HttpServer(instance, { host: '127.0.0.1', port: 0, shutdownTimeoutMs, headersTimeoutMs: 200 })
        const address = await server.listen()
        return { server, port: address.port, kernel: instance }
    }

    function get(port: number, path: string): Promise<{ status: number; body: string }> {
        return new Promise((resolve, reject) => {
            httpRequest({ host: '127.0.0.1', port, path, agent: false }, (response) => {
                let body = ''
                response.on('data', (chunk) => (body += chunk))
                response.on('end', () => resolve({ status: response.statusCode ?? 0, body }))
            })
                .on('error', reject)
                .end()
        })
    }

    test('a stop under load finishes every accepted request', async () => {
        const {
            server,
            port,
            kernel: instance,
        } = await serve((route) =>
            route.get('/work', async () => {
                await wait(50)
                return text('done')
            }),
        )
        const requests = Array.from({ length: 20 }, () => get(port, '/work'))
        // The guarantee is for requests the server has accepted; wait until all twenty are being handled.
        for (let waited = 0; instance.inFlight < 20 && waited < 2000; waited += 5) await wait(5)
        assert.equal(instance.inFlight, 20)
        await server.stop()
        const results = await Promise.all(requests)
        assert.ok(results.every((result) => result.status === 200 && result.body === 'done'))
        assert.equal(server.listening, false)
    })

    test('requests still running after the shutdown timeout are cut off', async () => {
        const { server, port } = await serve(
            (route) =>
                route.get('/forever', async () => {
                    await wait(5000)
                    return text('late')
                }),
            100,
        )
        const pending = get(port, '/forever').catch((error: Error) => ({ status: -1, body: error.message }))
        await wait(10)
        const started = performance.now()
        await server.stop()
        assert.ok(performance.now() - started < 1000)
        assert.notEqual((await pending).status, 200)
    })

    test('the 503 for a request cut off at shutdown carries the fixed security headers', async () => {
        const {
            server,
            port,
            kernel: instance,
        } = await serve(
            (route) =>
                // Runs until its client is gone.
                route.get(
                    '/forever',
                    (request) => new Promise((resolve) => request.signal.addEventListener('abort', () => resolve(text('late')))),
                ),
            100,
        )
        const reply = new Promise<string>((resolve) => {
            const socket = connect(port, '127.0.0.1', () => socket.write('GET /forever HTTP/1.1\r\nHost: app.test\r\n\r\n'))
            let received = ''
            socket.on('data', (chunk) => (received += chunk))
            socket.on('close', () => resolve(received))
        })
        for (let waited = 0; instance.inFlight < 1 && waited < 2000; waited += 5) await wait(5)
        assert.equal(instance.inFlight, 1)
        await server.stop()
        const answer = await reply
        assert.match(answer, /^HTTP\/1\.1 503 Service Unavailable\r\n/)
        assert.match(answer, /\r\nx-content-type-options: nosniff\r\n/)
        assert.match(answer, /\r\nreferrer-policy: strict-origin-when-cross-origin\r\n/)
        assert.match(answer, /\r\nx-frame-options: SAMEORIGIN\r\n/)
    })

    /**
     * Sends `head`, then `chunk` every `every` ms, until the server closes the connection or three seconds pass: what the
     * server answered, and after how many milliseconds it answered and closed the connection (null if it did not).
     * `stubborn` goes on sending after the server has said it is done (a client that ignores its end of the connection).
     */
    function flood(
        port: number,
        head: string,
        chunk: string,
        every = 1,
        stubborn = false,
    ): Promise<{ reply: string; answeredAfter: number | null; closedAfter: number | null }> {
        return new Promise((resolve) => {
            const started = performance.now()
            let reply = ''
            let answeredAfter: number | null = null
            let sending: ReturnType<typeof setInterval> | undefined
            const socket = connect({ port, host: '127.0.0.1', allowHalfOpen: stubborn }, () => {
                socket.write(head)
                sending = setInterval(() => socket.writable && socket.write(chunk), every)
            })
            const finish = (closedAfter: number | null) => {
                clearInterval(sending)
                clearTimeout(giveUp)
                socket.destroy()
                resolve({ reply, answeredAfter, closedAfter })
            }
            const giveUp = setTimeout(() => finish(null), 3000)
            socket.on('data', (data) => {
                reply += data
                answeredAfter ??= performance.now() - started
            })
            // a server that stops reading may reset the connection
            socket.on('error', () => {})
            socket.on('close', () => finish(performance.now() - started))
        })
    }

    test('a refused body is not read to its end: the answer comes at once and the connection closes', async () => {
        const { server, port } = await serve((route) => {
            route.post('/upload', () => text('ok')).limits({ body: '1kb' })
            route.post('/slow', () => text('ok')).timeout('100ms')
        })
        const json = 'Content-Type: application/json\r\n'
        try {
            const cases = [
                // over the limit as it streams in, and the client keeps sending
                ['/upload', `${json}Transfer-Encoding: chunked`, `400\r\n${'x'.repeat(1024)}\r\n`, 1, 413],
                // over the limit by its Content-Length
                ['/upload', `${json}Content-Length: 100000000`, 'x'.repeat(1024), 1, 413],
                // too slow for the route's timeout
                ['/slow', `${json}Content-Length: 100000`, ' ', 20, 503],
            ] as const
            for (const [path, headers, chunk, every, status] of cases) {
                const { reply, answeredAfter, closedAfter } = await flood(
                    port,
                    `POST ${path} HTTP/1.1\r\nHost: x\r\n${headers}\r\n\r\n`,
                    chunk,
                    every,
                )
                assert.match(reply, new RegExp(`^HTTP/1\\.1 ${status} `), headers)
                assert.match(reply, /\r\nconnection: close\r\n/i, headers)
                assert.ok(answeredAfter !== null && answeredAfter < 1000, `${headers}: answered after ${answeredAfter} ms`)
                assert.ok(closedAfter !== null && closedAfter < 1000, `${headers}: closed after ${closedAfter} ms`)
            }
            // A client that goes on sending after the answer is cut off within a second or so: what it sends meanwhile is
            // dropped, so that it can read the answer before the connection is reset.
            const stubborn = await flood(
                port,
                `POST /upload HTTP/1.1\r\nHost: x\r\n${json}Content-Length: 100000000\r\n\r\n`,
                'x'.repeat(1024),
                1,
                true,
            )
            assert.match(stubborn.reply, /^HTTP\/1\.1 413 /)
            assert.ok(stubborn.closedAfter !== null && stubborn.closedAfter < 2000, `closed after ${stubborn.closedAfter} ms`)
            // A client busy sending reads the answer late, and still gets all of it: the connection is not reset under it.
            const late = await new Promise<string>((resolve) => {
                let reply = ''
                let sending: ReturnType<typeof setInterval> | undefined
                const socket = connect({ port, host: '127.0.0.1', allowHalfOpen: true }, () => {
                    socket.pause()
                    socket.write(`POST /upload HTTP/1.1\r\nHost: x\r\n${json}Content-Length: 100000000\r\n\r\n`)
                    sending = setInterval(() => socket.writable && socket.write('x'.repeat(1024)), 1)
                    setTimeout(() => socket.resume(), 300)
                })
                const done = () => {
                    clearInterval(sending)
                    socket.destroy()
                    resolve(reply)
                }
                socket.on('data', (data) => {
                    reply += data
                    const length = /content-length: (\d+)/i.exec(reply)?.[1]
                    if (length !== undefined && reply.length >= reply.indexOf('\r\n\r\n') + 4 + Number(length)) done()
                })
                socket.on('error', done)
                socket.on('close', done)
            })
            assert.match(late, /^HTTP\/1\.1 413 [\s\S]*<\/html>\n$/)
            // A body that arrived in full keeps the connection open, even when it is refused.
            const reply = await new Promise<string>((resolve) => {
                const socket = connect(port, '127.0.0.1', () =>
                    socket.write(`POST /upload HTTP/1.1\r\nHost: x\r\n${json}Content-Length: 3\r\n\r\n{"a`),
                )
                socket.on('data', (data) => {
                    resolve(String(data))
                    socket.destroy()
                })
            })
            assert.match(reply, /^HTTP\/1\.1 400 /)
            assert.doesNotMatch(reply, /\r\nconnection: close\r\n/i)
        } finally {
            await server.stop()
        }
    })

    /**
     * Opens a connection that stays open for writing after the server ends its side, sends `writes` (each after waiting
     * its milliseconds), and gives what the server sent back by the time it closed, or after `within` milliseconds.
     */
    function converse(port: number, writes: readonly (readonly [number, string])[], within = 1500): Promise<string> {
        return new Promise((resolve) => {
            let reply = ''
            const socket = connect({ port, host: '127.0.0.1', allowHalfOpen: true }, async () => {
                for (const [delay, data] of writes) {
                    await wait(delay)
                    if (socket.destroyed) return
                    socket.write(data)
                }
            })
            const done = () => {
                clearTimeout(giveUp)
                socket.destroy()
                resolve(reply)
            }
            const giveUp = setTimeout(done, within)
            socket.on('data', (data) => (reply += data))
            socket.on('error', () => {})
            socket.on('close', done)
        })
    }

    test('after an answer that closes the connection, nothing more the client sends on it is handled', async () => {
        const ran: string[] = []
        const { server, port } = await serve((route) => {
            route.post('/small', async (request) => text(String((await request.bytes()).length))).limits({ body: '1kb' })
            route.get('/next', () => {
                ran.push('next')
                return text('next')
            })
        })
        const next = 'GET /next HTTP/1.1\r\nHost: x\r\n\r\n'
        const small = 'POST /small HTTP/1.1\r\nHost: x\r\n'
        try {
            // the body is over the limit by its Content-Length: refused before its second half and the next request
            const declared = await converse(port, [
                [0, `${small}Content-Length: 2000\r\n\r\n${'x'.repeat(1000)}`],
                [300, `${'x'.repeat(1000)}${next}`],
            ])
            assert.match(declared, /^HTTP\/1\.1 413 /)
            assert.match(declared, /\r\nconnection: close\r\n/i)
            assert.equal(declared.match(/HTTP\/1\.1 /g)?.length, 1)
            // a chunked body over the limit as it arrives, ended after the answer, then the next request
            const chunked = await converse(port, [
                [0, `${small}Transfer-Encoding: chunked\r\n\r\n7d0\r\n${'x'.repeat(2000)}\r\n`],
                [300, `0\r\n\r\n${next}`],
            ])
            assert.match(chunked, /^HTTP\/1\.1 413 /)
            assert.equal(chunked.match(/HTTP\/1\.1 /g)?.length, 1)
            assert.deepEqual(ran, [])
            // a body that arrived in full, refused, with the next request in the same write: both are answered
            const whole = await converse(port, [[0, `${small}Content-Length: 2000\r\n\r\n${'x'.repeat(2000)}${next}`]], 500)
            assert.match(whole, /^HTTP\/1\.1 413 /)
            assert.doesNotMatch(whole, /\r\nconnection: close\r\n/i)
            assert.match(whole, /HTTP\/1\.1 200 [\s\S]*\r\n\r\nnext$/)
            assert.deepEqual(ran, ['next'])
        } finally {
            await server.stop()
        }
    })

    test('a text body is sent with the length of its bytes', async () => {
        const { server, port } = await serve((route) => route.get('/', () => text('مرحبا ✓')))
        try {
            const reply = await new Promise<{ length: string | undefined; body: string }>((resolve, reject) => {
                httpRequest({ host: '127.0.0.1', port, path: '/', agent: false }, (response) => {
                    let body = ''
                    response.setEncoding('utf8')
                    response.on('data', (chunk) => (body += chunk))
                    response.on('end', () => resolve({ length: response.headers['content-length'], body }))
                })
                    .on('error', reject)
                    .end()
            })
            assert.equal(reply.body, 'مرحبا ✓')
            assert.equal(reply.length, String(Buffer.byteLength('مرحبا ✓')))
        } finally {
            await server.stop()
        }
    })

    test('a client that never finishes its headers is disconnected, and oversized headers are refused', async () => {
        const { server, port } = await serve((route) => route.get('/', () => text('ok')))
        try {
            const slow = connect(port, '127.0.0.1')
            slow.write('GET / HTTP/1.1\r\nHost: x\r\n')
            slow.resume() // read what the server sends, so its closing the connection is seen
            const closed = await Promise.race([
                new Promise<boolean>((resolve) => slow.on('close', () => resolve(true))),
                wait(2000).then(() => false),
            ])
            assert.equal(closed, true)
            const big = connect(port, '127.0.0.1')
            let reply = ''
            big.on('data', (chunk) => (reply += chunk))
            big.write(`GET / HTTP/1.1\r\nHost: x\r\nX-Big: ${'a'.repeat(20_000)}\r\n\r\n`)
            await new Promise((resolve) => big.on('close', resolve))
            assert.match(reply, /^HTTP\/1\.1 431|^HTTP\/1\.1 400/)
        } finally {
            await server.stop()
        }
    })

    test("Node's own answer to a malformed request carries the fixed security headers", async () => {
        const { server, port } = await serve((route) => route.get('/', () => text('ok')))
        try {
            const reply = await new Promise<string>((resolve) => {
                const socket = connect(port, '127.0.0.1', () => socket.write('NOT A REQUEST\r\n\r\n'))
                let text = ''
                socket.on('data', (chunk) => (text += chunk))
                socket.on('close', () => resolve(text))
            })
            assert.match(reply, /^HTTP\/1\.1 400/)
            assert.match(reply, /\r\nx-content-type-options: nosniff\r\n/)
            assert.match(reply, /\r\nreferrer-policy: strict-origin-when-cross-origin\r\n/)
            assert.match(reply, /\r\nx-frame-options: SAMEORIGIN\r\n/)
        } finally {
            await server.stop()
        }
    })

    test('as sent on the wire, a Host header cannot replace the path, nor a path send a redirect elsewhere', async () => {
        const { server, port } = await serve((route) => {
            route.get('/public', () => text('public'))
            route.get('/admin/users', () => text('admin'))
        })
        const send = (head: string) =>
            new Promise<string>((resolve) => {
                const socket = connect(port, '127.0.0.1', () => socket.write(`${head}\r\nConnection: close\r\n\r\n`))
                let reply = ''
                socket.on('data', (chunk) => (reply += chunk))
                socket.on('close', () => resolve(reply))
            })
        try {
            for (const host of ['localhost/admin/users?', 'localhost/admin/users#', 'localhost\\admin/users?']) {
                const reply = await send(`GET /public HTTP/1.1\r\nHost: ${host}`)
                assert.match(reply, /^HTTP\/1\.1 400/, host)
                assert.ok(!reply.endsWith('admin'), host)
            }
            for (const target of ['//evil.com/', '/\\evil.com/', '/\\/evil.com/']) {
                const reply = await send(`GET ${target} HTTP/1.1\r\nHost: app.test`)
                assert.match(reply, /^HTTP\/1\.1 308/, target)
                const location = /\r\nlocation: ([^\r]*)/i.exec(reply)?.[1] ?? null
                assert.ok(staysOnSite(location), `${target} redirected to ${location}`)
            }
        } finally {
            await server.stop()
        }
    })
})
