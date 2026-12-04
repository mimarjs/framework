import type { IncomingMessage } from 'node:http';
import { type Handler, type Method, type ResolvedRoute } from './types.ts';
/** A body that has not been read yet: the Node request, or a web stream, or bytes in tests. */
export type BodySource = AsyncIterable<Uint8Array> | null;
export interface RequestInit {
    method: Method;
    url: URL;
    headers: Headers;
    ip: string;
    id: string;
    signal: AbortSignal;
    body: BodySource;
    raw: IncomingMessage | null;
}
/** Parses JSON, refusing prototype keys and nesting deeper than `depth`. */
export declare function parseJsonBody(text: string, depth: number): unknown;
export declare class HttpRequest<Params = {}> {
    #private;
    readonly method: Method;
    /** The URL as the client asked for it; scheme and host come from trusted proxies' headers when there are any. */
    readonly url: URL;
    readonly path: string;
    readonly headers: Headers;
    readonly id: string;
    readonly ip: string;
    /** Aborted when the client goes away, the route times out or the unit of work ends. */
    readonly signal: AbortSignal;
    /** The Node request, when there is one (not for `app.fetch` or in-process tests). */
    readonly raw: IncomingMessage | null;
    constructor(init: RequestInit);
    /** The kernel attaches the matched route and its parameters. */
    static attachRoute(request: HttpRequest<unknown>, route: ResolvedRoute, params: Readonly<Record<string, string>>): void;
    /** The callbacks registered with `onFinish`, for the kernel to run after the response. */
    static finishCallbacks(request: HttpRequest<unknown>): readonly (() => void | Promise<void>)[];
    get params(): Params;
    /** The route this request matched, or null (404s and the health route). */
    get route(): ResolvedRoute | null;
    param(name: keyof Params & string): string;
    /** The parameter as an integer; a value that is not one is a 404, so a mangled URL is "not found", not a crash. */
    paramInt(name: keyof Params & string): number;
    header(name: string): string | null;
    cookie(name: string): string | null;
    bearerToken(): string | null;
    isSecure(): boolean;
    /** The body is JSON. */
    isJson(): boolean;
    /** The client's preferred response type is JSON. */
    wantsJson(): boolean;
    /** The client expects JSON back: it asked for it, or it is a script that did not ask for HTML. */
    expectsJson(): boolean;
    /** The best of `types` for the Accept header, or null when none is acceptable. No Accept header accepts anything. */
    accepts(...types: string[]): string | null;
    isInertia(): boolean;
    isPrefetch(): boolean;
    /** Whether the URL carries a valid signature that has not expired (`signedRoute`, `temporarySignedRoute`). */
    hasValidSignature(): boolean;
    /** Whether this request was routed to one of `handlers`. */
    routeIs(...handlers: Handler<any>[]): boolean;
    /** Runs `callback` after the response has been sent. */
    onFinish(callback: () => void | Promise<void>): void;
    /** The raw body, read once, within the route's size limit. */
    bytes(): Promise<Uint8Array>;
    text(): Promise<string>;
    /** The raw parsed JSON body, unvalidated: for webhooks. Objects have no prototype; prototype keys are refused. */
    json<T = unknown>(): Promise<T>;
    /** The body as a stream, for proxies. Can be read once, instead of the other body methods. */
    stream(): ReadableStream<Uint8Array>;
}
/** The current request, for helpers that need it (`url.current()`, `redirectRoute`). */
export declare const requestSlot: import("../scope/scope.ts").ScopeSlot<HttpRequest<unknown>>;
/** The request of the current scope, or an error naming `helper` when there is none (a command, a job). */
export declare function currentRequest(helper: string): HttpRequest<unknown>;
