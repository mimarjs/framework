import { type HttpRequest, HttpResponse, type Middleware } from '../http/index.ts';
import type { JsonValue } from '../support/index.ts';
import { type Html } from '../view/index.ts';
import { AlwaysProp, DeferProp, type Lazy, LiveProp, type MergeOptions, MergeProp, type OnceOptions, OnceProp, OptionalProp, type ScrollOptions, ScrollProp } from './props.ts';
import { type PageMetadata } from './resolve.ts';
import { InertiaResponse } from './response.ts';
import { type ServerRenderingSettings } from './ssr.ts';
/** The page object the client receives: the component to show, its props, and what the client needs to manage them. */
export interface InertiaPage extends PageMetadata {
    component: string;
    props: Record<string, unknown>;
    /** The page's URL: path and query. */
    url: string;
    /** The asset version; the client reloads the whole page when it changes. Empty when there is none. */
    version: string;
    clearHistory?: true;
    encryptHistory?: true;
    /** Data for this page only, from `inertia.flash()`. */
    flash?: Record<string, JsonValue>;
    preserveFragment?: true;
}
/** What a root view puts on the page. */
export interface RootView {
    /** The page object, for the title or a `lang` attribute. */
    readonly page: InertiaPage;
    /** The element the client mounts on, with the page embedded (and rendered, on the server): put it in `<body>`. */
    readonly body: Html;
    /**
     * The tags for `<head>`: `head()`'s, and those of the page when it is rendered on the server, which replace a
     * title or meta tag `head()` would give.
     */
    readonly head: Html;
}
export interface InertiaOptions<Shared extends object = object> {
    /**
     * Props every page receives, such as the signed-in user. Runs once per page response, after the handler, and may
     * return functions and other prop kinds like a page. A page's own prop of the same name wins.
     */
    share?: (request: HttpRequest) => Shared | Promise<Shared>;
    /**
     * The page component for HTTP errors (404, 403, 500, 503…) outside debug mode, with the props `{ status, message }`.
     * Without it, errors render as they do elsewhere.
     */
    errorPage?: string;
    /** The HTML of a first visit. By default: the head tags, `vite('resources/js/app.tsx')`, and the page. */
    rootView?: (root: RootView) => Html;
    /**
     * The asset version. A visit made with another version reloads the whole page, so browsers pick up a new build.
     * Default: `vite.manifestHash()`, which changes with every build.
     */
    version?: string | number | null | (() => string | number | null | Promise<string | number | null>);
    /** Every message of each invalid field in `props.errors`, not only the first. */
    withAllErrors?: boolean;
    /**
     * Where the page components are, from the project root. In the local and testing environments, rendering a
     * component that has no file there is an error. `false` turns the check off. Default `resources/js/pages`.
     */
    pages?: string | false;
    /**
     * Whether a first visit's page is rendered on the server, when INERTIA_SSR is on: `false`, or a function that says
     * so per request, leaves pages to the browser. Default true.
     */
    ssr?: boolean | ((request: HttpRequest) => boolean);
}
declare const sharedType: unique symbol;
/** The middleware `inertia.middleware()` makes. `Shared` is the type of the props its `share` adds to every page. */
export type InertiaMiddleware<Shared extends object = object> = Middleware & {
    readonly [sharedType]?: Shared;
};
export interface InertiaSettings {
    readonly basePath: string;
    readonly env: string;
    readonly debug: boolean;
    readonly locale: string;
    /** INERTIA_ENCRYPT_HISTORY: encrypt every page's history entry. */
    readonly encryptHistory: boolean;
    /** Server-side rendering: INERTIA_SSR and its settings. Without it, pages are never rendered on the server. */
    readonly ssr?: ServerRenderingSettings;
}
/** The options of an Inertia middleware, or undefined for any other middleware. */
export declare function inertiaOptionsOf(middleware: Middleware): InertiaOptions | undefined;
/** Renders pages and holds each request's Inertia state. One per application. */
export declare class Inertia {
    #private;
    constructor(settings: InertiaSettings);
    /** Stops the render workers of server-side rendering. */
    close(): Promise<void>;
    /** Adds props to every page, for a package: called from a provider's `boot`. Pages and `share` can replace them. */
    share(props: Lazy<object>): void;
    /** Encrypts the history entry of the request's page (or not, overriding INERTIA_ENCRYPT_HISTORY). */
    encryptHistory(request: object, encrypt: boolean): void;
    render<const Component extends string, Props extends object>(request: object | undefined, component: Component, props: Props): InertiaResponse<Component, Props>;
    /** The middleware's work around the handler. */
    handle(request: HttpRequest, next: (request: HttpRequest) => Promise<HttpResponse>, options: InertiaOptions): Promise<HttpResponse>;
    /** The page response for what `inertia.render()` returned: JSON for an Inertia visit, the root view otherwise. */
    respond(response: InertiaResponse, request: HttpRequest<unknown>, options: InertiaOptions, shared?: boolean): Promise<HttpResponse>;
    /** Adds data for the next page the client shows: `page.flash`. */
    flash(values: Readonly<Record<string, JsonValue>>): void;
    /** Sets a flag in the session that the next page (this request's or after a redirect) carries. */
    mark(key: 'clearHistory' | 'preserveFragment'): void;
    /**
     * An error as an Inertia response: a 419 on an Inertia visit goes back with a message, and with an `errorPage`,
     * other errors render that component outside debug mode. `fallback` is the web stack's Inertia options, for a
     * request that did not reach the middleware (an unknown URL); its page has no shared props. Null to render as usual.
     */
    renderError(error: unknown, request: HttpRequest<unknown>, fallback: InertiaOptions | null): Promise<HttpResponse | null>;
}
/** Inertia: render pages, and the prop kinds and helpers around them. */
export declare const inertia: Readonly<{
    /**
     * Renders a page component with its props: `inertia.render('Posts/Show', { post })`. Functions are props evaluated
     * only when the response includes them.
     */
    render<const Component extends string, Props extends object = {}>(component: Component, props?: Props): InertiaResponse<Component, Props>;
    /**
     * The middleware that turns rendered pages into responses, with the props every page shares. The application's is
     * `HandleInertiaRequests` in app/http/middleware, appended to the web stack.
     */
    middleware<Shared extends object = object>(options?: InertiaOptions<Shared>): InertiaMiddleware<Shared>;
    /** Sent with every response, even a partial reload that leaves it out. */
    always: <T>(value: T | Lazy<T>) => AlwaysProp<T>;
    /** Sent only when a partial reload asks for it: `router.reload({ only: ['users'] })`. */
    optional: <T>(load: Lazy<T>) => OptionalProp<T>;
    /**
     * Left out of the first response; the client fetches it right after, with the other props of its `group`, so a
     * slow query does not hold up the page. With `rescue`, a failure is reported and the page goes on without it.
     */
    defer: <T>(load: Lazy<T>, options?: {
        group?: string;
        rescue?: boolean;
    }) => DeferProp<T>;
    /** Appended to what the client already has (a list, a paginator's `data` with `{ at: 'data' }`), not replacing it. */
    merge: <T>(value: T | Lazy<T>, options?: MergeOptions) => MergeProp<T>;
    /** Put before what the client already has. */
    prepend: <T>(value: T | Lazy<T>, options?: MergeOptions) => MergeProp<T>;
    /** Merged deeply into what the client already has. */
    deepMerge: <T>(value: T | Lazy<T>, options?: Pick<MergeOptions, 'matchOn'>) => MergeProp<T>;
    /** Sent once, then remembered by the client and not sent again while it has it (for `ttl`, or the whole visit). */
    once: <T>(load: Lazy<T>, options?: OnceOptions) => OnceProp<T>;
    /** A paginator for `<InfiniteScroll>`: the next page's items are appended as the visitor scrolls. */
    scroll: <T>(value: T | Lazy<T>, options?: ScrollOptions<T>) => ScrollProp<T>;
    /**
     * Refreshed by the client whenever an event it names is broadcast:
     * `inertia.live(() => order.status).on(OrderShipped, { orderId: order.id })`. The page's Echo hears the event, and
     * Inertia reloads the prop.
     */
    live: <T>(value: T | Lazy<T>) => LiveProp<T>;
    /**
     * A full page load of `url`: another site, or a page the Inertia client cannot show. Inertia visits get a 409 that
     * tells the client to go there; other requests a redirect.
     */
    location(url: string): HttpResponse<null>;
    /** Data for the next page the client shows, as `page.flash`, after a redirect too: `inertia.flash({ toast: 'Saved.' })`. */
    flash(key: string | Readonly<Record<string, JsonValue>>, value?: JsonValue): void;
    /** Encrypts this page's entry in the browser history (INERTIA_ENCRYPT_HISTORY does it for every page). */
    encryptHistory(encrypt?: boolean): void;
    /** Clears the encrypted history on the next page, such as after signing out. */
    clearHistory(): void;
    /** Keeps the URL's fragment when the next page comes from a redirect. */
    preserveFragment(): void;
    /** Adds props to every page, for a package: call it from a provider's `boot`. */
    share(props: Lazy<object>): void;
}>;
export {};
