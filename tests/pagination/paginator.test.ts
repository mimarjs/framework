// The paginators without a database: their fields and JSON, Laravel's window of page links, the links' query strings,
// map(), where the page comes from, and signed cursors.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { describe, test } from 'node:test'
import { Encrypter } from '../../src/crypt/crypt.ts'
import { toWire } from '../../src/http/wire.ts'
import {
    CursorPaginator,
    cursorContext,
    decodeCursor,
    encodeCursor,
    InvalidPageError,
    Paginator,
    pageContext,
    SimplePaginator,
} from '../../src/pagination/index.ts'
import { openScope, requestUrlSlot, type ScopeApplication } from '../../src/scope/index.ts'
import { TestClock } from '../../src/time/index.ts'

function application(encrypter = new Encrypter(randomBytes(32))): ScopeApplication {
    return {
        environment: 'testing',
        clock: new TestClock(),
        timeZone: 'UTC',
        resolve: <T>(key: unknown) => {
            if (key === Encrypter) return encrypter as T
            throw new Error('not bound')
        },
        report: (error) => {
            throw error
        },
    }
}

async function inScope<T>(work: () => T, app = application()): Promise<T> {
    const handle = openScope(app, 'test')
    try {
        return await handle.run(async () => work())
    } finally {
        await handle.finish()
    }
}

const rows = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => ({ id: from + index }))

/** The labels of `links`, the active one in brackets. */
const labels = (paginator: { links: readonly { label: string; active: boolean }[] }) =>
    paginator.links.map((link) => (link.active ? `[${link.label}]` : link.label)).join(' ')

