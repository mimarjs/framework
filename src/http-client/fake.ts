// What `http.fake()` installs: answers for outgoing requests by URL pattern, a record of every request (each retry
// included), and assertions about them. A faked request goes through the client as a real one does (headers, retries,
// throw, the trace channel); only the network is replaced.
import assert from 'node:assert/strict'
import { STATUS_CODES } from 'node:http'
import { MimarError } from '../errors/index.ts'
import { ConnectionError, displayUrl, StrayRequestError } from './errors.ts'
import type { TransportRequest, TransportResponse } from './transport.ts'

/** A response the fake answers with: `http.response({ login: 'octocat' })`, `http.response('Not found', 404)`. */
export class FakeResponse {
    readonly status: number
    readonly headers: Readonly<Record<string, string>>
    readonly body: Uint8Array

    constructor(body: unknown = null, status = 200, headers: Readonly<Record<string, string>> = {}) {
        if (!Number.isInteger(status) || status < 100 || status > 599) {
            throw new MimarError('E_HTTP_CLIENT_FAKE', `http.response() takes a status from 100 to 599, not ${status}.`)
        }
        const named = new Headers(headers)
        if (body === null || body === undefined) this.body = new Uint8Array()
        else if (body instanceof Uint8Array) this.body = body
        else if (typeof body === 'string') this.body = new TextEncoder().encode(body)
        else {
            this.body = new TextEncoder().encode(JSON.stringify(body))
            if (!named.has('content-type')) named.set('content-type', 'application/json')
        }
        this.status = status
        this.headers = Object.freeze(Object.fromEntries(named))
    }
}

/** An answer that fails as an unreachable host does: the request rejects with `ConnectionError`. */
export class FailedConnection {
    readonly message: string

    constructor(message = 'the connection was refused') {
        this.message = message
    }
}

/** One answer for a faked request. */
export type FakeAnswer = FakeResponse | FailedConnection

/**
 * Answers in turn: `http.sequence([http.response({}, 500), http.response({ id: 'ch_1' })])`. Once it runs out, a
 * request fails the test, unless `whenEmpty` gives the answer for every later request.
 */
export class ResponseSequence {
    readonly #answers: FakeAnswer[]
    readonly #whenEmpty: FakeAnswer | null

    constructor(answers: readonly FakeAnswer[], options: { readonly whenEmpty?: FakeAnswer } = {}) {
        this.#answers = [...answers]
        this.#whenEmpty = options.whenEmpty ?? null
    }

    /** Whether every answer has been given. */
    get isEmpty(): boolean {
        return this.#answers.length === 0
    }

    /** The next answer. */
    next(request: RecordedRequest): FakeAnswer {
        const answer = this.#answers.shift() ?? this.#whenEmpty
        if (answer === null) {
            throw new MimarError(
                'E_HTTP_CLIENT_SEQUENCE_EMPTY',
                `${request.method} ${displayUrl(request.url)} was answered by an http.sequence() that has no answers left. ` +
                    'Add answers, or give the sequence a whenEmpty answer.',
            )
        }
        return answer
    }
}

/** What a route of `http.fake()` answers with: a response, a failed connection, a sequence, or a function of the request. */
export type FakeRoute = FakeAnswer | ResponseSequence | ((request: RecordedRequest) => FakeAnswer | Promise<FakeAnswer>)

/** Routes by URL pattern. `*` matches anything, and a pattern may match the end of a URL: `'api.github.com/users/*'`. */
export type FakeRoutes = Readonly<Record<string, FakeRoute>>

const decoder = new TextDecoder()

/** Adds routes to a fake: what `http.fake(routes)` calls. */
export const addRoutes = Symbol('addRoutes')
/** Answers one attempt instead of the network. */
export const answerRequest = Symbol('answerRequest')

/** A request the fake received: what the assertions and route functions see. */
export class RecordedRequest {
    readonly method: string
    /** The full URL, query string included. */
    readonly url: string
    readonly headers: Headers
    /** The body as it would have been sent. */
    readonly body: Uint8Array
    readonly #fields: FormData | URLSearchParams | null

    constructor(method: string, url: string, headers: Headers, body: Uint8Array, fields: FormData | URLSearchParams | null) {
        this.method = method
        this.url = url
        this.headers = headers
        this.body = body
        this.#fields = fields
    }

    /** Whether the request has the header `name`, with exactly `value` when one is given. */
    hasHeader(name: string, value?: string): boolean {
        const actual = this.headers.get(name)
        return actual !== null && (value === undefined || actual === value)
    }

    /** The body as text. */
    text(): string {
        return decoder.decode(this.body)
    }

    /** The body parsed as JSON. */
    json<T = unknown>(): T {
        return JSON.parse(this.text()) as T
    }

    /**
     * The fields the request sent: a JSON object's properties, or a form's or multipart body's text fields. A field
     * sent more than once is an array.
     */
    data(): Record<string, unknown> {
        if (this.#fields !== null) {
            const data: Record<string, unknown> = {}
            for (const [key, value] of this.#fields as Iterable<[string, string | Blob]>) {
                if (typeof value !== 'string') continue
                const existing = data[key]
                data[key] = existing === undefined ? value : Array.isArray(existing) ? [...existing, value] : [existing, value]
            }
            return data
        }
        if (this.body.byteLength === 0) return {}
        try {
            const parsed: unknown = this.json()
            return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
        } catch {
            return {}
        }
    }

