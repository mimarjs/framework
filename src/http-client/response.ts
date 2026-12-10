// A response: its status and headers as soon as they arrive, its body when it is read. The body is read once and kept,
// so json(), text() and bytes() can each be called more than once.
import { MimarError } from '../errors/index.ts'
import { displayUrl, HttpClientError, ResponseTooLargeError } from './errors.ts'
import { parseEvents, type ServerSentEvent } from './events.ts'
import type { TransportResponse } from './transport.ts'

/** How a response tells its request that the body is finished, or turns a failed read into the request's error. */
export interface BodyLifecycle {
    /** The body was read to the end, cancelled or failed: the attempt's timer stops. */
    done(): void
    /** The body is about to be streamed: the total timeout becomes a wait between pieces. Returns what each piece calls. */
    streaming(): () => void
    /** The error a failed read becomes: the timeout, the end of the unit of work, or a broken connection. */
    failure(error: unknown): Error
}

/** Ends a response's body without reading it, so its connection is freed: used before a retry. */
export const discardBody = Symbol('discardBody')

interface ResponseInternals {
    readonly method: string
    readonly lifecycle: BodyLifecycle
    /** The most bytes the body may have (`http.safe()`), or null. */
    readonly limit: number | null
}

/** The response to an outgoing request: `const user = await response.json<GitHubUser>()`. */
export class HttpResponse {
    /** The status code: `200`, `404`. */
    readonly status: number
    /** The status text the server sent, which may be empty. */
    readonly statusText: string
    /** Whether the status is 2xx. */
    readonly ok: boolean
    readonly headers: Headers
    /** The URL that answered, after any redirects. */
    readonly url: string
    readonly #method: string
    readonly #lifecycle: BodyLifecycle
    readonly #limit: number | null
    /** The transport's response: its body, and the owner that keeps the body from being cancelled before it is read. */
    readonly #source: TransportResponse
    #reading: Promise<Uint8Array> | null = null
    #buffered: Uint8Array | null = null
    #streamed = false

    constructor(response: TransportResponse, internals: ResponseInternals) {
        this.status = response.status
        this.statusText = response.statusText
        this.ok = response.status >= 200 && response.status < 300
        this.headers = response.headers
        this.url = response.url
        this.#source = response
        this.#method = internals.method
        this.#lifecycle = internals.lifecycle
        this.#limit = internals.limit
        if (response.body === null) {
            this.#buffered = new Uint8Array()
            internals.lifecycle.done()
        }
    }

    /** The body as bytes. */
    bytes(): Promise<Uint8Array> {
        if (this.#buffered !== null) return Promise.resolve(this.#buffered)
        if (this.#streamed) return Promise.reject(this.#usedError('bytes()'))
        this.#reading ??= this.#readAll()
        return this.#reading
    }

    /** The body as text, decoded as UTF-8. */
    async text(): Promise<string> {
        return new TextDecoder().decode(await this.bytes())
    }

    /** The body parsed as JSON. The type parameter says what the service sends; it is not checked. */
    async json<T = unknown>(): Promise<T> {
        const text = await this.text()
        try {
            return JSON.parse(text) as T
        } catch (error) {
            throw new MimarError(
                'E_HTTP_CLIENT_INVALID_JSON',
                `The response from ${displayUrl(this.url)} is not JSON: ${(error as Error).message}. Read it with text() instead.`,
            )
        }
    }

    /**
     * The body as a stream, for a large download or a reply that arrives in pieces. While it streams, the timeout is the
     * longest wait for the next piece rather than for the whole body.
     */
    stream(): ReadableStream<Uint8Array> {
        if (this.#buffered !== null) {
            const bytes = this.#buffered
            return new ReadableStream({
                start(controller) {
                    if (bytes.byteLength > 0) controller.enqueue(bytes)
                    controller.close()
                },
            })
        }
        if (this.#streamed) throw this.#usedError('stream()')
        if (this.#reading !== null) throw this.#usedError('stream()', 'bytes(), text() or json() is already reading its body')
        this.#streamed = true
        const reader = this.#source.body!.getReader()
        const lifecycle = this.#lifecycle
        const touch = lifecycle.streaming()
        const limit = this.#limit
        const url = this.url
        let total = 0
        return new ReadableStream<Uint8Array>({
            async pull(controller) {
                let chunk: Awaited<ReturnType<ReadableStreamDefaultReader<Uint8Array>['read']>>
                try {
                    chunk = await reader.read()
                } catch (error) {
                    lifecycle.done()
                    controller.error(lifecycle.failure(error))
                    return
                }
                if (chunk.done) {
                    lifecycle.done()
                    controller.close()
                    return
                }
                total += chunk.value.byteLength
                if (limit !== null && total > limit) {
                    lifecycle.done()
                    await reader.cancel().catch(() => {})
                    controller.error(new ResponseTooLargeError(url, limit))
                    return
                }
                touch()
                controller.enqueue(chunk.value)
            },
            async cancel(reason) {
                lifecycle.done()
                await reader.cancel(reason).catch(() => {})
            },
        })
    }

    /**
     * The server-sent events of a `text/event-stream` body, each once it is complete:
     * `for await (const event of response.events()) { … }`.
     */
    events(): AsyncIterable<ServerSentEvent> {
        return parseEvents(this.stream())
    }

    /** Throws `HttpClientError` when the status is 4xx or 5xx; otherwise returns the response. */
    throw(): this {
        if (this.status < 400) return this
        throw new HttpClientError(this, this.#method, this.#buffered === null ? null : new TextDecoder().decode(this.#buffered))
    }

    async [discardBody](): Promise<void> {
        if (this.#buffered !== null || this.#streamed || this.#reading !== null) return
        this.#streamed = true
        this.#lifecycle.done()
        await this.#source.body?.cancel().catch(() => {})
    }

    async #readAll(): Promise<Uint8Array> {
        const reader = this.#source.body!.getReader()
        const chunks: Uint8Array[] = []
        let total = 0
        try {
            for (;;) {
                let chunk: Awaited<ReturnType<ReadableStreamDefaultReader<Uint8Array>['read']>>
                try {
                    chunk = await reader.read()
                } catch (error) {
                    throw this.#lifecycle.failure(error)
                }
                if (chunk.done) break
                total += chunk.value.byteLength
                if (this.#limit !== null && total > this.#limit) {
                    await reader.cancel().catch(() => {})
                    throw new ResponseTooLargeError(this.url, this.#limit)
                }
                chunks.push(chunk.value)
            }
        } finally {
            this.#lifecycle.done()
        }
        const bytes = new Uint8Array(total)
        let offset = 0
        for (const chunk of chunks) {
            bytes.set(chunk, offset)
            offset += chunk.byteLength
        }
        this.#buffered = bytes
        return bytes
    }

    #usedError(method: string, reason = 'stream() has already taken its body'): MimarError {
        return new MimarError(
            'E_HTTP_CLIENT_BODY_USED',
            `${method} cannot read the response from ${displayUrl(this.url)}: ${reason}. Read a body one way only.`,
        )
    }
}
