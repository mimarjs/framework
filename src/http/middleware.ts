// Middleware: defineMiddleware, the global/web/api stacks, and the built-in middleware that needs no session.
import { HttpError, MimarError } from '../errors/index.ts'
import type { HttpRequest } from './request.ts'
import { HttpResponse, withFrameworkHeaders } from './response.ts'
import { InvalidSignatureError, verifySignedUrl } from './signature.ts'
import type { Middleware } from './types.ts'

const factoryTag = Symbol.for('mimar.middleware.factory')

/** A middleware factory made by `defineMiddleware`: call it with options to get the middleware. */
export type MiddlewareFactory<A extends unknown[] = unknown[]> = ((...options: A) => Middleware) & {
    readonly [factoryTag]: true
    readonly label: string
}

/**
 * Defines configurable middleware. The returned factory tags every middleware it makes, so `.without(factory)`,
 * `stack.replace(factory, …)` and `route:list` can recognise it whatever its options.
 */
export function defineMiddleware<A extends unknown[]>(
    make: (...options: A) => Middleware,
    label = make.name || 'middleware',
): MiddlewareFactory<A> {
    const factory = (...options: A): Middleware => {
        const middleware = make(...options)
        const tagged: Middleware = (request, next) => middleware(request, next)
        Object.defineProperty(tagged, factoryTag, { value: factory })
        Object.defineProperty(tagged, 'name', { value: label })
        return tagged
    }
    Object.defineProperty(factory, factoryTag, { value: true })
    Object.defineProperty(factory, 'label', { value: label })
    return factory as MiddlewareFactory<A>
}

/** The factory a middleware was made by, if any. */
export function factoryOf(middleware: Middleware): unknown {
    return (middleware as unknown as Record<symbol, unknown>)[factoryTag]
}

/** Whether `middleware` is `target`, or was made by the factory `target`. */
export function isMiddleware(middleware: Middleware, target: unknown): boolean {
    return middleware === target || factoryOf(middleware) === target
}

/** The name `route:list` shows for a middleware. */
export function middlewareName(middleware: Middleware): string {
    return middleware.name || 'anonymous middleware'
}

type Target = Middleware | MiddlewareFactory<never[]>

/** An ordered list of middleware that the application and providers adjust before boot finishes. */
export class MiddlewareStack {
    readonly #name: string
    #items: Middleware[]

    constructor(name: string, items: readonly Middleware[] = []) {
        this.#name = name
        this.#items = [...items]
    }

    append(...middleware: Middleware[]): this {
        this.#items.push(...middleware)
        return this
    }

    prepend(...middleware: Middleware[]): this {
        this.#items.unshift(...middleware)
        return this
    }

    remove(target: Target): this {
        this.#items = this.#items.filter((item) => !isMiddleware(item, target))
        return this
    }

    replace(target: Target, replacement: Middleware): this {
        const index = this.#index(target, 'replace')
        this.#items[index] = replacement
        return this
    }

    before(target: Target, ...middleware: Middleware[]): this {
        this.#items.splice(this.#index(target, 'before'), 0, ...middleware)
        return this
    }

    after(target: Target, ...middleware: Middleware[]): this {
        this.#items.splice(this.#index(target, 'after') + 1, 0, ...middleware)
        return this
    }

    has(target: Target): boolean {
        return this.#items.some((item) => isMiddleware(item, target))
    }

    list(): readonly Middleware[] {
        return [...this.#items]
    }

    #index(target: Target, action: string): number {
        const index = this.#items.findIndex((item) => isMiddleware(item, target))
        if (index === -1) {
            const name = (target as { label?: string }).label ?? target.name ?? 'that middleware'
            const present = this.#items.map(middlewareName)
            throw new MimarError(
                'E_MIDDLEWARE_NOT_IN_STACK',
                `middleware.${this.#name}.${action}(): ${name} is not in the ${this.#name} stack. It holds: ${present.length === 0 ? 'nothing' : present.join(', ')}.`,
            )
        }
        return index
    }
}

