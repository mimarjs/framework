// What sends one prepared request and returns the response's head and body: the built-in fetch, the safe transport
// (src/http-client/safe.ts) and the fake all have this shape, so the client's retries, timeouts and errors are the same
// for each.
import { ConnectionError } from './errors.ts'

/** A request body as the transports take it. Every kind but a stream can be sent again (retries, 307 and 308 redirects). */
export type BodyValue = string | Uint8Array | Blob | FormData | URLSearchParams | ReadableStream<Uint8Array>

/** One attempt of a request, ready to send. */
export interface TransportRequest {
    readonly method: string
    readonly url: URL
    readonly headers: Headers
    readonly body: BodyValue | null
    /** Aborts the attempt: its timeout, or the end of the unit of work. */
    readonly signal: AbortSignal
}

/** The head of a response, and its body as a stream. */
export interface TransportResponse {
    readonly status: number
    readonly statusText: string
    readonly headers: Headers
    /** The URL that answered, after any redirects. */
    readonly url: string
    readonly body: ReadableStream<Uint8Array> | null
    /**
     * What must stay reachable while the body waits to be read. Fetch cancels the unread body of a `Response` that is
     * garbage collected, which leaves an empty body to read later, so the fetch transport gives its `Response` here.
     */
    readonly owner?: object
}

export type Transport = (request: TransportRequest) => Promise<TransportResponse>

/**
 * Sends through the built-in fetch, which follows up to 20 redirects and decodes gzip, deflate, Brotli and Zstandard
 * bodies. Its connect timeout is undici's: 10 seconds.
 */
export const fetchTransport: Transport = async (request) => {
    const response = await fetch(request.url, {
        method: request.method,
        headers: request.headers,
        body: request.body,
        signal: request.signal,
        redirect: 'follow',
        // A stream body needs half duplex; fetch refuses it otherwise.
        ...(request.body instanceof ReadableStream ? { duplex: 'half' as const } : {}),
    })
    return {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
        url: response.url === '' ? request.url.href : response.url,
        body: response.body,
        owner: response,
    }
}

/** The underlying reason of a failure from fetch (`fetch failed` wraps it) or from a socket, for messages. */
export function failureReason(error: unknown): string {
    let current: unknown = error
    for (let depth = 0; depth < 4 && current instanceof Error; depth++) {
        if (current instanceof ConnectionError) return current.message
        const cause: unknown = current.cause
        if (!(cause instanceof Error)) break
        current = cause
    }
    if (current instanceof AggregateError && current.errors[0] instanceof Error) current = current.errors[0]
    if (current instanceof Error) {
        const code = (current as Error & { code?: unknown }).code
        return typeof code === 'string' && !current.message.includes(code) ? `${current.message} (${code})` : current.message
    }
    return String(current)
}
