// Paginators: one page of rows, and what a client needs to reach the others. Their JSON is Laravel's, with camelCase
// keys. Each JSON key is a readonly property, so the type of a paginator and the JSON it becomes have the same fields.
import { Encrypter } from '../crypt/index.ts'
import { MimarError } from '../errors/index.ts'
import { requestUrlSlot, scope } from '../scope/index.ts'

/** Extra query-string parameters for a paginator's links: `{ search: 'tea', tags: ['a', 'b'] }`. */
export type PageQuery = Readonly<Record<string, string | number | boolean | null | undefined | readonly (string | number)[]>>

export interface PageOptions {
    /** The page to read. Default: the current request's `?page=` (1 when absent or not a page number). */
    readonly page?: number
    /** The query-string parameter that holds the page. Default `page`. */
    readonly pageName?: string
    /** The path the links point to. Default: the current request's path. */
    readonly path?: string
    /** More query-string parameters for the links, such as the filters of a list. */
    readonly query?: PageQuery
}

export interface CursorOptions {
    /** The cursor to start from. Default: the current request's `?cursor=`. */
    readonly cursor?: string | null
    /** The query-string parameter that holds the cursor. Default `cursor`. */
    readonly cursorName?: string
    /** The path the links point to. Default: the current request's path. */
    readonly path?: string
    /** More query-string parameters for the links. */
    readonly query?: PageQuery
}

/** One entry of `links`: the previous page, each page number or a `...` gap, and the next page. */
export interface PaginationLink {
    readonly url: string | null
    readonly label: string
    readonly page: number | null
    readonly active: boolean
}

export class InvalidPageError extends MimarError {
    constructor(message: string) {
        super('E_INVALID_PAGE', message)
    }
}

/** How many page numbers `links` shows on each side of the current page. */
const onEachSide = 3

function count(helper: string, name: string, value: unknown, minimum: number): number {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) {
        throw new InvalidPageError(`${helper} takes ${name} as a whole number of at least ${minimum}, not ${String(value)}.`)
    }
    return value
}

function parameterName(helper: string, option: string, value: unknown, fallback: string): string {
    if (value === undefined) return fallback
    if (typeof value !== 'string' || !/^[A-Za-z0-9_.-]+$/.test(value)) {
        throw new InvalidPageError(`${helper} takes ${option} as a query-string parameter name, such as 'page'.`)
    }
    return value
}

/** The URL of the current request, or null outside one. */
function requestUrl(): URL | null {
    return requestUrlSlot.get() ?? null
}

function pathOf(helper: string, given: unknown, url: URL | null): string {
    if (given !== undefined) {
        if (typeof given !== 'string' || given === '') throw new InvalidPageError(`${helper} takes path as a non-empty string.`)
        return given
    }
    return url?.pathname ?? '/'
}

/** The page a request asks for: a whole number of at least 1, or 1. */
function pageFrom(url: URL, name: string): number {
    const text = url.searchParams.get(name)
    if (text === null || !/^\d+$/.test(text)) return 1
    const page = Number(text)
    return Number.isSafeInteger(page) && page >= 1 ? page : 1
}

/** A link: the path, then the extra parameters, then the page or cursor. */
function link(path: string, query: PageQuery, name: string, value: string): string {
    const search = new URLSearchParams()
    for (const [key, entry] of Object.entries(query)) {
        if (entry === undefined || entry === null || key === name) continue
        if (Array.isArray(entry)) for (const item of entry) search.append(`${key}[]`, String(item))
        else search.append(key, typeof entry === 'boolean' ? (entry ? '1' : '0') : String(entry))
    }
    search.append(name, value)
    return `${path}${path.includes('?') ? '&' : '?'}${search.toString()}`
}

/** Where a page paginator reads its page, and where its links point. */
export interface PageContext {
    readonly page: number
    readonly pageName: string
    readonly path: string
    readonly query: PageQuery
}