/** What `.withMiddleware((middleware) => …)` and `app.middleware()` receive. */
export class MiddlewareConfig {
    readonly global: MiddlewareStack
    readonly web: MiddlewareStack
    readonly api: MiddlewareStack

    constructor(defaults: { global?: readonly Middleware[]; web?: readonly Middleware[]; api?: readonly Middleware[] } = {}) {
        this.global = new MiddlewareStack('global', defaults.global)
        this.web = new MiddlewareStack('web', defaults.web)
        this.api = new MiddlewareStack('api', defaults.api)
    }
}

/**
 * Composes middleware around a final step. Built once per route, not per request. With `rescue`, an error thrown by a
 * middleware becomes a response right there, so the middleware around it (the session, cookies) still sees a response:
 * `next` never throws.
 */
export function compose(
    stack: readonly Middleware[],
    last: (request: HttpRequest) => Promise<HttpResponse>,
    rescue?: (error: unknown, request: HttpRequest) => Promise<HttpResponse>,
): (request: HttpRequest) => Promise<HttpResponse> {
    return stack.reduceRight<(request: HttpRequest) => Promise<HttpResponse>>((next, middleware) => {
        if (rescue === undefined) return (request) => middleware(request, next)
        return async (request) => {
            try {
                return await middleware(request, next)
            } catch (error) {
                return rescue(error, request)
            }
        }
    }, last)
}

/**
 * The headers `securityHeaders()` sets with its defaults, minus HSTS. Answers made before the global stack runs (the
 * health route, a 501 for an unknown method, a 400 for a malformed request) carry them as they are.
 */
export const fixedSecurityHeaders: Readonly<Record<string, string>> = Object.freeze({
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'strict-origin-when-cross-origin',
    'x-frame-options': 'SAMEORIGIN',
})

/** Sets the headers every response should carry: nosniff, a referrer policy, frame protection, and HSTS on https. */
export const securityHeaders = defineMiddleware(
    (options: { hsts?: boolean; frameOptions?: 'DENY' | 'SAMEORIGIN' | false } = {}): Middleware => {
        const frameOptions = options.frameOptions === false ? false : (options.frameOptions ?? fixedSecurityHeaders['x-frame-options']!)
        const hsts = options.hsts ?? true
        return async (request, next) => {
            const response = await next(request)
            const headers = response.headers
            const missing: Record<string, string> = {}
            let count = 0
            if (headers['x-content-type-options'] === undefined) {
                missing['x-content-type-options'] = fixedSecurityHeaders['x-content-type-options']!
                count++
            }
            if (headers['referrer-policy'] === undefined) {
                missing['referrer-policy'] = fixedSecurityHeaders['referrer-policy']!
                count++
            }
            if (frameOptions !== false && headers['x-frame-options'] === undefined) {
                missing['x-frame-options'] = frameOptions
                count++
            }
            if (hsts && headers['strict-transport-security'] === undefined && request.isSecure()) {
                missing['strict-transport-security'] = 'max-age=31536000; includeSubDomains'
                count++
            }
            return count === 0 ? response : withFrameworkHeaders(response, missing)
        }
    },
    'securityHeaders',
)

/** A host as trustHosts() takes it: a name or a bracketed address, or `*.` and a name for the name's subdomains. */
const hostPattern = /^(?:\[[0-9a-f:.]+\]|(?:\*\.)?[a-z0-9_-]+(?:\.[a-z0-9_-]+)*)$/i

/**
 * Answers 400 for a request to a host not in `hosts`: `example.com` is that host only, `*.example.com` its subdomains
 * (not `example.com` itself). The default global stack lists APP_URL's host and its subdomains, outside local and testing.
 */
export const trustHosts = defineMiddleware((hosts: readonly string[]): Middleware => {
    const exact = new Set<string>()
    const suffixes: string[] = []
    for (const pattern of hosts) {
        if (!hostPattern.test(pattern)) {
            throw new MimarError(
                'E_INVALID_TRUSTED_HOST',
                `trustHosts(): ${JSON.stringify(pattern)} is not a host pattern. Write a host (example.com) for that host only, or *.example.com for its subdomains.`,
            )
        }
        const host = pattern.toLowerCase()
        if (host.startsWith('*.')) suffixes.push(host.slice(1))
        else exact.add(host)
    }
    return async (request, next) => {
        const host = request.url.hostname.toLowerCase()
        const allowed = exact.has(host) || suffixes.some((suffix) => host.length > suffix.length && host.endsWith(suffix))
        if (!allowed) throw new HttpError(400, `The host ${host} is not served by this application.`)
        return next(request)
    }
}, 'trustHosts')

