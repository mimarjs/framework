// `http`: the client every request starts from, plus concurrency and the test fake. It reads the current application
// only when a request is sent, so clients built at boot are faked in tests like any other.
import { MimarError } from '../errors/index.ts'
import { currentApplication } from '../scope/index.ts'
import type { DurationInput } from '../support/index.ts'
import { map } from '../task/index.ts'
import type { HttpQueryOptions, HttpRequestOptions } from './body.ts'
import { HttpClient, type HttpRetryOptions, type HttpSafeOptions } from './client.ts'
import { type FakeAnswer, FailedConnection, FakeResponse, type FakeRoutes, type HttpFake, ResponseSequence } from './fake.ts'
import { HttpClientManager } from './manager.ts'
import type { HttpResponse } from './response.ts'

const root = new HttpClient()

/** Options of `http.pool()`. */
export interface HttpPoolOptions {
    /** How many requests run at once. Default 10. */
    readonly concurrency?: number
}

/**
 * Runs the request functions concurrently, at most `concurrency` at a time, and returns their results in order. The
 * first failure stops new requests from starting and is thrown once the running ones have settled.
 */
function pool<T extends readonly unknown[] | []>(
    requests: { readonly [K in keyof T]: () => Promise<T[K]> },
    options: HttpPoolOptions = {},
): Promise<{ -readonly [K in keyof T]: T[K] }> {
    const concurrency = options.concurrency ?? 10
    if (!Number.isInteger(concurrency) || concurrency < 1) {
        throw new MimarError('E_HTTP_CLIENT_POOL', `http.pool() needs a concurrency of at least 1, not ${concurrency}.`)
    }
    // map() keeps the order of the requests, so each result is the awaited type of its function.
    return map(requests as readonly (() => Promise<unknown>)[], { concurrency }, (request) => request()) as Promise<{
        -readonly [K in keyof T]: T[K]
    }>
}

export const http = Object.freeze({
    /** Sends a GET request: `await http.get('https://api.github.com/users/octocat', { query: { per_page: 5 } })`. */
    get: (url: string, options?: HttpQueryOptions): Promise<HttpResponse> => root.get(url, options),
    /** Sends a HEAD request. */
    head: (url: string, options?: HttpQueryOptions): Promise<HttpResponse> => root.head(url, options),
    /** Sends a POST request: `await http.post(url, { json: { name: 'Ada' } })`. Also `form`, `multipart` and `body`. */
    post: (url: string, options?: HttpRequestOptions): Promise<HttpResponse> => root.post(url, options),
    /** Sends a PUT request. */
    put: (url: string, options?: HttpRequestOptions): Promise<HttpResponse> => root.put(url, options),
    /** Sends a PATCH request. */
    patch: (url: string, options?: HttpRequestOptions): Promise<HttpResponse> => root.patch(url, options),
    /** Sends a DELETE request. */
    delete: (url: string, options?: HttpRequestOptions): Promise<HttpResponse> => root.delete(url, options),

    /** A client whose relative URLs start from `url`. */
    baseUrl: (url: string): HttpClient => root.baseUrl(url),
    /** A client that sends these headers with every request. */
    withHeaders: (headers: Readonly<Record<string, string>>): HttpClient => root.withHeaders(headers),
    /** A client that sends `Authorization: Bearer <token>`, or another scheme given as `type`. */
    withToken: (token: string, type?: string): HttpClient => root.withToken(token, type),
    /** A client that sends HTTP basic authentication. */
    withBasicAuth: (username: string, password: string): HttpClient => root.withBasicAuth(username, password),
    /** A client that asks for JSON. */
    acceptJson: (): HttpClient => root.acceptJson(),
    /** A client whose attempts may each take `duration`. Default 30 seconds. */
    timeout: (duration: DurationInput): HttpClient => root.timeout(duration),
    /** A client that tries failed requests again: `http.retry(3, '200ms')`. */
    retry: (times: number, backoff?: DurationInput | readonly DurationInput[], options?: HttpRetryOptions): HttpClient =>
        root.retry(times, backoff, options),
    /** A client whose 4xx and 5xx responses reject with `HttpClientError`. */
    throw: (): HttpClient => root.throw(),
    /** A client for URLs that users supply: private, loopback, link-local and metadata addresses are refused. */
    safe: (options?: HttpSafeOptions): HttpClient => root.safe(options),

    pool,

    /**
     * Fakes outgoing requests for the current application (a test): routes by URL pattern, each answered by a response,
     * a sequence, a failed connection or a function. A request no route matches gets an empty 200 response, or fails
     * after `preventStrayRequests()`. Calling it again adds routes to the same fake.
     */
    fake: (routes?: FakeRoutes): HttpFake => currentApplication('http.fake()').resolve(HttpClientManager).fake(routes),
    /** A faked response: a string or bytes as the body, anything else as JSON. */
    response: (body?: unknown, status?: number, headers?: Readonly<Record<string, string>>): FakeResponse =>
        new FakeResponse(body, status, headers),
    /** Faked answers given in turn; after the last, `whenEmpty` answers, or the request fails the test. */
    sequence: (answers: readonly FakeAnswer[], options?: { readonly whenEmpty?: FakeAnswer }): ResponseSequence =>
        new ResponseSequence(answers, options),
    /** A faked answer that fails as an unreachable host does, with `ConnectionError`. */
    failedConnection: (message?: string): FailedConnection => new FailedConnection(message),
})
