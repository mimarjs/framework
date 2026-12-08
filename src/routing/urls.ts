// URLs made from handlers, never from names: `route(posts.show, { post })`.
import { MimarError } from '../errors/index.ts'
import { type Handler, type HttpRequest, type HttpResponse, redirect, requestSlot, signUrl } from '../http/index.ts'
import { scope } from '../scope/index.ts'
import type { DurationInput } from '../support/index.ts'
import { duration, now } from '../time/index.ts'
import { parsePath } from './paths.ts'
import { RouteTable } from './table.ts'

/** A model instance works as its own route key: its primary key, or the column its class names in `static routeKey`. */
export type RouteKey = string | number | { readonly id: string | number }
export type Query = Readonly<Record<string, string | number | boolean | null | undefined | readonly (string | number)[]>>

type ParamsOf<H> = H extends (request: HttpRequest<infer P>) => unknown ? P : never
type RouteParams<P> = { [K in keyof P]: undefined extends P[K] ? RouteKey | undefined : RouteKey }

/** The arguments `route(handler, …)` takes: the parameters are required when the path needs them. */
export type RouteArgs<H> =
    {} extends ParamsOf<H> ? [params?: RouteParams<ParamsOf<H>>, query?: Query] : [params: RouteParams<ParamsOf<H>>, query?: Query]

function keyOf(value: unknown, name: string, helper: string): string {
    if (typeof value === 'string' || typeof value === 'number') return String(value)
    if (value !== null && typeof value === 'object') {
        const model = value.constructor as { routeKey?: unknown; primaryKey?: unknown }
        const column = typeof model.routeKey === 'string' ? model.routeKey : typeof model.primaryKey === 'string' ? model.primaryKey : 'id'
        const key = (value as Record<string, unknown>)[column]
        if (typeof key === 'string' || typeof key === 'number') return String(key)
    }
    throw new MimarError(
        'E_INVALID_ROUTE_PARAMETER',
        `${helper}: the parameter \`${name}\` must be a string, a number or a model, not ${value === null ? 'null' : typeof value}.`,
    )
}

function table(helper: string): RouteTable {
    return scope(helper).app.resolve(RouteTable)
}