export interface CorsOptions {
    /** Paths CORS applies to, with `*` wildcards. Default: `/api/*`. */
    paths?: readonly string[]
    /** Allowed origins; `*` allows any. Default: any. */
    origins?: readonly string[]
    methods?: readonly string[]
    headers?: readonly string[]
    exposedHeaders?: readonly string[]
    credentials?: boolean
    maxAge?: number
}

/** Whether a path matches one of `patterns`, where `*` matches any run of characters; each is compiled once. */
function pathPatterns(patterns: readonly string[]): (path: string) => boolean {
    const expressions = patterns.map((one) => {
        const source = one
            .split('*')
            .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
            .join('.*')
        return new RegExp(`^${source}$`, 's')
    })
    return (path) => expressions.some((expression) => expression.test(path))
}

/** A copy of `response` whose Vary names `name` too, after the names it already had. */
function varyOn(response: HttpResponse, name: string): HttpResponse {
    const names = (response.headers.vary ?? '')
        .split(',')
        .map((one) => one.trim())
        .filter(Boolean)
    if (names.some((one) => one === '*' || one.toLowerCase() === name.toLowerCase())) return response
    return withFrameworkHeaders(response, { vary: [...names, name].join(', ') })
}

/**
 * Cross-origin resource sharing, including preflight requests. With a list of origins, every answer on the CORS paths
 * says `Vary: Origin`, refusals and requests without an Origin included: the answer depends on that header.
 */
export const cors = defineMiddleware((options: CorsOptions = {}): Middleware => {
    const onPath = pathPatterns(options.paths ?? ['/api/*', '/api'])
    const origins = options.origins ?? ['*']
    const anyOrigin = origins.includes('*')
    if (options.credentials && anyOrigin) {
        throw new MimarError(
            'E_CORS_CREDENTIALS_FOR_ANY_ORIGIN',
            "cors(): credentials: true needs the list of origins that may read responses made with the visitor's cookies; with `*`, any site could. Name them: cors({ origins: ['https://app.example.com'], credentials: true }).",
        )
    }
    return async (request, next) => {
        if (!onPath(request.path)) return next(request)
        const origin = request.header('origin')
        const allowedOrigin = anyOrigin ? '*' : origin !== null && origins.includes(origin) ? origin : null
        if (allowedOrigin === null) return varyOn(await next(request), 'Origin')
        if (origin === null) return next(request)
        const headers: Record<string, string> = { 'access-control-allow-origin': allowedOrigin }
        if (options.credentials) headers['access-control-allow-credentials'] = 'true'
        if (request.method === 'OPTIONS' && request.header('access-control-request-method') !== null) {
            headers['access-control-allow-methods'] = (options.methods ?? ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']).join(', ')
            const requested = request.header('access-control-request-headers') ?? '*'
            headers['access-control-allow-headers'] = (options.headers ?? [requested]).join(', ')
            headers['access-control-max-age'] = String(options.maxAge ?? 600)
            if (allowedOrigin !== '*') headers.vary = 'Origin'
            return new HttpResponse(204, { kind: 'empty' }, headers)
        }
        if (options.exposedHeaders?.length) headers['access-control-expose-headers'] = options.exposedHeaders.join(', ')
        const response = (await next(request)).withHeaders(headers)
        return allowedOrigin === '*' ? response : varyOn(response, 'Origin')
    }
}, 'cors')

/** Answers 403 unless the URL carries a valid signature (from `signedRoute` or `temporarySignedRoute`). */
export const validateSignature = defineMiddleware(
    (): Middleware => async (request, next) => {
        if (!verifySignedUrl(request.url)) throw new InvalidSignatureError()
        return next(request)
    },
    'validateSignature',
)
