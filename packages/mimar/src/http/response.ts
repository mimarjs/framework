// Responses. Every response is immutable: each modifier returns a new one.
import { MimarError } from '../errors/index.ts'
import { currentScope } from '../scope/index.ts'
import { requestSlot } from './request.ts'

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

export class HttpResponse {
    readonly statusCode: number
    readonly headers: Readonly<Record<string, string>>
    readonly body: ResponseBody

    constructor(statusCode: number, body: ResponseBody, headers: Readonly<Record<string, string>> = {}) {
        if (!Number.isInteger(statusCode) || statusCode < 100 || statusCode > 599) {
            throw new MimarError('E_INVALID_STATUS', `${statusCode} is not an HTTP status. Use a whole number from 100 to 599.`)
        }
        this.statusCode = statusCode
        this.body = body
        this.headers = Object.freeze(Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value])))
    }

    /** A copy with another status. */
    status(code: number): HttpResponse {
        return new HttpResponse(code, this.body, this.headers)
    }

    /** A copy with a header set (names are case-insensitive). */
    header(name: string, value: string): HttpResponse {
        if (/[\r\n]/.test(name) || /[\r\n]/.test(value)) {
            throw new MimarError(
                'E_INVALID_HEADER',
                `The header "${name.replace(/[\r\n]/g, '')}" contains a line break, which would let a client split the response.`,
            )
        }
        return new HttpResponse(this.statusCode, this.body, { ...this.headers, [name.toLowerCase()]: value })
    }

    /** A copy with several headers set, in one step. */
    withHeaders(headers: Readonly<Record<string, string>>): HttpResponse {
        const merged: Record<string, string> = { ...this.headers }
        for (const [name, value] of Object.entries(headers)) {
            if (/[\r\n]/.test(name) || /[\r\n]/.test(value)) {
                throw new MimarError(
                    'E_INVALID_HEADER',
                    `The header "${name.replace(/[\r\n]/g, '')}" contains a line break, which would let a client split the response.`,
                )
            }
            merged[name.toLowerCase()] = value
        }
        return new HttpResponse(this.statusCode, this.body, merged)
    }

    /** A copy without a header. */
    withoutHeader(name: string): HttpResponse {
        const { [name.toLowerCase()]: _removed, ...rest } = this.headers
        return new HttpResponse(this.statusCode, this.body, rest)
    }

    /** For a redirect: a copy with query parameters added to the target. */
    withQuery(query: Readonly<Record<string, string | number | boolean>>): HttpResponse {
        const location = this.headers.location
        if (location === undefined) throw new MimarError('E_NOT_A_REDIRECT', 'withQuery() applies to redirects only.')
        const target = new URL(location, 'http://placeholder')
        for (const [key, value] of Object.entries(query)) target.searchParams.set(key, String(value))
        return this.header('location', location.startsWith('http') ? target.toString() : `${target.pathname}${target.search}${target.hash}`)
    }

    /** For a redirect: a copy with a fragment on the target. */
    withFragment(fragment: string): HttpResponse {
        const location = this.headers.location
        if (location === undefined) throw new MimarError('E_NOT_A_REDIRECT', 'withFragment() applies to redirects only.')
        return this.header('location', `${location.split('#')[0]}#${fragment.replace(/^#/, '')}`)
    }
}

/** A JSON response. The data goes through the wire rules (`toWire`) when it is sent. */
export function json(data: unknown, status = 200): HttpResponse {
    return new HttpResponse(status, { kind: 'json', value: data }, { 'content-type': 'application/json; charset=utf-8' })
}

/** 201 Created, with an optional Location. */
export function created(data?: unknown, location?: string): HttpResponse {
    const response = data === undefined ? new HttpResponse(201, { kind: 'empty' }) : json(data, 201)
    return location === undefined ? response : response.header('location', location)
}

export function noContent(): HttpResponse {
    return new HttpResponse(204, { kind: 'empty' })
}

export function text(body: string, status = 200): HttpResponse {
    return new HttpResponse(status, { kind: 'text', text: body }, { 'content-type': 'text/plain; charset=utf-8' })
}

/** An HTML response. Build the markup with the `html` view helper, which escapes values. */
export function html(body: string | { toString(): string }, status = 200): HttpResponse {
    return new HttpResponse(status, { kind: 'text', text: String(body) }, { 'content-type': 'text/html; charset=utf-8' })
}

function sameOriginTarget(to: string): void {
    if (!/^[a-z][a-z0-9+.-]*:|^\/\//i.test(to)) return
    const request = requestSlot.get()
    const target = new URL(to, request?.url ?? 'http://localhost')
    if (request !== undefined && target.host === request.url.host) return
    throw new MimarError(
        'E_EXTERNAL_REDIRECT',
        `redirect() refuses to send the client to another site (${target.host}), so an attacker cannot use your links to redirect people. If you mean it, use redirect.away(url).`,
    )
}

function redirectTo(to: string, status: number): HttpResponse {
    if (![301, 302, 303, 307, 308].includes(status)) {
        throw new MimarError('E_INVALID_STATUS', `A redirect status is 301, 302, 303, 307 or 308, not ${status}.`)
    }
    return new HttpResponse(status, { kind: 'empty' }, { location: to })
}

/** A redirect to a path on this site: 302, or 303 after a non-GET request so the browser follows with GET. */
export const redirect: {
    (to: string, status?: number): HttpResponse
    /** A redirect to another site, on purpose. */
    away(to: string, status?: number): HttpResponse
} = Object.assign(
    (to: string, status?: number) => {
        sameOriginTarget(to)
        const method = currentScope() === undefined ? 'GET' : (requestSlot.get()?.method ?? 'GET')
        return redirectTo(to, status ?? (method === 'GET' || method === 'HEAD' ? 302 : 303))
    },
    { away: (to: string, status = 302) => redirectTo(to, status) },
)

/** A response written piece by piece. The write function waits when the client is slow. */
export function stream(
    produce: (write: (chunk: string | Uint8Array) => Promise<void>, signal: AbortSignal) => Promise<void>,
    headers: Readonly<Record<string, string>> = { 'content-type': 'application/octet-stream' },
): HttpResponse {
    return new HttpResponse(200, { kind: 'stream', produce }, headers)
}

/** Newline-delimited JSON from an async iterable. */
export function streamJson(items: AsyncIterable<unknown>): HttpResponse {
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
export function events(source: AsyncIterable<ServerEvent>): HttpResponse {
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
export function file(path: string): HttpResponse {
    return new HttpResponse(200, { kind: 'file', path, downloadName: null })
}

/** Sends a file as a download, named `name` (default: the file's own name). */
export function download(path: string, name?: string): HttpResponse {
    return new HttpResponse(200, { kind: 'file', path, downloadName: name ?? path.split(/[\\/]/).pop() ?? 'download' })
}

/** Wraps a web-standard Response (from a mounted handler). */
export function fromWebResponse(response: Response): HttpResponse {
    const headers: Record<string, string> = {}
    response.headers.forEach((value, name) => {
        headers[name] = value
    })
    return new HttpResponse(response.status, { kind: 'web', response }, headers)
}
