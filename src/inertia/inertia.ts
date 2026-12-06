// The Inertia server adapter: renders page components with their props, as JSON for the Inertia client's visits and as
// the root view (HTML with the page embedded) for a first visit. Follows the protocol of Inertia v3 and the behaviour
// of its Laravel adapter.
import { existsSync, readdirSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { HttpError, MimarError } from '../errors/index.ts'
import {
    back,
    type HttpRequest,
    HttpResponse,
    html as htmlResponse,
    json,
    type Middleware,
    redirect,
    requestSlot,
    statusOf,
    statusText,
    toWire,
} from '../http/index.ts'
import { currentApplication, report } from '../scope/index.ts'
import { sessionSlot } from '../session/index.ts'
import type { JsonValue } from '../support/index.ts'
import { now } from '../time/index.ts'
import { type Html, head, html } from '../view/index.ts'
import { vite, viteReactRefresh } from '../vite/index.ts'
import {
    AlwaysProp,
    DeferProp,
    type Lazy,
    LiveProp,
    type MergeOptions,
    MergeProp,
    mergeSettings,
    type OnceOptions,
    OnceProp,
    OptionalProp,
    onceSettings,
    type ScrollOptions,
    ScrollProp,
} from './props.ts'
import { type PageMetadata, PropsResolver } from './resolve.ts'
import { InertiaResponse } from './response.ts'
import { ServerRenderer, type ServerRenderingSettings } from './ssr.ts'

/** The page object the client receives: the component to show, its props, and what the client needs to manage them. */
export interface InertiaPage extends PageMetadata {
    component: string
    props: Record<string, unknown>
    /** The page's URL: path and query. */
    url: string
    /** The asset version; the client reloads the whole page when it changes. Empty when there is none. */
    version: string
    clearHistory?: true
    encryptHistory?: true
    /** Data for this page only, from `inertia.flash()`. */
    flash?: Record<string, JsonValue>
    preserveFragment?: true
}

/** What a root view puts on the page. */
export interface RootView {
    /** The page object, for the title or a `lang` attribute. */
    readonly page: InertiaPage
    /** The element the client mounts on, with the page embedded (and rendered, on the server): put it in `<body>`. */
    readonly body: Html
    /**
     * The tags for `<head>`: `head()`'s, and those of the page when it is rendered on the server, which replace a
     * title or meta tag `head()` would give.
     */
    readonly head: Html
}

export interface InertiaOptions<Shared extends object = object> {
    /**
     * Props every page receives, such as the signed-in user. Runs once per page response, after the handler, and may
     * return functions and other prop kinds like a page. A page's own prop of the same name wins.
     */
    share?: (request: HttpRequest) => Shared | Promise<Shared>
    /**
     * The page component for HTTP errors (404, 403, 500, 503…) outside debug mode, with the props `{ status, message }`.
     * Without it, errors render as they do elsewhere.
     */
    errorPage?: string
    /** The HTML of a first visit. By default: the head tags, `vite('resources/js/app.tsx')`, and the page. */
    rootView?: (root: RootView) => Html
    /**
     * The asset version. A visit made with another version reloads the whole page, so browsers pick up a new build.
     * Default: `vite.manifestHash()`, which changes with every build.
     */
    version?: string | number | null | (() => string | number | null | Promise<string | number | null>)
    /** Every message of each invalid field in `props.errors`, not only the first. */
    withAllErrors?: boolean
    /**
     * Where the page components are, from the project root. In the local and testing environments, rendering a
     * component that has no file there is an error. `false` turns the check off. Default `resources/js/pages`.
     */
    pages?: string | false
    /**
     * Whether a first visit's page is rendered on the server, when INERTIA_SSR is on: `false`, or a function that says
     * so per request, leaves pages to the browser. Default true.
     */
    ssr?: boolean | ((request: HttpRequest) => boolean)
}

declare const sharedType: unique symbol

/** The middleware `inertia.middleware()` makes. `Shared` is the type of the props its `share` adds to every page. */
export type InertiaMiddleware<Shared extends object = object> = Middleware & { readonly [sharedType]?: Shared }

export interface InertiaSettings {
    readonly basePath: string
    readonly env: string
    readonly debug: boolean
    readonly locale: string
    /** INERTIA_ENCRYPT_HISTORY: encrypt every page's history entry. */
    readonly encryptHistory: boolean
    /** Server-side rendering: INERTIA_SSR and its settings. Without it, pages are never rendered on the server. */
    readonly ssr?: ServerRenderingSettings
}

interface RequestState {
    options: InertiaOptions | null
    encryptHistory: boolean | null
}

const optionsTag = Symbol('mimar.inertia.options')
const flashKey = '_inertia_flash'
const clearHistoryKey = '_inertia_clear_history'
const preserveFragmentKey = '_inertia_preserve_fragment'
const pageExtensions = ['tsx', 'jsx', 'ts', 'js', 'vue', 'svelte']

/** The options of an Inertia middleware, or undefined for any other middleware. */
export function inertiaOptionsOf(middleware: Middleware): InertiaOptions | undefined {
    return (middleware as unknown as Record<symbol, InertiaOptions | undefined>)[optionsTag]
}

/** Renders pages and holds each request's Inertia state. One per application. */
export class Inertia {
    readonly #settings: InertiaSettings
    readonly #shares: Lazy<object>[] = []
    readonly #requests = new WeakMap<object, RequestState>()
    readonly #renderer: ServerRenderer | null

    constructor(settings: InertiaSettings) {
        this.#settings = settings
        this.#renderer = settings.ssr?.enabled ? new ServerRenderer(settings.ssr) : null
    }

    /** Stops the render workers of server-side rendering. */
    async close(): Promise<void> {
        await this.#renderer?.close()
    }

    /** Adds props to every page, for a package: called from a provider's `boot`. Pages and `share` can replace them. */
    share(props: Lazy<object>): void {
        this.#shares.push(props)
    }

    #state(request: object): RequestState {
        let state = this.#requests.get(request)
        if (state === undefined) {
            state = { options: null, encryptHistory: null }
            this.#requests.set(request, state)
        }
        return state
    }

    /** Encrypts the history entry of the request's page (or not, overriding INERTIA_ENCRYPT_HISTORY). */
    encryptHistory(request: object, encrypt: boolean): void {
        this.#state(request).encryptHistory = encrypt
    }

    render<const Component extends string, Props extends object>(
        request: object | undefined,
        component: Component,
        props: Props,
    ): InertiaResponse<Component, Props> {
        if (request === undefined) {
            throw new MimarError(
                'E_INERTIA_OUTSIDE_REQUEST',
                'inertia.render() renders a page for a request, so it works only while handling one.',
            )
        }
        const options = this.#requests.get(request)?.options ?? null
        if (options === null) {
            throw new MimarError(
                'E_INERTIA_NO_MIDDLEWARE',
                `inertia.render('${component}') needs the Inertia middleware on the route. Append it to the web stack in bootstrap/app.ts: middleware.web.append(HandleInertiaRequests).`,
            )
        }
        this.#ensurePage(component, options)
        return new InertiaResponse(component, props)
    }

    /** In the local and testing environments, a component without a file is a typo caught at once. */
    #ensurePage(component: string, options: InertiaOptions): void {
        if (options.pages === false || (this.#settings.env !== 'local' && this.#settings.env !== 'testing')) return
        const folder = options.pages ?? 'resources/js/pages'
        const root = join(this.#settings.basePath, folder)
        if (pageExtensions.some((extension) => existsSync(join(root, `${component}.${extension}`)))) return
        const known = pageNames(root)
        const close = known
            .map((name) => ({ name, distance: distance(name.toLowerCase(), component.toLowerCase()) }))
            .filter((item) => item.distance <= Math.max(2, Math.floor(component.length / 4)))
            .sort((a, b) => a.distance - b.distance)
            .slice(0, 3)
            .map((item) => item.name)
        throw new MimarError(
            'E_INERTIA_PAGE_NOT_FOUND',
            `The page component ${component} does not exist: there is no ${folder}/${component}.tsx (or .jsx, .vue, .svelte).${
                close.length > 0 ? ` Did you mean ${close.join(', ')}?` : known.length === 0 ? ` ${folder} has no pages.` : ''
            }`,
        )
    }

    /** The middleware's work around the handler. */
    async handle(
        request: HttpRequest,
        next: (request: HttpRequest) => Promise<HttpResponse>,
        options: InertiaOptions,
    ): Promise<HttpResponse> {
        const state = this.#state(request)
        state.options = options
        // A visit made with an old build's assets reloads the whole page; the handler does not run for a page that would
        // be thrown away. Flashed data is kept for the reload.
        if (request.isInertia() && request.method === 'GET') {
            const version = await this.#version(options)
            if ((request.header('x-inertia-version') ?? '') !== version) {
                sessionSlot.get()?.keep()
                return new HttpResponse(
                    409,
                    { kind: 'empty' },
                    { 'x-inertia-location': request.url.href, 'x-inertia-version': version, vary: 'X-Inertia' },
                )
            }
        }
        let response = await next(request)
        if (response instanceof InertiaResponse) response = await this.respond(response, request, options)
        response = withVary(response)
        const redirected = isRedirect(response)
        // Data from inertia.flash() survives a redirect, so it reaches the page the redirect leads to.
        if (redirected || (response.statusCode === 409 && response.headers['x-inertia-location'] !== undefined)) this.#reflash()
        if (!request.isInertia()) return response
        if (response.statusCode === 200 && isEmpty(response)) {
            this.#reflash()
            response = withVary(back())
        }
        if (response.statusCode === 302 && ['PUT', 'PATCH', 'DELETE'].includes(request.method)) response = response.status(303)
        const location = response.headers.location
        // The client cannot see a redirect's fragment, so it is told the URL to go to instead.
        if (redirected && location?.includes('#') && !request.isPrefetch()) {
            return new HttpResponse(
                409,
                { kind: 'empty' },
                { 'x-inertia-redirect': new URL(location, request.url).href, vary: 'X-Inertia' },
            )
        }
        return response
    }

    /** The page response for what `inertia.render()` returned: JSON for an Inertia visit, the root view otherwise. */
    async respond(response: InertiaResponse, request: HttpRequest<unknown>, options: InertiaOptions, shared = true): Promise<HttpResponse> {
        const page = await this.#page(response.component, response.props as Record<string, unknown>, request, options, shared)
        const extras = { cookies: response.cookies, session: response.session }
        if (request.isInertia()) {
            const body = json(page)
            return new HttpResponse(response.statusCode, body.body, { ...body.headers, ...response.headers, 'x-inertia': 'true' }, extras)
        }
        const id = 'app'
        const wire = toWire(page)
        const ssr = options.ssr ?? true
        const rendered =
            this.#renderer !== null && (typeof ssr === 'function' ? ssr(request as HttpRequest) : ssr)
                ? await this.#renderer.render(wire, page.component)
                : null
        const root: RootView =
            rendered === null
                ? {
                      page,
                      body: html`<script data-page="${id}" type="application/json">${wire}</script><div id="${id}"></div>`,
                      head: head(),
                  }
                : { page, body: html.raw(rendered.body), head: head.with(html.raw(rendered.head.join('\n'))) }
        const body = htmlResponse((options.rootView ?? ((view) => defaultRootView(view, this.#settings.locale)))(root))
        return new HttpResponse(response.statusCode, body.body, { ...body.headers, ...response.headers }, extras)
    }

    async #page(
        component: string,
        props: Record<string, unknown>,
        request: HttpRequest<unknown>,
        options: InertiaOptions,
        shared: boolean,
    ): Promise<InertiaPage> {
        const all = shared ? await this.#shared(request, options) : { errors: new AlwaysProp(() => this.#errors(request, options)) }
        const list = (name: string) => {
            const items = (request.header(name) ?? '')
                .split(',')
                .map((item) => item.trim())
                .filter(Boolean)
            return items.length > 0 ? items : null
        }
        const resolver = new PropsResolver(
            {
                component,
                isInertia: request.isInertia(),
                partialComponent: request.header('x-inertia-partial-component'),
                only: list('x-inertia-partial-data'),
                except: list('x-inertia-partial-except'),
                reset: list('x-inertia-reset') ?? [],
                exceptOnce: list('x-inertia-except-once-props') ?? [],
                prependScroll: request.header('x-inertia-infinite-scroll-merge-intent') === 'prepend',
                now: now().epochMilliseconds,
                report: (error, path) => report(error, { during: `loading the deferred prop ${path} of ${component}` }),
            },
            (name) => request.url.searchParams.get(name),
        )
        const resolved = await resolver.resolve(all, props)
        const page: InertiaPage = {
            component,
            props: resolved.props,
            url: `${request.url.pathname}${request.url.search}`,
            version: await this.#version(options),
            ...resolved.metadata,
        }
        const session = sessionSlot.get()
        if (session?.pull(clearHistoryKey) === true) page.clearHistory = true
        if (this.#state(request).encryptHistory ?? this.#settings.encryptHistory) page.encryptHistory = true
        const flash = session?.pull<Record<string, JsonValue>>(flashKey)
        if (flash !== undefined && flash !== null && Object.keys(flash).length > 0) page.flash = flash
        if (session?.pull(preserveFragmentKey) === true) page.preserveFragment = true
        return page
    }

    async #shared(request: HttpRequest<unknown>, options: InertiaOptions): Promise<Record<string, unknown>> {
        let shared: Record<string, unknown> = { errors: new AlwaysProp(() => this.#errors(request, options)) }
        for (const share of this.#shares) shared = { ...shared, ...(await share()) }
        if (options.share !== undefined) shared = { ...shared, ...(await options.share(request as HttpRequest)) }
        return shared
    }

    /** The validation errors flashed by the last request: the first message per field, or the bag the client asked for. */
    #errors(request: HttpRequest<unknown>, options: InertiaOptions): Record<string, unknown> {
        const bags = sessionSlot.get()?.get('_errors')
        if (bags === null || bags === undefined || typeof bags !== 'object' || Array.isArray(bags)) return {}
        const mapped: Record<string, Record<string, unknown>> = {}
        for (const [bag, fields] of Object.entries(bags)) {
            if (fields === null || typeof fields !== 'object' || Array.isArray(fields)) continue
            mapped[bag] = Object.fromEntries(
                Object.entries(fields).map(([field, messages]) => [
                    field,
                    options.withAllErrors || !Array.isArray(messages) ? messages : messages[0],
                ]),
            )
        }
        const named = request.header('x-inertia-error-bag')
        if (mapped.default !== undefined) return named ? { [named]: mapped.default } : mapped.default
        return mapped
    }

    async #version(options: InertiaOptions): Promise<string> {
        const given = options.version
        const value = given === undefined ? vite.manifestHash() : typeof given === 'function' ? await given() : given
        return value === null ? '' : String(value)
    }

    /** Keeps the data from inertia.flash() for one more request. */
    #reflash(): void {
        const session = sessionSlot.get()
        const data = session?.get(flashKey)
        if (session !== undefined && data !== undefined && data !== null) session.flash(flashKey, data)
    }

    /** Adds data for the next page the client shows: `page.flash`. */
    flash(values: Readonly<Record<string, JsonValue>>): void {
        const session = sessionSlot.get()
        if (session === undefined) {
            throw new MimarError(
                'E_SESSION_NOT_STARTED',
                'inertia.flash() keeps its data in the session, and this route has none. Move the route to routes/web.ts.',
            )
        }
        const pending = session.get<Record<string, JsonValue>>(flashKey) ?? {}
        session.flash(flashKey, { ...pending, ...values })
    }

    /** Sets a flag in the session that the next page (this request's or after a redirect) carries. */
    mark(key: 'clearHistory' | 'preserveFragment'): void {
        const session = sessionSlot.get()
        if (session === undefined) {
            throw new MimarError(
                'E_SESSION_NOT_STARTED',
                `inertia.${key}() keeps its flag in the session, and this route has none. Move the route to routes/web.ts.`,
            )
        }
        session.put(key === 'clearHistory' ? clearHistoryKey : preserveFragmentKey, true)
    }

    /**
     * An error as an Inertia response: a 419 on an Inertia visit goes back with a message, and with an `errorPage`,
     * other errors render that component outside debug mode. `fallback` is the web stack's Inertia options, for a
     * request that did not reach the middleware (an unknown URL); its page has no shared props. Null to render as usual.
     */
    async renderError(error: unknown, request: HttpRequest<unknown>, fallback: InertiaOptions | null): Promise<HttpResponse | null> {
        const own = this.#requests.get(request)?.options ?? null
        const options = own ?? (request.route === null ? fallback : null)
        if (options === null || request.route?.group === 'api') return null
        if (!request.isInertia() && request.accepts('text/html') !== 'text/html') return null
        const status = statusOf(error)
        if (status === 419 && request.isInertia()) {
            if (sessionSlot.get() !== undefined) this.flash({ message: 'The page expired. Please try again.' })
            return back()
        }
        if (options.errorPage === undefined || this.#settings.debug) return null
        // As the built-in error pages: a server error never shows its own message.
        const message = status >= 500 ? 'Server Error' : error instanceof Error && error.message ? error.message : statusText(status)
        const headers = error instanceof HttpError ? error.headers : {}
        const response = await this.respond(
            new InertiaResponse(options.errorPage, { status, message }).status(status),
            request,
            options,
            own !== null,
        )
        return withVary(response.withHeaders(headers))
    }
}

function withVary(response: HttpResponse): HttpResponse {
    const values = (response.headers.vary ?? '')
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean)
    if (values.some((value) => value.toLowerCase() === 'x-inertia')) return response
    return response.header('vary', [...values, 'X-Inertia'].join(', '))
}

function isRedirect(response: HttpResponse): boolean {
    return [301, 302, 303, 307, 308].includes(response.statusCode) && response.headers.location !== undefined
}

function isEmpty(response: HttpResponse): boolean {
    const { body } = response
    return body.kind === 'empty' || (body.kind === 'text' && body.text === '') || (body.kind === 'bytes' && body.bytes.length === 0)
}

function defaultRootView(root: RootView, locale: string): Html {
    return html`<!doctype html>
<html lang="${locale}">
    <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        ${root.head}
        ${viteReactRefresh()}
        ${vite('resources/js/app.tsx')}
    </head>
    <body>
        ${root.body}
    </body>
</html>
`
}

function pageNames(root: string): string[] {
    if (!existsSync(root)) return []
    const names: string[] = []
    for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile()) continue
        const extension = entry.name.split('.').at(-1) ?? ''
        if (!pageExtensions.includes(extension)) continue
        const path = relative(root, join(entry.parentPath, entry.name)).split(sep).join('/')
        names.push(path.slice(0, -(extension.length + 1)))
    }
    return names.sort()
}

function distance(a: string, b: string): number {
    const previous = Array.from({ length: b.length + 1 }, (_, index) => index)
    for (let i = 1; i <= a.length; i++) {
        let diagonal = previous[0]!
        previous[0] = i
        for (let j = 1; j <= b.length; j++) {
            const above = previous[j]!
            previous[j] = Math.min(previous[j]! + 1, previous[j - 1]! + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1))
            diagonal = above
        }
    }
    return previous[b.length]!
}

function manager(helper: string): Inertia {
    return currentApplication(helper).resolve(Inertia)
}

function list<T extends string>(value: T | readonly T[] | undefined): readonly T[] {
    return value === undefined ? [] : typeof value === 'string' ? [value as T] : (value as readonly T[])
}

/** Inertia: render pages, and the prop kinds and helpers around them. */
export const inertia = Object.freeze({
    /**
     * Renders a page component with its props: `inertia.render('Posts/Show', { post })`. Functions are props evaluated
     * only when the response includes them.
     */
    render<const Component extends string, Props extends object = {}>(
        component: Component,
        props: Props = {} as Props,
    ): InertiaResponse<Component, Props> {
        return manager('inertia.render()').render(requestSlot.get(), component, props)
    },

    /**
     * The middleware that turns rendered pages into responses, with the props every page shares. The application's is
     * `HandleInertiaRequests` in app/http/middleware, appended to the web stack.
     */
    middleware<Shared extends object = object>(options: InertiaOptions<Shared> = {}): InertiaMiddleware<Shared> {
        const middleware: Middleware = (request, next) => manager('inertia.middleware()').handle(request, next, options as InertiaOptions)
        Object.defineProperty(middleware, 'name', { value: 'inertia' })
        Object.defineProperty(middleware, optionsTag, { value: options })
        return middleware as InertiaMiddleware<Shared>
    },

    /** Sent with every response, even a partial reload that leaves it out. */
    always: <T>(value: T | Lazy<T>): AlwaysProp<T> => new AlwaysProp(value),

    /** Sent only when a partial reload asks for it: `router.reload({ only: ['users'] })`. */
    optional: <T>(load: Lazy<T>): OptionalProp<T> => new OptionalProp(load),

    /**
     * Left out of the first response; the client fetches it right after, with the other props of its `group`, so a
     * slow query does not hold up the page. With `rescue`, a failure is reported and the page goes on without it.
     */
    defer: <T>(load: Lazy<T>, options: { group?: string; rescue?: boolean } = {}): DeferProp<T> =>
        new DeferProp(load, { group: options.group ?? 'default', rescue: options.rescue ?? false }),

    /** Appended to what the client already has (a list, a paginator's `data` with `{ at: 'data' }`), not replacing it. */
    merge: <T>(value: T | Lazy<T>, options: MergeOptions = {}): MergeProp<T> => new MergeProp(value, mergeSettings('append', options)),

    /** Put before what the client already has. */
    prepend: <T>(value: T | Lazy<T>, options: MergeOptions = {}): MergeProp<T> => new MergeProp(value, mergeSettings('prepend', options)),

    /** Merged deeply into what the client already has. */
    deepMerge: <T>(value: T | Lazy<T>, options: Pick<MergeOptions, 'matchOn'> = {}): MergeProp<T> =>
        new MergeProp(value, mergeSettings('deep', { matchOn: list(options.matchOn) })),

    /** Sent once, then remembered by the client and not sent again while it has it (for `ttl`, or the whole visit). */
    once: <T>(load: Lazy<T>, options: OnceOptions = {}): OnceProp<T> => new OnceProp(load, onceSettings(options)),

    /** A paginator for `<InfiniteScroll>`: the next page's items are appended as the visitor scrolls. */
    scroll: <T>(value: T | Lazy<T>, options: ScrollOptions<T> = {}): ScrollProp<T> => new ScrollProp(value, options),

    /**
     * Refreshed by the client whenever an event it names is broadcast:
     * `inertia.live(() => order.status).on(OrderShipped, { orderId: order.id })`. The page's Echo hears the event, and
     * Inertia reloads the prop.
     */
    live: <T>(value: T | Lazy<T>): LiveProp<T> => new LiveProp(value),

    /**
     * A full page load of `url`: another site, or a page the Inertia client cannot show. Inertia visits get a 409 that
     * tells the client to go there; other requests a redirect.
     */
    location(url: string): HttpResponse<null> {
        if (requestSlot.get()?.isInertia()) return new HttpResponse<null>(409, { kind: 'empty' }, { 'x-inertia-location': url })
        return redirect.away(url)
    },

    /** Data for the next page the client shows, as `page.flash`, after a redirect too: `inertia.flash({ toast: 'Saved.' })`. */
    flash(key: string | Readonly<Record<string, JsonValue>>, value?: JsonValue): void {
        manager('inertia.flash()').flash(typeof key === 'string' ? { [key]: value ?? null } : key)
    },

    /** Encrypts this page's entry in the browser history (INERTIA_ENCRYPT_HISTORY does it for every page). */
    encryptHistory(encrypt = true): void {
        const request = requestSlot.get()
        if (request === undefined) {
            throw new MimarError(
                'E_INERTIA_OUTSIDE_REQUEST',
                'inertia.encryptHistory() applies to the page of a request, so it works only while handling one.',
            )
        }
        manager('inertia.encryptHistory()').encryptHistory(request, encrypt)
    },

    /** Clears the encrypted history on the next page, such as after signing out. */
    clearHistory(): void {
        manager('inertia.clearHistory()').mark('clearHistory')
    },

    /** Keeps the URL's fragment when the next page comes from a redirect. */
    preserveFragment(): void {
        manager('inertia.preserveFragment()').mark('preserveFragment')
    },

    /** Adds props to every page, for a package: call it from a provider's `boot`. */
    share(props: Lazy<object>): void {
        manager('inertia.share()').share(props)
    },
})