/** The page and the links' path for `paginate()` and `simplePaginate()`, from the options or the current request. */
export function pageContext(helper: string, options: PageOptions = {}): PageContext {
    if (options === null || typeof options !== 'object') throw new InvalidPageError(`${helper} takes its options as an object.`)
    const url = requestUrl()
    const pageName = parameterName(helper, 'pageName', options.pageName, 'page')
    let page: number
    if (options.page !== undefined) page = count(helper, 'the page', options.page, 1)
    else if (url !== null) page = pageFrom(url, pageName)
    else {
        throw new InvalidPageError(
            `${helper} reads the page from the request's ?${pageName}=, and there is no request here. Pass it: ${helper.replace('()', '')}(15, { page: 2 }).`,
        )
    }
    return Object.freeze({ page, pageName, path: pathOf(helper, options.path, url), query: Object.freeze({ ...(options.query ?? {}) }) })
}

/** The number of rows per page: a whole number of at least 1. */
export function perPageOf(helper: string, value: unknown): number {
    return count(helper, 'the number of rows per page', value, 1)
}

function pageLink(context: Omit<PageContext, 'page'>, page: number): string {
    return link(context.path, context.query, context.pageName, String(page))
}

export interface PaginatorInit<T> {
    readonly data: readonly T[]
    readonly total: number
    readonly perPage: number
    readonly currentPage: number
    readonly path: string
    readonly pageName?: string
    readonly query?: PageQuery
}

/** A page of rows with the total: `paginate()`. */
export class Paginator<T> implements Iterable<T> {
    readonly data: readonly T[]
    readonly currentPage: number
    readonly perPage: number
    readonly total: number
    readonly lastPage: number
    /** The number of the first row on this page, counted from 1; null on an empty page. */
    readonly from: number | null
    readonly to: number | null
    readonly path: string
    readonly firstPageUrl: string
    readonly lastPageUrl: string
    readonly nextPageUrl: string | null
    readonly prevPageUrl: string | null
    readonly links: readonly PaginationLink[]
    /** The query parameter that carries the page number. */
    readonly pageName: string
    readonly #init: PaginatorInit<T>

    constructor(init: PaginatorInit<T>) {
        const helper = 'new Paginator()'
        this.#init = init
        this.pageName = init.pageName ?? 'page'
        this.data = Object.freeze([...init.data])
        this.currentPage = count(helper, 'currentPage', init.currentPage, 1)
        this.perPage = count(helper, 'perPage', init.perPage, 1)
        this.total = count(helper, 'total', init.total, 0)
        this.lastPage = Math.max(Math.ceil(this.total / this.perPage), 1)
        const first = (this.currentPage - 1) * this.perPage + 1
        this.from = this.data.length === 0 ? null : first
        this.to = this.data.length === 0 ? null : first + this.data.length - 1
        this.path = init.path
        const context = { path: init.path, pageName: init.pageName ?? 'page', query: init.query ?? {} }
        this.firstPageUrl = pageLink(context, 1)
        this.lastPageUrl = pageLink(context, this.lastPage)
        this.nextPageUrl = this.currentPage < this.lastPage ? pageLink(context, this.currentPage + 1) : null
        this.prevPageUrl = this.currentPage > 1 ? pageLink(context, this.currentPage - 1) : null
        this.links = Object.freeze(this.#links(context))
    }

    #links(context: Omit<PageContext, 'page'>): PaginationLink[] {
        const current = this.currentPage
        const last = this.lastPage
        const pages = (from: number, to: number): (number | '...')[] =>
            Array.from({ length: Math.max(to - from + 1, 0) }, (_, index) => from + index)
        // Laravel's window: every page when there are few, otherwise the ends, the pages around the current one, and gaps.
        let numbers: (number | '...')[]
        const window = onEachSide + 4
        if (last < onEachSide * 2 + 8) numbers = pages(1, last)
        else if (current <= window) numbers = [...pages(1, window + onEachSide), '...', ...pages(last - 1, last)]
        else if (current > last - window) numbers = [...pages(1, 2), '...', ...pages(last - (window + (onEachSide - 1)), last)]
        else numbers = [...pages(1, 2), '...', ...pages(current - onEachSide, current + onEachSide), '...', ...pages(last - 1, last)]
        return [
            { url: this.prevPageUrl, label: '« Previous', page: current > 1 ? current - 1 : null, active: false },
            ...numbers.map((page) =>
                page === '...'
                    ? { url: null, label: '...', page: null, active: false }
                    : { url: pageLink(context, page), label: String(page), page, active: page === current },
            ),
            { url: this.nextPageUrl, label: 'Next »', page: current < last ? current + 1 : null, active: false },
        ]
    }