function build(helper: string, handler: Handler<any>, params: Readonly<Record<string, unknown>> = {}, query: Query = {}): string {
    const definition = table(helper).routeOf(handler, helper)
    const segments = parsePath(definition.path)
    const names = new Set<string>()
    const parts: string[] = []
    for (const segment of segments) {
        if (segment.kind === 'static') {
            parts.push(segment.value)
            continue
        }
        names.add(segment.name)
        const value = params[segment.name]
        if (value === undefined || value === null) {
            if (segment.kind === 'param' && segment.optional) continue
            throw new MimarError(
                'E_MISSING_ROUTE_PARAMETER',
                `${helper}: the route ${definition.path} needs the parameter \`${segment.name}\`.`,
            )
        }
        const key = keyOf(value, segment.name, helper)
        const pieces = segment.kind === 'rest' ? key.split('/') : [key]
        // A browser, and the router, resolve `.` and `..` and drop an empty segment: such a value would make a URL to
        // another path than this route's (`/posts/..` is `/`), and a signed one would be valid there.
        if (pieces.some((piece) => piece === '' || piece === '.' || piece === '..')) {
            throw new MimarError(
                'E_INVALID_ROUTE_PARAMETER',
                `${helper}: the parameter \`${segment.name}\` is ${JSON.stringify(key.slice(0, 50))}, which would change the path. A parameter, or a segment of the rest of the path, cannot be empty, "." or "..".`,
            )
        }
        parts.push(pieces.map(encodeURIComponent).join('/'))
    }
    const unknown = Object.keys(params).filter((name) => !names.has(name) && params[name] !== undefined)
    if (unknown.length > 0) {
        throw new MimarError(
            'E_UNKNOWN_ROUTE_PARAMETER',
            `${helper}: the route ${definition.path} has no parameter${unknown.length === 1 ? '' : 's'} ${unknown.map((name) => `\`${name}\``).join(', ')}. Pass query values in the third argument.`,
        )
    }
    const search = new URLSearchParams()
    for (const [key, value] of Object.entries(query)) {
        if (value === undefined || value === null) continue
        if (Array.isArray(value)) for (const item of value) search.append(key, String(item))
        else search.set(key, String(value))
    }
    const text = search.toString()
    return `/${parts.join('/')}${text ? `?${text}` : ''}`
}

function base(helper: string): string {
    const request = requestSlot.get()
    return request !== undefined ? request.url.origin : table(helper).appUrl
}

/** The path of the route `handler` is registered on: `route(posts.show, { post })` → `/posts/42`. */
export function route<H extends Handler<any>>(handler: H, ...args: RouteArgs<H>): string {
    return build('route()', handler, args[0] as Record<string, unknown> | undefined, args[1])
}

/** A redirect to `handler`'s route: 303 after a non-GET request, else 302. */
export function redirectRoute<H extends Handler<any>>(handler: H, ...args: RouteArgs<H>): HttpResponse<null> {
    return redirect(build('redirectRoute()', handler, args[0] as Record<string, unknown> | undefined, args[1]))
}

/** An absolute URL to `handler`'s route with a signature, for links that must not be changed (unsubscribe links). */
export function signedRoute<H extends Handler<any>>(handler: H, ...args: RouteArgs<H>): string {
    const path = build('signedRoute()', handler, args[0] as Record<string, unknown> | undefined, args[1])
    return signUrl(new URL(path, base('signedRoute()'))).toString()
}

/** Like `signedRoute`, valid for `lifetime` from now. */
export function temporarySignedRoute<H extends Handler<any>>(handler: H, lifetime: DurationInput, ...args: RouteArgs<H>): string {
    const path = build('temporarySignedRoute()', handler, args[0] as Record<string, unknown> | undefined, args[1])
    const expires = now().add(duration(lifetime))
    return signUrl(new URL(path, base('temporarySignedRoute()')), expires).toString()
}

/** Absolute URLs. */
export const url = Object.freeze({
    /**
     * `url.to('/pricing')`: from the current request's scheme and host, or APP_URL outside a request. A URL on another
     * site (`//evil.com`, another host or scheme) is refused, so a path taken from input cannot turn into a link elsewhere,
     * and so is any URL that is not http or https (`blob:` has the origin of the page that made it).
     */
    to(path: string): string {
        const site = new URL(base('url.to()'))
        const target = new URL(path, site)
        if (target.protocol !== 'http:' && target.protocol !== 'https:') {
            throw new MimarError(
                'E_EXTERNAL_URL',
                `url.to() makes http and https URLs on this site, and ${JSON.stringify(path.slice(0, 100))} is a ${target.protocol} URL. Give it a path such as '/pricing'.`,
            )
        }
        if (target.origin !== site.origin) {
            throw new MimarError(
                'E_EXTERNAL_URL',
                `url.to() makes URLs on this site, and ${JSON.stringify(path.slice(0, 100))} is on another (${target.origin}). Give it a path such as '/pricing'; write a URL to another site out in full.`,
            )
        }
        return target.toString()
    },
    /** The absolute URL of `handler`'s route. */
    route<H extends Handler<any>>(handler: H, ...args: RouteArgs<H>): string {
        return new URL(
            build('url.route()', handler, args[0] as Record<string, unknown> | undefined, args[1]),
            base('url.route()'),
        ).toString()
    },
    /** The current request's URL. */
    current(): string {
        return requestSlot
            .require('url.current()', 'url.current() needs the current request, and this unit of work is not a request.')
            .url.toString()
    },
    /** Where the client came from, when that is this site; otherwise `fallback`. */
    previous(fallback = '/'): string {
        const request = requestSlot.get()
        const referer = request?.header('referer')
        if (request !== undefined && referer) {
            try {
                const previous = new URL(referer)
                const web = previous.protocol === 'http:' || previous.protocol === 'https:'
                if (web && previous.host === request.url.host) return previous.toString()
            } catch {
                // an unreadable Referer falls back
            }
        }
        return new URL(fallback, base('url.previous()')).toString()
    },
})