    /** Whether a multipart body attached a file under `field`, named `filename` when one is given. */
    hasFile(field: string, filename?: string): boolean {
        if (!(this.#fields instanceof FormData)) return false
        return this.#fields.getAll(field).some((value) => value instanceof File && (filename === undefined || value.name === filename))
    }
}

interface Route {
    readonly pattern: string
    readonly matcher: RegExp
    readonly route: FakeRoute
}

function matcherFor(pattern: string): RegExp {
    const escaped = pattern
        .split('*')
        .map((part) => part.replaceAll(/[.+?^${}()|[\]\\]/g, '\\$&'))
        .join('.*')
    return new RegExp(`^.*${escaped}$`, 's')
}

/** The fake of one application: `const outgoing = http.fake({ 'api.github.com/*': http.response({ login: 'octocat' }) })`. */
export class HttpFake {
    readonly #routes: Route[] = []
    readonly #recorded: RecordedRequest[] = []
    #preventStray = false

    /** Makes a request that no route matches fail the test, instead of getting an empty 200 response. */
    preventStrayRequests(): this {
        this.#preventStray = true
        return this
    }

    /** Adds routes after the ones given so far. The first pattern that matches a request answers it. */
    [addRoutes](routes: FakeRoutes): void {
        for (const [pattern, route] of Object.entries(routes)) this.#routes.push({ pattern, matcher: matcherFor(pattern), route })
    }

    /** Every request the fake received (that matches `predicate`), in order, each retry included. */
    sent(predicate?: (request: RecordedRequest) => boolean): RecordedRequest[] {
        return predicate === undefined ? [...this.#recorded] : this.#recorded.filter(predicate)
    }

    /** Fails unless a request matching `predicate` was sent. */
    assertSent(predicate: (request: RecordedRequest) => boolean): void {
        if (this.sent(predicate).length === 0) assert.fail(`Expected a matching request to be sent, but none was. ${this.#summary()}`)
    }

    /** Fails when a request matching `predicate` was sent. */
    assertNotSent(predicate: (request: RecordedRequest) => boolean): void {
        const found = this.sent(predicate)[0]
        if (found !== undefined) assert.fail(`Expected no matching request, but ${found.method} ${found.url} was sent.`)
    }

    /** Fails unless exactly `count` requests were sent. */
    assertSentCount(count: number): void {
        const sent = this.#recorded.length
        if (sent !== count)
            assert.fail(`Expected ${count} request${count === 1 ? '' : 's'} to be sent, but ${sent} were. ${this.#summary()}`)
    }

    /** Fails when any request was sent. */
    assertNothingSent(): void {
        if (this.#recorded.length > 0) assert.fail(`Expected no requests to be sent. ${this.#summary()}`)
    }

    /** Answers one attempt: what the client sends instead of using the network. */
    async [answerRequest](request: TransportRequest): Promise<TransportResponse> {
        const encoded = request.body === null ? null : new Response(request.body)
        const headers = new Headers(request.headers)
        const contentType = encoded?.headers.get('content-type')
        if (contentType && !headers.has('content-type')) headers.set('content-type', contentType)
        const fields = request.body instanceof FormData || request.body instanceof URLSearchParams ? request.body : null
        const body = encoded === null ? new Uint8Array() : await encoded.bytes()
        const recorded = new RecordedRequest(request.method, request.url.href, headers, body, fields)
        this.#recorded.push(recorded)

        const found = this.#routes.find((route) => route.matcher.test(recorded.url))
        let answer: FakeAnswer
        if (found === undefined) {
            if (this.#preventStray) throw new StrayRequestError(request.method, request.url)
            answer = new FakeResponse()
        } else if (found.route instanceof ResponseSequence) answer = found.route.next(recorded)
        else if (typeof found.route === 'function') answer = await found.route(recorded)
        else answer = found.route

        if (answer instanceof FailedConnection) {
            throw new ConnectionError(`The ${request.method} request to ${displayUrl(request.url)} could not connect: ${answer.message}.`)
        }
        if (!(answer instanceof FakeResponse)) {
            throw new MimarError(
                'E_HTTP_CLIENT_FAKE',
                `The http.fake() route '${found?.pattern}' answered with something that is not http.response() or http.failedConnection().`,
            )
        }
        const bytes = answer.body
        return {
            status: answer.status,
            statusText: STATUS_CODES[answer.status] ?? '',
            headers: new Headers(answer.headers),
            url: request.url.href,
            body:
                request.method === 'HEAD'
                    ? null
                    : new ReadableStream<Uint8Array>({
                          start(controller) {
                              if (bytes.byteLength > 0) controller.enqueue(bytes.slice())
                              controller.close()
                          },
                      }),
        }
    }

    #summary(): string {
        if (this.#recorded.length === 0) return 'Nothing was sent.'
        const shown = this.#recorded.slice(0, 10).map((request) => `${request.method} ${request.url}`)
        const more = this.#recorded.length > 10 ? ` and ${this.#recorded.length - 10} more` : ''
        return `Sent: ${shown.join('; ')}${more}.`
    }
}