describe('Paginator', () => {
    test('has the fields of its JSON, camelCase, and the links of a short list', () => {
        const page = new Paginator({ data: rows(6, 10), total: 23, perPage: 5, currentPage: 2, path: '/posts' })
        assert.deepEqual(Object.keys(page.toJSON()), [
            'data',
            'currentPage',
            'perPage',
            'total',
            'lastPage',
            'from',
            'to',
            'path',
            'firstPageUrl',
            'lastPageUrl',
            'nextPageUrl',
            'prevPageUrl',
            'links',
        ])
        assert.equal(page.lastPage, 5)
        assert.equal(page.from, 6)
        assert.equal(page.to, 10)
        assert.equal(page.firstPageUrl, '/posts?page=1')
        assert.equal(page.lastPageUrl, '/posts?page=5')
        assert.equal(page.prevPageUrl, '/posts?page=1')
        assert.equal(page.nextPageUrl, '/posts?page=3')
        assert.equal(labels(page), '« Previous 1 [2] 3 4 5 Next »')
        assert.deepEqual(page.links[0], { url: '/posts?page=1', label: '« Previous', page: 1, active: false })
        assert.deepEqual(page.links.at(-1), { url: '/posts?page=3', label: 'Next »', page: 3, active: false })
        assert.ok(page.hasPages() && page.hasMorePages() && !page.onFirstPage() && !page.onLastPage())
        assert.deepEqual([...page], rows(6, 10))
    })

    test('the first and last pages have no previous and next link', () => {
        const first = new Paginator({ data: rows(1, 5), total: 7, perPage: 5, currentPage: 1, path: '/posts' })
        assert.equal(first.prevPageUrl, null)
        assert.deepEqual(first.links[0], { url: null, label: '« Previous', page: null, active: false })
        const last = new Paginator({ data: rows(6, 7), total: 7, perPage: 5, currentPage: 2, path: '/posts' })
        assert.equal(last.nextPageUrl, null)
        assert.equal(last.to, 7)
        assert.deepEqual(last.links.at(-1), { url: null, label: 'Next »', page: null, active: false })
    })

    test('an empty page, and a page past the last, have no from and to', () => {
        const empty = new Paginator({ data: [], total: 0, perPage: 15, currentPage: 1, path: '/posts' })
        assert.equal(empty.lastPage, 1)
        assert.equal(empty.from, null)
        assert.equal(empty.to, null)
        assert.ok(empty.isEmpty() && !empty.hasPages())
        assert.equal(labels(empty), '« Previous [1] Next »')
        const past = new Paginator({ data: [], total: 7, perPage: 5, currentPage: 9, path: '/posts' })
        assert.equal(past.from, null)
        assert.equal(past.nextPageUrl, null)
        assert.equal(past.prevPageUrl, '/posts?page=8')
    })

    test("links follow Laravel's window: the ends, three pages each side of the current one, and gaps", () => {
        const at = (current: number) => labels(new Paginator({ data: [], total: 200, perPage: 10, currentPage: current, path: '/' }))
        assert.equal(at(1), '« Previous [1] 2 3 4 5 6 7 8 9 10 ... 19 20 Next »')
        assert.equal(at(7), '« Previous 1 2 3 4 5 6 [7] 8 9 10 ... 19 20 Next »')
        assert.equal(at(10), '« Previous 1 2 ... 7 8 9 [10] 11 12 13 ... 19 20 Next »')
        assert.equal(at(14), '« Previous 1 2 ... 11 12 13 [14] 15 16 17 18 19 20 Next »')
        assert.equal(at(20), '« Previous 1 2 ... 11 12 13 14 15 16 17 18 19 [20] Next »')
        // Fewer than 14 pages: every page.
        const thirteen = new Paginator({ data: [], total: 130, perPage: 10, currentPage: 7, path: '/' })
        assert.equal(labels(thirteen), '« Previous 1 2 3 4 5 6 [7] 8 9 10 11 12 13 Next »')
        const gap = new Paginator({ data: [], total: 200, perPage: 10, currentPage: 10, path: '/' }).links[3]
        assert.deepEqual(gap, { url: null, label: '...', page: null, active: false })
    })

    test("links carry the query's parameters, then the page, under its own name", () => {
        const page = new Paginator({
            data: [],
            total: 50,
            perPage: 10,
            currentPage: 2,
            path: '/search',
            pageName: 'p',
            query: { q: 'tea & cake', tags: ['a', 'b'], open: true, closed: false, none: null, skipped: undefined, p: 9 },
        })
        assert.equal(page.nextPageUrl, '/search?q=tea+%26+cake&tags%5B%5D=a&tags%5B%5D=b&open=1&closed=0&p=3')
        assert.equal(page.url(0), '/search?q=tea+%26+cake&tags%5B%5D=a&tags%5B%5D=b&open=1&closed=0&p=1')
        const withQuery = new Paginator({ data: [], total: 50, perPage: 10, currentPage: 1, path: '/search?sort=new' })
        assert.equal(withQuery.nextPageUrl, '/search?sort=new&page=2')
    })

    test('map() changes the rows and keeps the rest', () => {
        const page = new Paginator({ data: rows(1, 3), total: 9, perPage: 3, currentPage: 1, path: '/posts', query: { q: 'x' } })
        const mapped = page.map((row, index) => `#${row.id}:${index}`)
        assert.deepEqual(mapped.data, ['#1:0', '#2:1', '#3:2'])
        assert.deepEqual({ ...mapped.toJSON(), data: [] }, { ...page.toJSON(), data: [] })
        assert.equal(mapped.nextPageUrl, '/posts?q=x&page=2')
    })

    test('toWire and JSON.stringify send the same object, rows included', () => {
        const at = Temporal.Instant.from('2026-01-02T03:04:05Z')
        const page = new Paginator({ data: [{ id: 1, at, big: 5n }], total: 1, perPage: 15, currentPage: 1, path: '/' })
        const wire = toWire(page) as Record<string, unknown>
        assert.deepEqual(wire.data, [{ id: 1, at: '2026-01-02T03:04:05Z', big: '5' }])
        assert.equal(wire.total, 1)
        assert.deepEqual(JSON.parse(JSON.stringify({ ...page.toJSON(), data: [] })), { ...(wire as object), data: [] })
    })

    test('the numbers are checked', () => {
        assert.throws(() => new Paginator({ data: [], total: -1, perPage: 5, currentPage: 1, path: '/' }), InvalidPageError)
        assert.throws(() => new Paginator({ data: [], total: 1, perPage: 0, currentPage: 1, path: '/' }), {
            code: 'E_INVALID_PAGE',
            message: 'new Paginator() takes perPage as a whole number of at least 1, not 0.',
        })
        assert.throws(() => new Paginator({ data: [], total: 1, perPage: 5, currentPage: 1.5, path: '/' }), InvalidPageError)
    })
})

describe('SimplePaginator', () => {
    test('has no total, last page or last page link, and links to the pages beside it', () => {
        const page = new SimplePaginator({ data: rows(11, 20), perPage: 10, currentPage: 2, hasMore: true, path: '/posts' })
        assert.deepEqual(Object.keys(page.toJSON()), [
            'data',
            'currentPage',
            'perPage',
            'from',
            'to',
            'path',
            'firstPageUrl',
            'nextPageUrl',
            'prevPageUrl',
            'links',
        ])
        assert.equal(page.from, 11)
        assert.equal(page.to, 20)
        assert.equal(page.nextPageUrl, '/posts?page=3')
        assert.equal(page.prevPageUrl, '/posts?page=1')
        assert.equal(labels(page), '« Previous [2] Next »')
        const last = new SimplePaginator({ data: rows(21, 22), perPage: 10, currentPage: 3, hasMore: false, path: '/posts' })
        assert.equal(last.nextPageUrl, null)
        assert.ok(!last.hasMorePages())
        assert.deepEqual(last.map((row) => row.id).data, [21, 22])
    })
})

