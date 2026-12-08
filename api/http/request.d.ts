import type { IncomingMessage } from 'node:http';
import { type DurationInput, type SizeInput } from '../support/index.ts';
import type { Output, Shape } from '../validation/index.ts';
import { type Handler, type Method, type ResolvedRoute, type Validates } from './types.ts';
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
/** How much body may be read before the request is routed, and for how long: from the routes the request may reach. */
export interface BodyLimitBeforeRouting {
    readonly body: SizeInput;
    readonly timeout: DurationInput | false;
}
/** A size limit in bytes: `'2mb'` or a number. */
export declare function sizeBytes(size: SizeInput): number;
/** The media type of a Content-Type header, lower-cased and without its parameters: `application/json`. */
export declare function mediaTypeOf(header: string | null): string;
/**
 * Refuses, with 415, a JSON or form body whose Content-Type declares a charset other than UTF-8: it is read as UTF-8,
 * so any character outside ASCII would come out as another.
 */
export declare function checkCharset(header: string | null): void;
/** Whether a media type is JSON: `application/json`, or a type with the `+json` suffix. */
export declare function isJsonType(type: string): boolean;
/** Parses JSON into objects without a prototype, refusing the `__proto__` key and nesting deeper than `depth`. */
export declare function parseJsonBody(text: string, depth: number): unknown;
export declare class HttpRequest<Params = {}> {
    #private;
    /** The URL as the client asked for it; scheme and host come from trusted proxies' headers when there are any. */
    readonly url: URL;
    readonly headers: Headers;
    readonly id: string;
    readonly ip: string;
    /** Aborted when the client goes away, the route times out or the unit of work ends. */
    readonly signal: AbortSignal;
    /** The Node request, when there is one (not for `app.fetch` or in-process tests). */
    readonly raw: IncomingMessage | null;
    constructor(init: RequestInit);
    get method(): Method;
    /**
     * The path as the router sees it: repeated slashes collapsed, and `%61` read as `a`. Once a route matched, the
     * path of that route: a static segment spelled as the route writes it (`/a%2Bb/x` reads `/a+b/x`), without the
     * trailing slash a POST may have, and the parameters as they were sent. The query is in `url`.
     */
    get path(): string;
    /** spoofMethod() turns a form's POST into the PUT, PATCH or DELETE its `_method` field asks for, before routing. */
    static overrideMethod(request: HttpRequest<unknown>, method: 'PUT' | 'PATCH' | 'DELETE'): void;
    /**
     * The kernel says how much body may be read before the route is known (by spoofMethod): the most any route the
     * request may reach allows. The route's own limit is checked again once it is attached.
     */
    static limitBeforeRouting(request: HttpRequest<unknown>, limit: (request: HttpRequest<unknown>) => BodyLimitBeforeRouting): void;
    /** The kernel attaches the matched route, its parameters, and the path in the route's spelling. */
    static attachRoute(request: HttpRequest<unknown>, route: ResolvedRoute, params: Readonly<Record<string, string>>, path?: string): void;
    /** A cookie as the client sent it, before encryptCookies() decrypted anything: for code that protects its own cookie. */
    static rawCookie(request: HttpRequest<unknown>, name: string): string | null;
    /** The cookies as the client sent them, for encryptCookies(). */
    static rawCookies(request: HttpRequest<unknown>): ReadonlyMap<string, string>;
    /** Replaces the cookies `cookie()` reads: encryptCookies() puts the decrypted values here. */
    static replaceCookies(request: HttpRequest<unknown>, cookies: ReadonlyMap<string, string>): void;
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
    /**
     * The validated body: `const form = await request.validate(StorePost)`. Only an input that declared who may send it
     * (`.authorize(...)`) is accepted. Throws ValidationError (422, or back to the form) when the rules fail.
     */
    validate<T>(input: Validates<T>): Promise<T>;
    /** The validated query string: `await request.query({ page: v.number().integer().min(1) })`. */
    query<S extends Shape>(shape: S): Promise<Output<S>>;
    /**
     * The parsed body, for the validation layer: JSON as sent, forms with bracket notation into objects and lists. Not a
     * free-form input bag for handlers; they validate.
     */
    static parsedBody(request: HttpRequest<unknown>): Promise<{
        data: unknown;
        source: 'form' | 'json';
    }>;
    /** The raw body, read once, within the route's size limit. */
    bytes(): Promise<Uint8Array>;
    text(): Promise<string>;
    /** The raw parsed JSON body, unvalidated: for webhooks. Objects have no prototype; prototype keys are refused. */
    json<T = unknown>(): Promise<T>;
    /**
     * The body as a stream, for proxies, within the route's size limit (past it, the stream fails with the 413) and its
     * timeout. Can be read once, instead of the other body methods; a body middleware has read already (spoofMethod
     * reads a form's) comes from memory.
     */
    stream(): ReadableStream<Uint8Array>;
}
/** The current request, for helpers that need it (`url.current()`, `redirectRoute`). */
export declare const requestSlot: import("../scope/scope.ts").ScopeSlot<HttpRequest<unknown>>;
/**
 * What the HTTP layer needs from the session: `back()` reads the last page viewed and `csrf()` the token. Set by
 * startSession(), so this module never imports the session.
 */
export interface SessionBridge {
    previousUrl(): string | null;
    token(): string;
}
export declare const sessionBridgeSlot: import("../scope/scope.ts").ScopeSlot<SessionBridge>;
/** The request of the current scope, or an error naming `helper` when there is none (a command, a job). */
export declare function currentRequest(helper: string): HttpRequest<unknown>;
