// Responses. Every response is immutable: each modifier returns a new one.
import { MimarError } from '../errors/index.ts'
import { currentScope } from '../scope/index.ts'
import type { JsonValue } from '../support/index.ts'
import type { CookieOptions, ResponseCookie } from './cookies.ts'
import { requestSlot, sessionBridgeSlot } from './request.ts'

export type ResponseBody =
    | { readonly kind: 'empty' }
    | { readonly kind: 'text'; readonly text: string }
    | { readonly kind: 'bytes'; readonly bytes: Uint8Array }
    | { readonly kind: 'json'; readonly value: unknown }
    | {
          readonly kind: 'stream'
          readonly produce: (write: (chunk: string | Uint8Array) => Promise<void>, signal: AbortSignal) => Promise<void>
      }
    | { readonly kind: 'file'; readonly path: string; readonly downloadName: string | null }
    | { readonly kind: 'web'; readonly response: Response }

/** What a response asks the session to remember for the next request. Applied by startSession(). */
export type SessionIntent =
    | { readonly kind: 'flash'; readonly key: string; readonly value: JsonValue }
    | { readonly kind: 'errors'; readonly errors: Readonly<Record<string, readonly string[]>>; readonly bag: string }
    | { readonly kind: 'input'; readonly except: readonly string[] }

interface Extras {
    readonly cookies: readonly ResponseCookie[]
    readonly session: readonly SessionIntent[]
}

declare const pageType: unique symbol

const noCookies: readonly ResponseCookie[] = Object.freeze([])
const noIntents: readonly SessionIntent[] = Object.freeze([])

/** Headers with lower-case names, frozen. Headers another response already holds are kept as they are. */
function normalizedHeaders(headers: Readonly<Record<string, string>>): Readonly<Record<string, string>> {
    const names = Object.keys(headers)
    if (Object.isFrozen(headers) && names.every((name) => name === name.toLowerCase())) return headers
    const normalized: Record<string, string> = {}
    for (const name of names) normalized[name.toLowerCase()] = headers[name]!
    return Object.freeze(normalized)
}

function frozenList<T>(list: readonly T[] | undefined, empty: readonly T[]): readonly T[] {
    if (list === undefined || list.length === 0) return empty
    return Object.isFrozen(list) ? list : Object.freeze([...list])
}

/**
 * A response. Every modifier returns a new one. `Page` is type only: what an Inertia page response renders, and `null`
 * for every other response. It keeps a handler's `inertia.render()` apart from its redirects in the handler's return
 * type (TypeScript would otherwise merge a response and its subclass into the response), which is where `PageProps` in
 * mimarjs/client reads the page's props.
 */
export class HttpResponse<Page = unknown> {
    /** Type only: the page this response renders; `null` when it is not a page. */
    declare readonly [pageType]: Page

    readonly statusCode: number
    readonly headers: Readonly<Record<string, string>>
    readonly body: ResponseBody
    /** Cookies to set (and to clear, with a past expiry). */
    readonly cookies: readonly ResponseCookie[]
    /** What to flash to the session for the next request. */
    readonly session: readonly SessionIntent[]

    constructor(statusCode: number, body: ResponseBody, headers: Readonly<Record<string, string>> = {}, extras: Partial<Extras> = {}) {
        if (!Number.isInteger(statusCode) || statusCode < 100 || statusCode > 599) {
            throw new MimarError('E_INVALID_STATUS', `${statusCode} is not an HTTP status. Use a whole number from 100 to 599.`)
        }
        this.statusCode = statusCode
        this.body = body
        this.headers = normalizedHeaders(headers)
        this.cookies = frozenList(extras.cookies, noCookies)
        this.session = frozenList(extras.session, noIntents)
    }

