import diagnostics from 'node:diagnostics_channel';
import { type DurationInput, type SizeInput } from '../support/index.ts';
import { type HttpQueryOptions, type HttpRequestOptions } from './body.ts';
import { HttpResponse } from './response.ts';
/** What `mimar:httpClient.request` publishes for each attempt of an outgoing request. */
export interface HttpClientRequestEvent {
    readonly method: string;
    /** The full URL. Subscribers that record it should leave out the query string, where keys often appear. */
    readonly url: string;
    /** The outgoing headers. A `start` subscriber may add one (a tracer adds `traceparent`) before the request is sent. */
    readonly headers: Headers;
    /** 1 for the first attempt, 2 for the first retry, … */
    readonly attempt: number;
    /** The response's status, once it has arrived. */
    status: number | null;
}
/** Traces every attempt of an outgoing request: subscribe with `diagnostics.tracingChannel('mimar:httpClient.request')`. */
export declare const httpClientRequestChannel: diagnostics.TracingChannel<HttpClientRequestEvent, HttpClientRequestEvent>;
/** Options of `retry()`. */
export interface HttpRetryOptions {
    /**
     * Whether to try again after this failure. `response` is null when no response arrived. Default: retry a connection
     * failure, a timeout, and a 4xx or 5xx response.
     */
    readonly when?: (error: Error, response: HttpResponse | null) => boolean;
}
/** Options of `safe()`. */
export interface HttpSafeOptions {
    /** The largest response body to read. Default `'10mb'`. */
    readonly maxResponseSize?: SizeInput;
}
/** Sends requests: `http.get(url)`, or a configured client such as `http.baseUrl('https://api.github.com').withToken(token)`. */
export declare class HttpClient {
    #private;
    /** Resolves relative URLs against `url`: `http.baseUrl('https://api.github.com').get('/user/repos')`. */
    baseUrl(url: string): HttpClient;
    /** Adds headers to every request; each replaces an earlier header of the same name. */
    withHeaders(headers: Readonly<Record<string, string>>): HttpClient;
    /** Sends `Authorization: Bearer <token>`, or another scheme given as `type`. */
    withToken(token: string, type?: string): HttpClient;
    /** Sends HTTP basic authentication. */
    withBasicAuth(username: string, password: string): HttpClient;
    /** Asks for JSON: `Accept: application/json`. */
    acceptJson(): HttpClient;
    /** How long each attempt may take, response body included. Default 30 seconds. */
    timeout(duration: DurationInput): HttpClient;
    /**
     * Tries a failed request again, `times` attempts in all, waiting `backoff` between them (one duration, or one per
     * retry with the last repeating). A 429 or 503 response's Retry-After header lengthens the wait, or ends the retries
     * when it is longer than the timeout. Retry only requests that are safe to repeat.
     */
    retry(times: number, backoff?: DurationInput | readonly DurationInput[], options?: HttpRetryOptions): HttpClient;
    /** Makes a 4xx or 5xx response reject with `HttpClientError`, after any retries. */
    throw(): HttpClient;
    /**
     * A client for URLs that users supply (webhooks, link previews). It refuses hosts that are, or resolve to, private,
     * loopback, link-local or metadata addresses, connects only to the address it checked, checks every redirect the
     * same way, and stops reading a response larger than `maxResponseSize`.
     */
    safe(options?: HttpSafeOptions): HttpClient;
    /** Sends a GET request: `http.get(url, { query: { page: 2 } })`. */
    get(url: string, options?: HttpQueryOptions): Promise<HttpResponse>;
    /** Sends a HEAD request. */
    head(url: string, options?: HttpQueryOptions): Promise<HttpResponse>;
    /** Sends a POST request: `http.post(url, { json: { name: 'Ada' } })`. */
    post(url: string, options?: HttpRequestOptions): Promise<HttpResponse>;
    /** Sends a PUT request. */
    put(url: string, options?: HttpRequestOptions): Promise<HttpResponse>;
    /** Sends a PATCH request. */
    patch(url: string, options?: HttpRequestOptions): Promise<HttpResponse>;
    /** Sends a DELETE request. */
    delete(url: string, options?: HttpRequestOptions): Promise<HttpResponse>;
}
