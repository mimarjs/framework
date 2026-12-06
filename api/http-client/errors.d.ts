import { MimarError } from '../errors/index.ts';
import type { HttpResponse } from './response.ts';
/**
 * A URL as messages show it: without credentials, the query string or the fragment, where API keys and tokens often
 * appear.
 */
export declare function displayUrl(url: URL | string): string;
/**
 * A response with a 4xx or 5xx status, turned into an error by `throw()`. `response` is the whole response; the error
 * renders as 500, never as the other service's status.
 */
export declare class HttpClientError extends MimarError {
    readonly response: HttpResponse;
    constructor(response: HttpResponse, method: string, body?: string | null);
}
/**
 * No response arrived: the host could not be reached, TLS failed, the connection broke, or the unit of work ended
 * while the request was waiting. `TimeoutError` is the kind that ran out of time.
 */
export declare class ConnectionError extends MimarError {
    constructor(message: string, options?: {
        cause?: unknown;
        code?: string;
    });
}
/** The request, or a wait for more of a streamed response, took longer than its timeout. */
export declare class TimeoutError extends ConnectionError {
    constructor(message: string);
}
/**
 * `http.safe()` refused a URL: its host is, or resolves to, a private, loopback, link-local or metadata address, or a
 * redirect led to one. The request was not sent.
 */
export declare class BlockedRequestError extends MimarError {
    constructor(url: URL | string, reason: string);
}
/** A response from `http.safe()` was larger than its limit; reading stopped there. */
export declare class ResponseTooLargeError extends MimarError {
    constructor(url: URL | string, limit: number);
}
/** A test sent a request that no `http.fake()` route answers, after `preventStrayRequests()`. */
export declare class StrayRequestError extends MimarError {
    constructor(method: string, url: URL | string);
}