    #copy(change: {
        statusCode?: number
        body?: ResponseBody
        headers?: Readonly<Record<string, string>>
        cookies?: readonly ResponseCookie[]
        session?: readonly SessionIntent[]
    }): HttpResponse<Page> {
        return new HttpResponse<Page>(change.statusCode ?? this.statusCode, change.body ?? this.body, change.headers ?? this.headers, {
            cookies: change.cookies ?? this.cookies,
            session: change.session ?? this.session,
        })
    }

    /** A copy that sets a cookie. Encrypted by encryptCookies() unless `raw` is set. */
    cookie(name: string, value: string, options: CookieOptions = {}): HttpResponse<Page> {
        return this.#copy({ cookies: [...this.cookies.filter((cookie) => cookie.name !== name), { name, value, options }] })
    }

    /** A copy that clears a cookie. */
    withoutCookie(name: string, options: Pick<CookieOptions, 'path' | 'domain'> = {}): HttpResponse<Page> {
        return this.#copy({
            cookies: [
                ...this.cookies.filter((cookie) => cookie.name !== name),
                { name, value: '', options: { ...options, maxAge: 0, raw: true } },
            ],
        })
    }

    /** Flashes a value to the session for the next request: `redirect('/').with('status', 'Saved.')`. */
    with(key: string, value: JsonValue): HttpResponse<Page> {
        return this.#copy({ session: [...this.session, { kind: 'flash', key, value }] })
    }

    /** Flashes validation errors for the next request (the form shows them). */
    withErrors(errors: Readonly<Record<string, string | readonly string[]>>, bag = 'default'): HttpResponse<Page> {
        const normalized = Object.fromEntries(
            Object.entries(errors).map(([field, list]) => [field, typeof list === 'string' ? [list] : [...list]]),
        )
        return this.#copy({ session: [...this.session, { kind: 'errors', errors: normalized, bag }] })
    }

    /** Flashes the request's input for the next request (the form refills itself). Password fields are never flashed. */
    withInput(except: readonly string[] = []): HttpResponse<Page> {
        return this.#copy({ session: [...this.session, { kind: 'input', except }] })
    }

    /** A copy with another status. */
    status(code: number): HttpResponse<Page> {
        return this.#copy({ statusCode: code })
    }

    /** A copy with a header set (names are case-insensitive). */
    header(name: string, value: string): HttpResponse<Page> {
        if (/[\r\n]/.test(name) || /[\r\n]/.test(value)) {
            throw new MimarError(
                'E_INVALID_HEADER',
                `The header "${name.replace(/[\r\n]/g, '')}" contains a line break, which would let a client split the response.`,
            )
        }
        return this.#copy({ headers: { ...this.headers, [name.toLowerCase()]: value } })
    }

    /** A copy with several headers set, in one step. */
    withHeaders(headers: Readonly<Record<string, string>>): HttpResponse<Page> {
        const entries = Object.entries(headers)
        if (entries.length === 0) return this
        const merged: Record<string, string> = { ...this.headers }
        for (const [name, value] of entries) {
            if (/[\r\n]/.test(name) || /[\r\n]/.test(value)) {
                throw new MimarError(
                    'E_INVALID_HEADER',
                    `The header "${name.replace(/[\r\n]/g, '')}" contains a line break, which would let a client split the response.`,
                )
            }
            merged[name.toLowerCase()] = value
        }
        return this.#copy({ headers: Object.freeze(merged) })
    }

    /** A copy without a header. */
    withoutHeader(name: string): HttpResponse<Page> {
        const { [name.toLowerCase()]: _removed, ...rest } = this.headers
        return this.#copy({ headers: rest })
    }

    /** For a redirect: a copy with query parameters added to the target. */
    withQuery(query: Readonly<Record<string, string | number | boolean>>): HttpResponse<Page> {
        const location = this.headers.location
        if (location === undefined) throw new MimarError('E_NOT_A_REDIRECT', 'withQuery() applies to redirects only.')
        const target = new URL(location, 'http://placeholder')
        for (const [key, value] of Object.entries(query)) target.searchParams.set(key, String(value))
        return this.header('location', location.startsWith('http') ? target.toString() : `${target.pathname}${target.search}${target.hash}`)
    }

    /** For a redirect: a copy with a fragment on the target. */
    withFragment(fragment: string): HttpResponse<Page> {
        const location = this.headers.location
        if (location === undefined) throw new MimarError('E_NOT_A_REDIRECT', 'withFragment() applies to redirects only.')
        return this.header('location', `${location.split('#')[0]}#${fragment.replace(/^#/, '')}`)
    }
}