describe('CursorPaginator', () => {
    test('has the cursors and their links, and nothing about pages', () => {
        const page = new CursorPaginator({
            data: rows(1, 2),
            perPage: 2,
            path: '/feed',
            nextCursor: 'abc',
            prevCursor: null,
            query: { q: 'x' },
        })
        assert.deepEqual(page.toJSON(), {
            data: rows(1, 2),
            perPage: 2,
            path: '/feed',
            nextCursor: 'abc',
            prevCursor: null,
            nextPageUrl: '/feed?q=x&cursor=abc',
            prevPageUrl: null,
        })
        assert.ok(page.hasMorePages() && page.onFirstPage())
        assert.deepEqual(page.map((row) => row.id).data, [1, 2])
    })

    test('a cursor round-trips its values, signed, and anything altered or made for other columns reads as none', async () => {
        await inScope(() => {
            const values = [
                5,
                'text',
                true,
                12n,
                Temporal.Instant.from('2026-01-02T03:04:05.123456Z'),
                Temporal.PlainDate.from('2026-02-03'),
            ]
            const columns = ['a', 'b', 'c', 'd', 'e', 'f']
            const encoded = encodeCursor({ columns, values, next: false })
            assert.match(encoded, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/)
            const decoded = decodeCursor(encoded, columns)
            assert.ok(decoded !== null)
            assert.equal(decoded.next, false)
            assert.deepEqual(decoded.values.slice(0, 4), [5, 'text', true, 12n])
            assert.ok((decoded.values[4] as Temporal.Instant).equals(values[4] as Temporal.Instant))
            assert.ok((decoded.values[5] as Temporal.PlainDate).equals(values[5] as Temporal.PlainDate))
            const [text, signature] = encoded.split('.') as [string, string]
            const forged = Buffer.from(JSON.stringify({ c: columns, v: [1, 'x', true, 1, 1, 1], n: 1 })).toString('base64url')
            assert.equal(decodeCursor(`${forged}.${signature}`, columns), null)
            assert.equal(decodeCursor(`${text}.${signature.slice(1)}`, columns), null)
            assert.equal(decodeCursor(text, columns), null)
            assert.equal(decodeCursor(encoded, ['a', 'b']), null)
            assert.equal(decodeCursor(encoded, ['z', 'b', 'c', 'd', 'e', 'f']), null)
            assert.equal(decodeCursor('', columns), null)
            assert.equal(decodeCursor(42, columns), null)
            assert.throws(() => encodeCursor({ columns: ['meta'], values: [{ x: 1 }], next: true }), {
                code: 'E_INVALID_PAGE',
                message:
                    'cursorPaginate() orders by meta, whose value is an object; a cursor holds numbers, strings, booleans, big integers and dates.',
            })
        })
    })

    test("another application's key does not verify the cursor", async () => {
        const encoded = await inScope(() => encodeCursor({ columns: ['id'], values: [3], next: true }))
        assert.equal(await inScope(() => decodeCursor(encoded, ['id'])), null)
    })
})

describe('where the page comes from', () => {
    test("the request's query string and path, unless the options say otherwise", async () => {
        await inScope(() =>
            requestUrlSlot.with(new URL('http://localhost/posts?page=3&p=2&cursor=xyz'), () => {
                assert.deepEqual(pageContext('paginate()'), { page: 3, pageName: 'page', path: '/posts', query: {} })
                assert.equal(pageContext('paginate()', { pageName: 'p' }).page, 2)
                assert.deepEqual(pageContext('paginate()', { page: 7, path: '/elsewhere', query: { q: 'x' } }), {
                    page: 7,
                    pageName: 'page',
                    path: '/elsewhere',
                    query: { q: 'x' },
                })
                assert.equal(cursorContext('cursorPaginate()').cursor, 'xyz')
                assert.equal(cursorContext('cursorPaginate()', { cursor: null }).cursor, null)
                assert.equal(cursorContext('cursorPaginate()', { cursorName: 'after' }).cursor, null)
            }),
        )
    })

    test('a page that is not a whole number of at least 1 is page 1', async () => {
        for (const given of ['0', '-2', 'abc', '1.5', '99999999999999999999', ''])
            await inScope(() =>
                requestUrlSlot.with(new URL(`http://localhost/posts?page=${given}`), () => assert.equal(pageContext('paginate()').page, 1)),
            )
    })

    test('outside a request the page must be given', () => {
        assert.throws(() => pageContext('paginate()'), {
            code: 'E_INVALID_PAGE',
            message:
                "paginate() reads the page from the request's ?page=, and there is no request here. Pass it: paginate(15, { page: 2 }).",
        })
        assert.equal(pageContext('simplePaginate()', { page: 2 }).path, '/')
        assert.throws(() => pageContext('paginate()', { page: 0 }), InvalidPageError)
        assert.throws(() => pageContext('paginate()', { page: 1, pageName: 'a b' }), {
            message: "paginate() takes pageName as a query-string parameter name, such as 'page'.",
        })
        assert.throws(() => cursorContext('cursorPaginate()', { cursor: 5 as never }), InvalidPageError)
        assert.equal(cursorContext('cursorPaginate()').cursor, null)
    })
})
