// The errors of outgoing requests. A failed status is not an error until `throw()` asks for one; a request that got no
// response always is.
import { MimarError } from '../errors/index.ts'
import { truncate } from '../support/index.ts'
import type { HttpResponse } from './response.ts'

/**
 * A URL as messages show it: without credentials, the query string or the fragment, where API keys and tokens often
 * appear.
 */
export function displayUrl(url: URL | string): string {
    const parsed = typeof url === 'string' ? URL.parse(url) : url
    if (parsed === null) return truncate(String(url))
    return truncate(`${parsed.protocol}//${parsed.host}${parsed.pathname}`, 200)
}

/**
 * A response with a 4xx or 5xx status, turned into an error by `throw()`. `response` is the whole response; the error
 * renders as 500, never as the other service's status.
 */
export class HttpClientError extends MimarError {
    readonly response: HttpResponse

    constructor(response: HttpResponse, method: string, body: string | null = null) {
        const status = `${response.status}${response.statusText === '' ? '' : ` ${response.statusText}`}`
        const excerpt = body === null || body.trim() === '' ? '' : `: ${truncate(body.trim().replaceAll(/\s+/g, ' '), 200)}`
        super('E_HTTP_CLIENT_STATUS', `The ${method} request to ${displayUrl(response.url)} returned ${status}${excerpt}`, {
            context: { status: response.status, url: displayUrl(response.url) },
        })
        this.response = response
    }
}

/**
 * No response arrived: the host could not be reached, TLS failed, the connection broke, or the unit of work ended
 * while the request was waiting. `TimeoutError` is the kind that ran out of time.
 */
export class ConnectionError extends MimarError {
    constructor(message: string, options: { cause?: unknown; code?: string } = {}) {
        super(options.code ?? 'E_HTTP_CLIENT_CONNECTION', message, options.cause === undefined ? {} : { cause: options.cause })
    }
}

/** The request, or a wait for more of a streamed response, took longer than its timeout. */
export class TimeoutError extends ConnectionError {
    constructor(message: string) {
        super(message, { code: 'E_HTTP_CLIENT_TIMEOUT' })
    }
}

/**
 * `http.safe()` refused a URL: its host is, or resolves to, a private, loopback, link-local or metadata address, or a
 * redirect led to one. The request was not sent.
 */
export class BlockedRequestError extends MimarError {
    constructor(url: URL | string, reason: string) {
        super('E_HTTP_CLIENT_BLOCKED', `The request to ${displayUrl(url)} was refused: ${reason}`, {
            context: { url: displayUrl(url) },
        })
    }
}

/** A response from `http.safe()` was larger than its limit; reading stopped there. */
export class ResponseTooLargeError extends MimarError {
    constructor(url: URL | string, limit: number) {
        super('E_HTTP_CLIENT_TOO_LARGE', `The response from ${displayUrl(url)} is larger than the limit of ${limit} bytes.`, {
            context: { url: displayUrl(url), limit },
        })
    }
}

/** A test sent a request that no `http.fake()` route answers, after `preventStrayRequests()`. */
export class StrayRequestError extends MimarError {
    constructor(method: string, url: URL | string) {
        super(
            'E_HTTP_CLIENT_STRAY_REQUEST',
            `The test sent ${method} ${displayUrl(url)}, which no http.fake() route matches, and stray requests are prevented. ` +
                `Add a route for it: http.fake({ '${typeof url === 'string' ? url : `${url.host}${url.pathname}`}': http.response(…) }).`,
        )
    }
}
