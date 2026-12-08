// Fuzz tests for paths: route definitions, request paths matched against a route table, and public files served by
// the kernel. Whatever the path, matching never throws, a public file is never read from outside the public folder,
// and a request never ends in a 500.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { Container } from '../../src/container/index.ts'
import { MimarError } from '../../src/errors/index.ts'
import { HttpKernel } from '../../src/http/kernel.ts'
import type { HttpRequest } from '../../src/http/request.ts'
import { json } from '../../src/http/response.ts'
import { normalizePath, parsePath } from '../../src/routing/paths.ts'
import { type Router, RouterRecorder } from '../../src/routing/router.ts'
import { RouteTable } from '../../src/routing/table.ts'
import { systemClock } from '../../src/support/index.ts'
import { forAll, hostile, type Random } from '../fixtures/fuzz.ts'

/** A path of a few segments, each made of hostile pieces. */
function requestPath(random: Random): string {
    const segments = Array.from({ length: random.int(6) }, () => random.string(hostile, 8))
    return `/${segments.join(random.chance(0.1) ? '//' : '/')}${random.chance(0.1) ? '/' : ''}`
}

function routes(route: Router) {
    route.get('/', () => json({ home: true }))
    route.get('/posts/{post}', (request: HttpRequest<{ post: string }>) => json({ post: request.param('post') }))
    route.get('/posts/{post}/comments/{comment?}', (request: HttpRequest<{ post: string; comment?: string }>) =>
        json({ post: request.param('post') }),
    )
    route.get('/files/{path...}', (request: HttpRequest<{ path: string }>) => json({ path: request.param('path') }))
    route.post('/posts', () => json({}, 201))
}

function table(): RouteTable {
    const recorder = new RouterRecorder('web', '')
    routes(recorder)
    return new RouteTable(recorder.definitions, recorder.fallbackDefinition)
}

describe('route paths', () => {
    test('normalizing a path is idempotent and leaves no empty segments', async () => {
        await forAll(requestPath, (path) => {
            const once = normalizePath(path)
            assert.equal(normalizePath(once), once)
            assert.ok(once === '/' || (!once.includes('//') && !once.endsWith('/')))
            assert.ok(once.startsWith('/'))
        })
    })

    test('a route definition parses or is refused with E_INVALID_ROUTE_PATH', async () => {
        const pieces = [...hostile, '{post}', '{page?}', '{path...}', '{', '}', '{a}{b}', '{1x}', '/']
        await forAll(
            (random) => random.string(pieces, 12),
            (path) => {
                try {
                    const segments = parsePath(path)
                    assert.ok(Array.isArray(segments))
                } catch (error) {
                    assert.ok(error instanceof MimarError, `threw ${String(error)}`)
                    assert.equal(error.code, 'E_INVALID_ROUTE_PATH')
                }
            },
        )
    })

    test('matching any request path never throws, and parameters are strings', async () => {
        const routeTable = table()
        await forAll(requestPath, (path) => {
            for (const method of ['GET', 'POST', 'DELETE'] as const) {
                const result = routeTable.match(method, path, 'app.test')
                if (result.kind === 'found') for (const value of Object.values(result.params)) assert.equal(typeof value, 'string')
            }
        })
    })
})

describe('requests through the kernel', () => {
    const base = mkdtempSync(join(tmpdir(), 'mimar-fuzz-paths-'))
    const publicDirectory = join(base, 'public')
    mkdirSync(join(publicDirectory, 'css'), { recursive: true })
    writeFileSync(join(publicDirectory, 'css', 'app.css'), 'public')
    writeFileSync(join(base, 'secret.txt'), 'the content of a file outside the public folder')
    after(() => rmSync(base, { recursive: true, force: true }))

    test('no path reads a file outside the public folder or ends in a 500', async () => {
        const reported: unknown[] = []
        const container = new Container()
        const kernel = new HttpKernel({
            app: {
                clock: systemClock,
                environment: 'testing',
                timeZone: 'UTC',
                resolve: container.resolve.bind(container),
                report: (error: unknown) => void reported.push(error),
            },
            matcher: table(),
            middleware: { global: [], web: [], api: [] },
            errors: { render: async () => null, report: (error) => void reported.push(error), debug: false },
            trustedProxies: [],
            appUrl: 'http://localhost:8000',
            publicDirectory,
        })
        // The folder is served at all, so the inputs below are tried against a kernel that does serve files.
        assert.equal(await (await kernel.fetch(new Request('http://app.test/css/app.css'))).text(), 'public')
        const traversal = ['..', '%2e%2e', '%2E%2E', '.%2e', '%2e.', '..%2F', '..%5C', '..\\', 'secret.txt', 'css', 'app.css']
        await forAll(
            (random) => {
                const pieces = Array.from({ length: random.int(5) }, () =>
                    random.chance(0.6) ? random.pick(traversal) : random.string(hostile, 6),
                )
                const start = random.pick(['', '/css', '/css/app.css', '/files', '/posts'])
                return `${start}/${pieces.join(random.pick(['/', '%2F', '%5C', '\\', '//']))}`
            },
            async (path) => {
                let request: Request
                try {
                    request = new Request(`http://app.test${path}`)
                } catch {
                    return // not a URL a client could send
                }
                const response = await kernel.fetch(request)
                assert.notEqual(response.status, 500, `500 for ${request.url}`)
                const body = await response.text()
                assert.ok(!body.includes('outside the public folder'), `${request.url} answered with the file outside the public folder`)
                assert.deepEqual(reported, [])
            },
        )
    })
})
