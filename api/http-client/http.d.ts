import type { DurationInput } from '../support/index.ts';
import type { HttpQueryOptions, HttpRequestOptions } from './body.ts';
import { HttpClient, type HttpRetryOptions, type HttpSafeOptions } from './client.ts';
import { type FakeAnswer, FailedConnection, FakeResponse, type FakeRoutes, type HttpFake, ResponseSequence } from './fake.ts';
import type { HttpResponse } from './response.ts';
/** Options of `http.pool()`. */
export interface HttpPoolOptions {
    /** How many requests run at once. Default 10. */
    readonly concurrency?: number;
}
/**
 * Runs the request functions concurrently, at most `concurrency` at a time, and returns their results in order. The
 * first failure stops new requests from starting and is thrown once the running ones have settled.
 */
declare function pool<T extends readonly unknown[] | []>(requests: {
    readonly [K in keyof T]: () => Promise<T[K]>;
}, options?: HttpPoolOptions): Promise<{
    -readonly [K in keyof T]: T[K];
}>;
export declare const http: Readonly<{
    /** Sends a GET request: `await http.get('https://api.github.com/users/octocat', { query: { per_page: 5 } })`. */
    get: (url: string, options?: HttpQueryOptions) => Promise<HttpResponse>;
    /** Sends a HEAD request. */
    head: (url: string, options?: HttpQueryOptions) => Promise<HttpResponse>;
    /** Sends a POST request: `await http.post(url, { json: { name: 'Ada' } })`. Also `form`, `multipart` and `body`. */
    post: (url: string, options?: HttpRequestOptions) => Promise<HttpResponse>;
    /** Sends a PUT request. */
    put: (url: string, options?: HttpRequestOptions) => Promise<HttpResponse>;
    /** Sends a PATCH request. */
    patch: (url: string, options?: HttpRequestOptions) => Promise<HttpResponse>;
    /** Sends a DELETE request. */
    delete: (url: string, options?: HttpRequestOptions) => Promise<HttpResponse>;
    /** A client whose relative URLs start from `url`. */
    baseUrl: (url: string) => HttpClient;
    /** A client that sends these headers with every request. */
    withHeaders: (headers: Readonly<Record<string, string>>) => HttpClient;
    /** A client that sends `Authorization: Bearer <token>`, or another scheme given as `type`. */
    withToken: (token: string, type?: string) => HttpClient;
    /** A client that sends HTTP basic authentication. */
    withBasicAuth: (username: string, password: string) => HttpClient;
    /** A client that asks for JSON. */
    acceptJson: () => HttpClient;
    /** A client whose attempts may each take `duration`. Default 30 seconds. */
    timeout: (duration: DurationInput) => HttpClient;
    /** A client that tries failed requests again: `http.retry(3, '200ms')`. */
    retry: (times: number, backoff?: DurationInput | readonly DurationInput[], options?: HttpRetryOptions) => HttpClient;
    /** A client whose 4xx and 5xx responses reject with `HttpClientError`. */
    throw: () => HttpClient;
    /** A client for URLs that users supply: private, loopback, link-local and metadata addresses are refused. */
    safe: (options?: HttpSafeOptions) => HttpClient;
    pool: typeof pool;
    /**
     * Fakes outgoing requests for the current application (a test): routes by URL pattern, each answered by a response,
     * a sequence, a failed connection or a function. A request no route matches gets an empty 200 response, or fails
     * after `preventStrayRequests()`. Calling it again adds routes to the same fake.
     */
    fake: (routes?: FakeRoutes) => HttpFake;
    /** A faked response: a string or bytes as the body, anything else as JSON. */
    response: (body?: unknown, status?: number, headers?: Readonly<Record<string, string>>) => FakeResponse;
    /** Faked answers given in turn; after the last, `whenEmpty` answers, or the request fails the test. */
    sequence: (answers: readonly FakeAnswer[], options?: {
        readonly whenEmpty?: FakeAnswer;
    }) => ResponseSequence;
    /** A faked answer that fails as an unreachable host does, with `ConnectionError`. */
    failedConnection: (message?: string) => FailedConnection;
}>;
export {};
