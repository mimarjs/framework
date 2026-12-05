import type { InertiaPage } from '../inertia/index.ts';
import { AssertableInertia } from './inertia.ts';
/** A cookie the response set, as the browser receives it. */
export interface SetCookie {
    readonly name: string;
    readonly value: string;
    readonly expired: boolean;
    readonly attributes: Readonly<Record<string, string | true>>;
}
export declare function parseSetCookie(header: string): SetCookie;
/** What the test client knows besides the response itself: the session after the request, and how to read cookies. */
export interface ResponseContext {
    /** The session's values after the request, or null when there is none. */
    readonly session: Readonly<Record<string, unknown>> | null;
    /** Decrypts a cookie set through encryptCookies(); null when the value is not encrypted. */
    readonly decryptCookie: (name: string, value: string) => string | null;
    /** Makes a GET request with the same client: how an Inertia page reloads itself. */
    readonly visit?: (url: string, headers: Readonly<Record<string, string>>) => Promise<TestResponse>;
}
/** What an Inertia partial reload asks for, as the client's `router.reload()` options. */
export interface InertiaReloadOptions {
    /** Only these props (and the shared ones that are always sent). */
    only?: readonly string[];
    /** Every prop but these. */
    except?: readonly string[];
    /** Props to send whole, replacing what the client has instead of merging into it. */
    reset?: readonly string[];
    /** More headers: `X-Inertia-Except-Once-Props`, or the merge intent of an infinite scroll. */
    headers?: Readonly<Record<string, string>>;
}
export declare class TestResponse {
    #private;
    readonly status: number;
    readonly headers: Headers;
    readonly text: string;
    constructor(request: string, status: number, headers: Headers, text: string, context?: ResponseContext);
    static from(request: string, response: Response, context?: ResponseContext): Promise<TestResponse>;
    /** The cookies the response set. */
    cookies(): SetCookie[];
    /** A cookie's value as the application set it (decrypted), or null when the response did not set it. */
    cookie(name: string): string | null;
    /** The session's values after the request. */
    session(): Readonly<Record<string, unknown>>;
    /** The body parsed as JSON. */
    json<T = unknown>(): T;
    header(name: string): string | null;
    /** The Inertia page in the response: the JSON of an Inertia visit, or the page a first visit embeds in its HTML. */
    inertiaPage(): InertiaPage;
    /**
     * The response is an Inertia page, of `component` when given; `check` asserts on its props:
     * `response.assertInertia('Posts/Show', (page) => page.where('post.title', 'Hello').missing('comments'))`.
     */
    assertInertia(component?: string, check?: (page: AssertableInertia) => unknown): this;
    /** Requests the page again, as the client's partial reload does: `await response.inertiaReload({ only: ['users'] })`. */
    inertiaReload(options?: InertiaReloadOptions): Promise<TestResponse>;
    /** Loads the page's deferred props, as the client does once the page shows: those of every group, or of these. */
    loadDeferredProps(...groups: string[]): Promise<TestResponse>;
    assertStatus(status: number): this;
    assertOk(): this;
    assertSuccessful(): this;
    assertCreated(): this;
    assertNoContent(): this;
    assertNotFound(): this;
    assertForbidden(): this;
    assertUnauthorized(): this;
    assertUnprocessable(): this;
    assertTooManyRequests(): this;
    assertServerError(): this;
    /** A redirect, optionally to `to` (a path or URL). */
    assertRedirect(to?: string): this;
    assertHeader(name: string, value?: string): this;
    assertHeaderMissing(name: string): this;
    /** The response set the cookie (to `value`, compared after decryption). */
    assertCookie(name: string, value?: string): this;
    assertCookieMissing(name: string): this;
    /** The response cleared the cookie. */
    assertCookieExpired(name: string): this;
    /** The session holds `key` (equal to `value`) after the request. */
    assertSessionHas(key: string, value?: unknown): this;
    assertSessionMissing(key: string): this;
    /** The request flashed `key` (equal to `value`) for the next request. */
    assertFlash(key: string, value?: unknown): this;
    /**
     * The request failed validation on these fields: a list of fields, or fields with (part of) their message. Works for
     * JSON 422 answers and for redirects back to a form alike.
     */
    assertInvalid(fields: string | readonly string[] | Readonly<Record<string, string>>, bag?: string): this;
    /** The request passed validation (on `fields`, or on every field). */
    assertValid(fields?: readonly string[], bag?: string): this;
    /** The JSON body contains `expected` (objects may have more keys; arrays must match in length and order). */
    assertJson(expected: unknown): this;
    /** The JSON body is exactly `expected`. */
    assertExactJson(expected: unknown): this;
    /** The value at a dotted path (`data.0.title`) equals `expected`. */
    assertJsonPath(path: string, expected: unknown): this;
    /** The body contains `text`. */
    assertSee(text: string): this;
    assertDontSee(text: string): this;
}