/**
 * A copy of `response` with headers the framework itself sets: lower-case names, values without line breaks, so they
 * are not checked again. For the module's own middleware; not exported from it.
 */
export function withFrameworkHeaders<Page>(response: HttpResponse<Page>, headers: Readonly<Record<string, string>>): HttpResponse<Page> {
    return new HttpResponse<Page>(response.statusCode, response.body, Object.freeze({ ...response.headers, ...headers }), {
        cookies: response.cookies,
        session: response.session,
    })
}

const jsonHeaders = Object.freeze({ 'content-type': 'application/json; charset=utf-8' })
const textHeaders = Object.freeze({ 'content-type': 'text/plain; charset=utf-8' })
const htmlHeaders = Object.freeze({ 'content-type': 'text/html; charset=utf-8' })

/** A JSON response. The data goes through the wire rules (`toWire`) when it is sent. */
export function json(data: unknown, status = 200): HttpResponse<null> {
    return new HttpResponse(status, { kind: 'json', value: data }, jsonHeaders)
}

/** 201 Created, with an optional Location. */
export function created(data?: unknown, location?: string): HttpResponse<null> {
    const response = data === undefined ? new HttpResponse<null>(201, { kind: 'empty' }) : json(data, 201)
    return location === undefined ? response : response.header('location', location)
}

export function noContent(): HttpResponse<null> {
    return new HttpResponse(204, { kind: 'empty' })
}

export function text(body: string, status = 200): HttpResponse<null> {
    return new HttpResponse(status, { kind: 'text', text: body }, textHeaders)
}

/** Renders a view (a function returning markup) as an HTML response: `view(posts.index, posts)`. */
export function view<A extends unknown[]>(render: (...args: A) => { toString(): string }, ...args: A): HttpResponse<null> {
    return html(render(...args))
}

/** An HTML response. Build the markup with the `html` view helper, which escapes values. */
export function html(body: string | { toString(): string }, status = 200): HttpResponse<null> {
    return new HttpResponse(status, { kind: 'text', text: String(body) }, htmlHeaders)
}

/** Stands in for the site outside a request: a name that is never a real host (`.invalid` is reserved). */
const noRequestOrigin = new URL('http://site.invalid')

/**
 * Where a browser goes for `to` on this site, or null when that is another site. The target is resolved the way a
 * browser resolves it (the URL parser drops tabs, line breaks and leading spaces, and reads `\` as `/`), and the
 * resolved URL is what is sent, never `to` as written: a path, or the whole URL when only the scheme changes.
 */
function siteTarget(to: string): string | null {
    const base = requestSlot.get()?.url ?? noRequestOrigin
    let target: URL
    try {
        target = new URL(to, base)
    } catch {
        return null
    }
    if ((target.protocol !== 'http:' && target.protocol !== 'https:') || target.host !== base.host) return null
    if (target.origin !== base.origin) return base === noRequestOrigin ? null : target.href
    // `/.//evil.com` resolves to the path `//evil.com`, which a browser reads as another site: one slash is kept.
    return `/${target.pathname.replace(/^\/+/, '')}${target.search}${target.hash}`
}

function sameSiteTarget(to: string): string {
    const target = siteTarget(to)
    if (target !== null) return target
    throw new MimarError(
        'E_EXTERNAL_REDIRECT',
        `redirect() refuses to send the client to another site (${JSON.stringify(to.slice(0, 100))}), so an attacker cannot use your links to redirect people. If you mean it, use redirect.away(url).`,
    )
}

function redirectTo(to: string, status: number): HttpResponse<null> {
    if (![301, 302, 303, 307, 308].includes(status)) {
        throw new MimarError('E_INVALID_STATUS', `A redirect status is 301, 302, 303, 307 or 308, not ${status}.`)
    }
    return new HttpResponse(status, { kind: 'empty' }, { location: to })
}