    /** The link to a page. */
    url(page: number): string {
        return pageLink({ path: this.path, pageName: this.#init.pageName ?? 'page', query: this.#init.query ?? {} }, Math.max(page, 1))
    }

    hasPages(): boolean {
        return this.lastPage > 1
    }

    hasMorePages(): boolean {
        return this.currentPage < this.lastPage
    }

    onFirstPage(): boolean {
        return this.currentPage <= 1
    }

    onLastPage(): boolean {
        return this.currentPage >= this.lastPage
    }

    isEmpty(): boolean {
        return this.data.length === 0
    }

    /** The same page with each row changed: `posts.map(toPostCard)`. */
    map<U>(change: (row: T, index: number) => U): Paginator<U> {
        return new Paginator<U>({ ...this.#init, data: this.data.map(change) })
    }

    [Symbol.iterator](): Iterator<T> {
        return this.data[Symbol.iterator]()
    }

    /** What the client receives: the rows and the page's links, typed for `Wire` in mimarjs/client. */
    toJSON(): Pick<
        Paginator<T>,
        | 'data'
        | 'currentPage'
        | 'perPage'
        | 'total'
        | 'lastPage'
        | 'from'
        | 'to'
        | 'path'
        | 'firstPageUrl'
        | 'lastPageUrl'
        | 'nextPageUrl'
        | 'prevPageUrl'
        | 'links'
    > {
        return {
            data: this.data,
            currentPage: this.currentPage,
            perPage: this.perPage,
            total: this.total,
            lastPage: this.lastPage,
            from: this.from,
            to: this.to,
            path: this.path,
            firstPageUrl: this.firstPageUrl,
            lastPageUrl: this.lastPageUrl,
            nextPageUrl: this.nextPageUrl,
            prevPageUrl: this.prevPageUrl,
            links: this.links,
        }
    }
}

export interface SimplePaginatorInit<T> {
    readonly data: readonly T[]
    readonly perPage: number
    readonly currentPage: number
    /** Whether a row exists after this page (the query read one more than a page). */
    readonly hasMore: boolean
    readonly path: string
    readonly pageName?: string
    readonly query?: PageQuery
}

/** A page of rows without the total, so without a count query: `simplePaginate()`. */
export class SimplePaginator<T> implements Iterable<T> {
    readonly data: readonly T[]
    readonly currentPage: number
    readonly perPage: number
    readonly from: number | null
    readonly to: number | null
    readonly path: string
    readonly firstPageUrl: string
    readonly nextPageUrl: string | null
    readonly prevPageUrl: string | null
    readonly links: readonly PaginationLink[]
    /** The query parameter that carries the page number. */
    readonly pageName: string
    readonly #init: SimplePaginatorInit<T>

    constructor(init: SimplePaginatorInit<T>) {
        const helper = 'new SimplePaginator()'
        this.#init = init
        this.pageName = init.pageName ?? 'page'
        this.data = Object.freeze([...init.data])
        this.currentPage = count(helper, 'currentPage', init.currentPage, 1)
        this.perPage = count(helper, 'perPage', init.perPage, 1)
        const first = (this.currentPage - 1) * this.perPage + 1
        this.from = this.data.length === 0 ? null : first
        this.to = this.data.length === 0 ? null : first + this.data.length - 1
        this.path = init.path
        const context = { path: init.path, pageName: init.pageName ?? 'page', query: init.query ?? {} }
        this.firstPageUrl = pageLink(context, 1)
        this.nextPageUrl = init.hasMore ? pageLink(context, this.currentPage + 1) : null
        this.prevPageUrl = this.currentPage > 1 ? pageLink(context, this.currentPage - 1) : null
        const current = this.currentPage
        this.links = Object.freeze([
            { url: this.prevPageUrl, label: '« Previous', page: current > 1 ? current - 1 : null, active: false },
            { url: pageLink(context, current), label: String(current), page: current, active: true },
            { url: this.nextPageUrl, label: 'Next »', page: init.hasMore ? current + 1 : null, active: false },
        ])
    }

    url(page: number): string {
        return pageLink({ path: this.path, pageName: this.#init.pageName ?? 'page', query: this.#init.query ?? {} }, Math.max(page, 1))
    }

    hasMorePages(): boolean {
        return this.#init.hasMore
    }

    onFirstPage(): boolean {
        return this.currentPage <= 1
    }

    isEmpty(): boolean {
        return this.data.length === 0
    }

    map<U>(change: (row: T, index: number) => U): SimplePaginator<U> {
        return new SimplePaginator<U>({ ...this.#init, data: this.data.map(change) })
    }

    [Symbol.iterator](): Iterator<T> {
        return this.data[Symbol.iterator]()
    }

    /** What the client receives: the rows and the page's links, typed for `Wire` in mimarjs/client. */
    toJSON(): Pick<
        SimplePaginator<T>,
        'data' | 'currentPage' | 'perPage' | 'from' | 'to' | 'path' | 'firstPageUrl' | 'nextPageUrl' | 'prevPageUrl' | 'links'
    > {
        return {
            data: this.data,
            currentPage: this.currentPage,
            perPage: this.perPage,
            from: this.from,
            to: this.to,
            path: this.path,
            firstPageUrl: this.firstPageUrl,
            nextPageUrl: this.nextPageUrl,
            prevPageUrl: this.prevPageUrl,
            links: this.links,
        }
    }
}

// ── cursors ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A position in an ordered query: the values of the ordering columns at one row, and the direction to read. */
export interface Cursor {
    /** The ordering columns, as the database names them. */
    readonly columns: readonly string[]
    readonly values: readonly unknown[]
    /** True for the rows after the position, false for the rows before it. */
    readonly next: boolean
}

type Encoded = string | number | boolean | null | { readonly t: 'bigint' | 'instant' | 'date' | 'time' | 'datetime'; readonly v: string }

function encodeValue(value: unknown, column: string): Encoded {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
    if (typeof value === 'number' && Number.isFinite(value)) return value
    if (typeof value === 'bigint') return { t: 'bigint', v: value.toString() }
    if (value instanceof Temporal.Instant) return { t: 'instant', v: value.toString() }
    if (value instanceof Temporal.PlainDate) return { t: 'date', v: value.toString() }
    if (value instanceof Temporal.PlainTime) return { t: 'time', v: value.toString() }
    if (value instanceof Temporal.PlainDateTime) return { t: 'datetime', v: value.toString() }
    throw new InvalidPageError(
        `cursorPaginate() orders by ${column}, whose value ${typeof value === 'object' ? 'is an object' : `is ${String(value)}`}; a cursor holds numbers, strings, booleans, big integers and dates.`,
    )
}

function decodeValue(value: unknown): unknown {
    if (value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number') return value
    const { t, v } = value as { t?: unknown; v?: unknown }
    if (typeof v !== 'string') throw new Error('bad value')
    switch (t) {
        case 'bigint':
            return BigInt(v)
        case 'instant':
            return Temporal.Instant.from(v)
        case 'date':
            return Temporal.PlainDate.from(v)
        case 'time':
            return Temporal.PlainTime.from(v)
        case 'datetime':
            return Temporal.PlainDateTime.from(v)
        default:
            throw new Error('bad value')
    }
}

function signer(helper: string): Encrypter {
    return scope(helper).app.resolve(Encrypter).forPurpose('cursor')
}

/** A cursor as the string a link carries: its JSON, base64url, then a signature with the application key. */
export function encodeCursor(cursor: Cursor): string {
    const payload = {
        c: cursor.columns,
        v: cursor.values.map((value, index) => encodeValue(value, cursor.columns[index] ?? 'a column')),
        n: cursor.next ? 1 : 0,
    }
    const text = Buffer.from(JSON.stringify(payload)).toString('base64url')
    return `${text}.${signer('cursorPaginate()').sign(text)}`
}

/** The cursor a string carries, or null when it is missing, altered, or made for other columns. */
export function decodeCursor(encoded: unknown, columns: readonly string[]): Cursor | null {
    if (typeof encoded !== 'string' || encoded === '') return null
    const dot = encoded.indexOf('.')
    if (dot <= 0) return null
    const text = encoded.slice(0, dot)
    if (!signer('cursorPaginate()').verify(text, encoded.slice(dot + 1))) return null
    try {
        const payload = JSON.parse(Buffer.from(text, 'base64url').toString()) as { c?: unknown; v?: unknown; n?: unknown }
        if (!Array.isArray(payload.c) || !Array.isArray(payload.v) || payload.v.length !== columns.length) return null
        if (payload.c.length !== columns.length || payload.c.some((column, index) => column !== columns[index])) return null
        return Object.freeze({
            columns: Object.freeze([...columns]),
            values: Object.freeze(payload.v.map(decodeValue)),
            next: payload.n !== 0,
        })
    } catch {
        return null
    }
}

/** Where a cursor paginator reads its cursor, and where its links point. */
export interface CursorContext {
    /** The cursor as given or read from the request; decode it with decodeCursor() once the columns are known. */
    readonly cursor: string | null
    readonly cursorName: string
    readonly path: string
    readonly query: PageQuery
}

export function cursorContext(helper: string, options: CursorOptions = {}): CursorContext {
    if (options === null || typeof options !== 'object') throw new InvalidPageError(`${helper} takes its options as an object.`)
    const url = requestUrl()
    const cursorName = parameterName(helper, 'cursorName', options.cursorName, 'cursor')
    let cursor: string | null
    if (options.cursor !== undefined) {
        if (options.cursor !== null && typeof options.cursor !== 'string') throw new InvalidPageError(`${helper} takes cursor as a string.`)
        cursor = options.cursor
    } else cursor = url?.searchParams.get(cursorName) ?? null
    return Object.freeze({
        cursor,
        cursorName,
        path: pathOf(helper, options.path, url),
        query: Object.freeze({ ...(options.query ?? {}) }),
    })
}

export interface CursorPaginatorInit<T> {
    readonly data: readonly T[]
    readonly perPage: number
    readonly path: string
    /** The cursor of the next page, already encoded; null on the last page. */
    readonly nextCursor: string | null
    readonly prevCursor: string | null
    readonly cursorName?: string
    readonly query?: PageQuery
}

/** A page of rows by position in an ordered query, not by page number: `cursorPaginate()`. */
export class CursorPaginator<T> implements Iterable<T> {
    readonly data: readonly T[]
    readonly perPage: number
    readonly path: string
    readonly nextCursor: string | null
    readonly prevCursor: string | null
    readonly nextPageUrl: string | null
    readonly prevPageUrl: string | null
    /** The query parameter that carries the cursor. */
    readonly cursorName: string
    readonly #init: CursorPaginatorInit<T>

    constructor(init: CursorPaginatorInit<T>) {
        this.#init = init
        this.data = Object.freeze([...init.data])
        this.perPage = count('new CursorPaginator()', 'perPage', init.perPage, 1)
        this.path = init.path
        this.nextCursor = init.nextCursor
        this.prevCursor = init.prevCursor
        const name = init.cursorName ?? 'cursor'
        this.cursorName = name
        const query = init.query ?? {}
        this.nextPageUrl = init.nextCursor === null ? null : link(init.path, query, name, init.nextCursor)
        this.prevPageUrl = init.prevCursor === null ? null : link(init.path, query, name, init.prevCursor)
    }

    hasMorePages(): boolean {
        return this.nextCursor !== null
    }

    onFirstPage(): boolean {
        return this.prevCursor === null
    }

    isEmpty(): boolean {
        return this.data.length === 0
    }

    map<U>(change: (row: T, index: number) => U): CursorPaginator<U> {
        return new CursorPaginator<U>({ ...this.#init, data: this.data.map(change) })
    }

    [Symbol.iterator](): Iterator<T> {
        return this.data[Symbol.iterator]()
    }

    /** What the client receives: the rows and the page's links, typed for `Wire` in mimarjs/client. */
    toJSON(): Pick<CursorPaginator<T>, 'data' | 'perPage' | 'path' | 'nextCursor' | 'prevCursor' | 'nextPageUrl' | 'prevPageUrl'> {
        return {
            data: this.data,
            perPage: this.perPage,
            path: this.path,
            nextCursor: this.nextCursor,
            prevCursor: this.prevCursor,
            nextPageUrl: this.nextPageUrl,
            prevPageUrl: this.prevPageUrl,
        }
    }
}
