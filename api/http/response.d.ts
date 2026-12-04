import type { JsonValue } from '../support/index.ts';
import type { CookieOptions, ResponseCookie } from './cookies.ts';
export type ResponseBody = {
    readonly kind: 'empty';
} | {
    readonly kind: 'text';
    readonly text: string;
} | {
    readonly kind: 'bytes';
    readonly bytes: Uint8Array;
} | {
    readonly kind: 'json';
    readonly value: unknown;
} | {
    readonly kind: 'stream';
    readonly produce: (write: (chunk: string | Uint8Array) => Promise<void>, signal: AbortSignal) => Promise<void>;
} | {
    readonly kind: 'file';
    readonly path: string;
    readonly downloadName: string | null;
} | {
    readonly kind: 'web';
    readonly response: Response;
};
/** What a response asks the session to remember for the next request. Applied by startSession(). */
export type SessionIntent = {
    readonly kind: 'flash';
    readonly key: string;
    readonly value: JsonValue;
} | {
    readonly kind: 'errors';
    readonly errors: Readonly<Record<string, readonly string[]>>;
    readonly bag: string;
} | {
    readonly kind: 'input';
    readonly except: readonly string[];
};
interface Extras {
    readonly cookies: readonly ResponseCookie[];
    readonly session: readonly SessionIntent[];
}
export declare class HttpResponse {
    #private;
    readonly statusCode: number;
    readonly headers: Readonly<Record<string, string>>;
    readonly body: ResponseBody;
    /** Cookies to set (and to clear, with a past expiry). */
    readonly cookies: readonly ResponseCookie[];
    /** What to flash to the session for the next request. */
    readonly session: readonly SessionIntent[];
    constructor(statusCode: number, body: ResponseBody, headers?: Readonly<Record<string, string>>, extras?: Partial<Extras>);
    /** A copy that sets a cookie. Encrypted by encryptCookies() unless `raw` is set. */
    cookie(name: string, value: string, options?: CookieOptions): HttpResponse;
    /** A copy that clears a cookie. */
    withoutCookie(name: string, options?: Pick<CookieOptions, 'path' | 'domain'>): HttpResponse;
    /** Flashes a value to the session for the next request: `redirect('/').with('status', 'Saved.')`. */
    with(key: string, value: JsonValue): HttpResponse;
    /** Flashes validation errors for the next request (the form shows them). */
    withErrors(errors: Readonly<Record<string, string | readonly string[]>>, bag?: string): HttpResponse;
    /** Flashes the request's input for the next request (the form refills itself). Password fields are never flashed. */
    withInput(except?: readonly string[]): HttpResponse;
    /** A copy with another status. */
    status(code: number): HttpResponse;
    /** A copy with a header set (names are case-insensitive). */
    header(name: string, value: string): HttpResponse;
    /** A copy with several headers set, in one step. */
    withHeaders(headers: Readonly<Record<string, string>>): HttpResponse;
    /** A copy without a header. */
    withoutHeader(name: string): HttpResponse;
    /** For a redirect: a copy with query parameters added to the target. */
    withQuery(query: Readonly<Record<string, string | number | boolean>>): HttpResponse;
    /** For a redirect: a copy with a fragment on the target. */
    withFragment(fragment: string): HttpResponse;
}
/** A JSON response. The data goes through the wire rules (`toWire`) when it is sent. */
export declare function json(data: unknown, status?: number): HttpResponse;
/** 201 Created, with an optional Location. */
export declare function created(data?: unknown, location?: string): HttpResponse;
export declare function noContent(): HttpResponse;
export declare function text(body: string, status?: number): HttpResponse;
/** Renders a view (a function returning markup) as an HTML response: `view(posts.index, posts)`. */
export declare function view<A extends unknown[]>(render: (...args: A) => {
    toString(): string;
}, ...args: A): HttpResponse;
/** An HTML response. Build the markup with the `html` view helper, which escapes values. */
export declare function html(body: string | {
    toString(): string;
}, status?: number): HttpResponse;
/** A redirect to a path on this site: 302, or 303 after a non-GET request so the browser follows with GET. */
export declare const redirect: {
    (to: string, status?: number): HttpResponse;
    /** A redirect to another site, on purpose. */
    away(to: string, status?: number): HttpResponse;
};
/**
 * A redirect to the previous page: the Referer when it is on this site, else the last page the session remembers, else
 * `fallback`, else `/`.
 */
export declare function back(fallback?: string): HttpResponse;
/** A response written piece by piece. The write function waits when the client is slow. */
export declare function stream(produce: (write: (chunk: string | Uint8Array) => Promise<void>, signal: AbortSignal) => Promise<void>, headers?: Readonly<Record<string, string>>): HttpResponse;
/** Newline-delimited JSON from an async iterable. */
export declare function streamJson(items: AsyncIterable<unknown>): HttpResponse;
export interface ServerEvent {
    data: unknown;
    event?: string;
    id?: string;
    retry?: number;
}
/** Server-sent events from an async iterable. Ends when the iterable ends or the client leaves. */
export declare function events(source: AsyncIterable<ServerEvent>): HttpResponse;
/** Sends a file inline. The content type comes from the extension. */
export declare function file(path: string): HttpResponse;
/** Sends a file as a download, named `name` (default: the file's own name). */
export declare function download(path: string, name?: string): HttpResponse;
/** Wraps a web-standard Response (from a mounted handler). */
export declare function fromWebResponse(response: Response): HttpResponse;
export {};