/** A redirect to a path on this site: 302, or 303 after a non-GET request so the browser follows with GET. */
export const redirect: {
    (to: string, status?: number): HttpResponse<null>
    /** A redirect to another site, on purpose. */
    away(to: string, status?: number): HttpResponse<null>
} = Object.assign(
    (to: string, status?: number) => {
        const target = sameSiteTarget(to)
        const method = currentScope() === undefined ? 'GET' : (requestSlot.get()?.method ?? 'GET')
        return redirectTo(target, status ?? (method === 'GET' || method === 'HEAD' ? 302 : 303))
    },
    { away: (to: string, status = 302) => redirectTo(to, status) },
)

/**
 * A redirect to the previous page: the Referer when it is on this site, else the last page the session remembers, else
 * `fallback`, else `/`.
 */
export function back(fallback = '/'): HttpResponse<null> {
    const request = requestSlot.get()
    const referer = request?.header('referer')
    // A Referer or a remembered page that would leave the site (a path such as `//evil.com/x`) is passed over, not an error.
    if (request !== undefined && referer && URL.canParse(referer)) {
        const target = new URL(referer)
        const path = target.host === request.url.host ? siteTarget(`${target.pathname}${target.search}`) : null
        if (path !== null) return redirect(path)
    }
    const previous = sessionBridgeSlot.get()?.previousUrl()
    const remembered = previous ? siteTarget(previous) : null
    if (remembered !== null) return redirect(remembered)
    return redirect(fallback)
}

/** A response written piece by piece. The write function waits when the client is slow. */
export function stream(
    produce: (write: (chunk: string | Uint8Array) => Promise<void>, signal: AbortSignal) => Promise<void>,
    headers: Readonly<Record<string, string>> = { 'content-type': 'application/octet-stream' },
): HttpResponse<null> {
    return new HttpResponse(200, { kind: 'stream', produce }, headers)
}

/** Newline-delimited JSON from an async iterable. */
export function streamJson(items: AsyncIterable<unknown>): HttpResponse<null> {
    return stream(
        async (write) => {
            const { toWire } = await import('./wire.ts')
            for await (const item of items) await write(`${JSON.stringify(toWire(item))}\n`)
        },
        { 'content-type': 'application/x-ndjson' },
    )
}

export interface ServerEvent {
    data: unknown
    event?: string
    id?: string
    retry?: number
}

/** Server-sent events from an async iterable. Ends when the iterable ends or the client leaves. */
export function events(source: AsyncIterable<ServerEvent>): HttpResponse<null> {
    return stream(
        async (write, signal) => {
            for await (const event of source) {
                if (signal.aborted) break
                let message = ''
                if (event.id !== undefined) message += `id: ${event.id}\n`
                if (event.event !== undefined) message += `event: ${event.event}\n`
                if (event.retry !== undefined) message += `retry: ${event.retry}\n`
                const data = typeof event.data === 'string' ? event.data : JSON.stringify(event.data)
                for (const line of data.split('\n')) message += `data: ${line}\n`
                await write(`${message}\n`)
            }
        },
        { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', 'x-accel-buffering': 'no' },
    )
}

/** Sends a file inline. The content type comes from the extension. */
export function file(path: string): HttpResponse<null> {
    return new HttpResponse(200, { kind: 'file', path, downloadName: null })
}

/** Sends a file as a download, named `name` (default: the file's own name). */
export function download(path: string, name?: string): HttpResponse<null> {
    return new HttpResponse(200, { kind: 'file', path, downloadName: name ?? path.split(/[\\/]/).pop() ?? 'download' })
}

/** Wraps a web-standard Response (from a mounted handler). */
export function fromWebResponse(response: Response): HttpResponse<null> {
    const headers: Record<string, string> = {}
    response.headers.forEach((value, name) => {
        headers[name] = value
    })
    return new HttpResponse(response.status, { kind: 'web', response }, headers)
}
