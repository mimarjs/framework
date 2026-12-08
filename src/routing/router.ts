// The router as route files see it: `route.get('/posts/{post}', posts.show)`. It records definitions; the route table
// is compiled from them once, at boot.
import { join, normalize, sep } from 'node:path'
import { HttpError, MimarError } from '../errors/index.ts'
import { defaultLimits, defaultTimeout, file, type Handler, type Limits, type Method, type Middleware, redirect } from '../http/index.ts'
import { type DurationInput, isHiddenPath } from '../support/index.ts'
import { joinPaths, type PathParams, parsePath } from './paths.ts'
import type { HeadData } from '../view/index.ts'

/** A test a parameter must pass for the route to match. */
export interface Constraint {
    readonly name: string
    test(value: string): boolean
}

/** Parameter constraints: `.where('post', where.number)`. */
export const where = Object.freeze({
    number: Object.freeze({ name: 'number', test: (value: string) => /^\d+$/.test(value) }) as Constraint,
    uuid: Object.freeze({
        name: 'uuid',
        test: (value: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value),
    }) as Constraint,
    ulid: Object.freeze({ name: 'ulid', test: (value: string) => /^[0-9A-HJKMNP-TV-Z]{26}$/i.test(value) }) as Constraint,
    in: (...values: string[]): Constraint =>
        Object.freeze({ name: `in(${values.join(',')})`, test: (value: string) => values.includes(value) }),
    matches: (pattern: RegExp): Constraint => {
        const anchored = new RegExp(`^(?:${pattern.source})$`, pattern.flags.replace('g', ''))
        return Object.freeze({ name: `matches(${pattern})`, test: (value: string) => anchored.test(value) })
    },
})

export interface GroupOptions {
    prefix?: string
    middleware?: readonly Middleware[]
    without?: readonly unknown[]
    where?: Readonly<Record<string, Constraint>>
    limits?: Partial<Limits>
    timeout?: DurationInput | false
}

/** One route as recorded: what the table compiles. */
export interface RouteDefinition {
    methods: Method[]
    path: string
    handler: Handler<any>
    kind: 'handler' | 'mount' | 'node'
    middleware: Middleware[]
    without: unknown[]
    where: Record<string, Constraint>
    limits: Limits
    timeout: DurationInput | false
    group: 'web' | 'api' | null
    source: string
    /** The handler serves its path and everything below it (mount, static). */
    prefixMatch: boolean
    /** Whether `route()` may link to this handler. Redirects and static folders are not link targets. */
    linkable: boolean
    /** Data other modules attach to the route (`head`). */
    meta: Record<string, unknown>
}

/** The fluent object a route registration returns. */
export interface Route {
    middleware(...middleware: Middleware[]): Route
    without(...factories: unknown[]): Route
    where(parameter: string, constraint: Constraint): Route
    limits(limits: Partial<Limits>): Route
    timeout(limit: DurationInput | false): Route
    /** The page's head metadata, under the application's defaults and above `head.merge()`. */
    head(data: HeadData): Route
}

type Snake<S extends string> = S extends `${infer Head}-${infer Tail}` ? `${Head}_${Snake<Tail>}` : S
/** A resource's parameter: its last segment without a final "s", in snake case (`/blog-posts` → `blog_post`). */
type ParameterName<P extends string> = P extends `${string}/${infer Last}`
    ? ParameterName<Last>
    : P extends `${infer Base}s`
      ? Snake<Base>
      : Snake<P>

/** The seven resource actions. `show`, `edit`, `update` and `destroy` receive the resource's parameter. */
export type ResourceHandlers<P extends string, N extends string> = {
    index?: Handler<PathParams<P>>
    create?: Handler<PathParams<P>>
    store?: Handler<PathParams<P>>
    show?: Handler<PathParams<P> & { [K in N]: string }>
    edit?: Handler<PathParams<P> & { [K in N]: string }>
    update?: Handler<PathParams<P> & { [K in N]: string }>
    destroy?: Handler<PathParams<P> & { [K in N]: string }>
}

export type SingletonHandlers<P extends string> = {
    show?: Handler<PathParams<P>>
    create?: Handler<PathParams<P>>
    store?: Handler<PathParams<P>>
    edit?: Handler<PathParams<P>>
    update?: Handler<PathParams<P>>
    destroy?: Handler<PathParams<P>>
}

export interface Router {
    get<const P extends string>(path: P, handler: Handler<PathParams<P>>): Route
    post<const P extends string>(path: P, handler: Handler<PathParams<P>>): Route
    put<const P extends string>(path: P, handler: Handler<PathParams<P>>): Route
    patch<const P extends string>(path: P, handler: Handler<PathParams<P>>): Route
    delete<const P extends string>(path: P, handler: Handler<PathParams<P>>): Route
    options<const P extends string>(path: P, handler: Handler<PathParams<P>>): Route
    match<const P extends string>(methods: readonly Method[], path: P, handler: Handler<PathParams<P>>): Route
    any<const P extends string>(path: P, handler: Handler<PathParams<P>>): Route
    resource<const P extends string, const N extends string = ParameterName<P>>(
        path: P,
        handlers: ResourceHandlers<P, NoInfer<N>>,
        options?: { parameter?: N },
    ): void
    singleton<const P extends string>(path: P, handlers: SingletonHandlers<P>): void
    group(options: GroupOptions, routes: (route: Router) => void): void
    redirect(from: string, to: string, status?: 301 | 302 | 307 | 308): Route
    fallback(handler: Handler): Route
    /** Mounts a web-standard handler (Hono, auth libraries, MCP servers) at `path` and everything below it. */
    mount(path: string, handler: (request: Request) => Response | Promise<Response>): Route
    /** Serves the files of `directory` under `path`. */
    static(path: string, directory: string, options?: { maxAge?: number; immutable?: boolean }): Route
}

/** The file and line a route was registered at, for messages: the first stack frame outside the framework. */
function callSite(): string {
    const stack = new Error().stack?.split('\n').slice(1) ?? []
    for (const line of stack) {
        const match = /\(?(?:file:\/\/)?([^()]+?):(\d+):\d+\)?$/.exec(line.trim())
        if (match === null) continue
        const path = match[1]!
        // skip the framework's own frames: the router, the route file registry and the boot pipeline
        if (/[\\/](routing[\\/](router|routing|table)|foundation[\\/][^\\/]+)\.(ts|js)$/.test(path) || path.startsWith('node:')) continue
        const relative = path.startsWith(process.cwd()) ? path.slice(process.cwd().length + 1) : path
        return `${relative}:${match[2]}`
    }
    return 'an unknown file'
}

function handlerLabel(handler: Handler<any>): string {
    return handler.name ? handler.name : 'an anonymous handler'
}

/** Records the routes of one route file. */
export class RouterRecorder implements Router {
    readonly #definitions: RouteDefinition[]
    readonly #group: 'web' | 'api' | null
    readonly #stack: GroupOptions[]
    #fallback: RouteDefinition | null = null

    constructor(group: 'web' | 'api' | null, prefix = '', definitions: RouteDefinition[] = []) {
        this.#definitions = definitions
        this.#group = group
        this.#stack = [{ prefix }]
    }

    get definitions(): readonly RouteDefinition[] {
        return this.#definitions
    }

    get fallbackDefinition(): RouteDefinition | null {
        return this.#fallback
    }

    get<const P extends string>(path: P, handler: Handler<PathParams<P>>): Route {
        return this.#add(['GET'], path, handler as Handler<any>)
    }
    post<const P extends string>(path: P, handler: Handler<PathParams<P>>): Route {
        return this.#add(['POST'], path, handler as Handler<any>)
    }
    put<const P extends string>(path: P, handler: Handler<PathParams<P>>): Route {
        return this.#add(['PUT'], path, handler as Handler<any>)
    }
    patch<const P extends string>(path: P, handler: Handler<PathParams<P>>): Route {
        return this.#add(['PATCH'], path, handler as Handler<any>)
    }
    delete<const P extends string>(path: P, handler: Handler<PathParams<P>>): Route {
        return this.#add(['DELETE'], path, handler as Handler<any>)
    }
    options<const P extends string>(path: P, handler: Handler<PathParams<P>>): Route {
        return this.#add(['OPTIONS'], path, handler as Handler<any>)
    }
    match<const P extends string>(methods: readonly Method[], path: P, handler: Handler<PathParams<P>>): Route {
        return this.#add(
            methods.map((method) => method.toUpperCase() as Method),
            path,
            handler as Handler<any>,
        )
    }
    any<const P extends string>(path: P, handler: Handler<PathParams<P>>): Route {
        return this.#add(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'], path, handler as Handler<any>)
    }

    resource<const P extends string, const N extends string = ParameterName<P>>(
        path: P,
        handlers: ResourceHandlers<P, NoInfer<N>>,
        options: { parameter?: N } = {},
    ): void {
        const statics = parsePath(path).filter((segment) => segment.kind === 'static')
        const last = statics.at(-1)?.value ?? 'item'
        const parameter = options.parameter ?? (last.endsWith('s') ? last.slice(0, -1) : last).replaceAll('-', '_')
        const member = `${path}/{${parameter}}`
        const h = handlers as Record<string, Handler<any> | undefined>
        if (h.index) this.#add(['GET'], path, h.index)
        if (h.create) this.#add(['GET'], `${path}/create`, h.create)
        if (h.store) this.#add(['POST'], path, h.store)
        if (h.show) this.#add(['GET'], member, h.show)
        if (h.edit) this.#add(['GET'], `${member}/edit`, h.edit)
        if (h.update) this.#add(['PUT', 'PATCH'], member, h.update)
        if (h.destroy) this.#add(['DELETE'], member, h.destroy)
    }

    singleton<const P extends string>(path: P, handlers: SingletonHandlers<P>): void {
        const h = handlers as Record<string, Handler<any> | undefined>
        if (h.show) this.#add(['GET'], path, h.show)
        if (h.create) this.#add(['GET'], `${path}/create`, h.create)
        if (h.store) this.#add(['POST'], path, h.store)
        if (h.edit) this.#add(['GET'], `${path}/edit`, h.edit)
        if (h.update) this.#add(['PUT', 'PATCH'], path, h.update)
        if (h.destroy) this.#add(['DELETE'], path, h.destroy)
    }

    group(options: GroupOptions, routes: (route: Router) => void): void {
        this.#stack.push(options)
        try {
            routes(this)
        } finally {
            this.#stack.pop()
        }
    }

    redirect(from: string, to: string, status: 301 | 302 | 307 | 308 = 302): Route {
        const handler: Handler = () => redirect(to, status)
        Object.defineProperty(handler, 'name', { value: `redirect to ${to}` })
        return this.#add(['GET', 'HEAD'], from, handler, { linkable: false })
    }

    fallback(handler: Handler): Route {
        const definition = this.#definition(['GET', 'HEAD'], '/', handler as Handler<any>, {})
        this.#fallback = definition
        return this.#chain(definition)
    }

    mount(path: string, handler: (request: Request) => Response | Promise<Response>): Route {
        return this.#add(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'], path, handler as unknown as Handler<any>, {
            kind: 'mount',
            prefixMatch: true,
            linkable: false,
        })
    }

    static(path: string, directory: string, options: { maxAge?: number; immutable?: boolean } = {}): Route {
        const root = normalize(directory)
        const cache = `public, max-age=${options.maxAge ?? 3600}${options.immutable ? ', immutable' : ''}`
        const handler: Handler<{ path: string }> = (request) => {
            // The router has decoded the path already: decoding again would make `%2525` a `%`, and a file named with a
            // `%` could not be served.
            const relative = request.params.path
            const target = normalize(join(root, relative))
            // Dotfiles (`.env`, `.git/`) are never served; `.well-known` is.
            if (relative.includes('\0') || isHiddenPath(relative) || !target.startsWith(root.endsWith(sep) ? root : `${root}${sep}`))
                throw new HttpError(404)
            return file(target).header('cache-control', cache)
        }
        Object.defineProperty(handler, 'name', { value: `static ${directory}` })
        return this.#add(['GET', 'HEAD'], `${path}/{path...}`, handler as Handler<any>, { linkable: false })
    }

    #add(methods: Method[], path: string, handler: Handler<any>, extra: Partial<RouteDefinition> = {}): Route {
        if (typeof handler !== 'function') {
            throw new MimarError(
                'E_INVALID_HANDLER',
                `The route ${methods.join('|')} ${path} was given ${handler === undefined ? 'nothing' : typeof handler} instead of a handler function.`,
            )
        }
        const definition = this.#definition(methods, path, handler, extra)
        parsePath(definition.path)
        this.#definitions.push(definition)
        return this.#chain(definition)
    }

    #definition(methods: Method[], path: string, handler: Handler<any>, extra: Partial<RouteDefinition>): RouteDefinition {
        let prefix = ''
        const middleware: Middleware[] = []
        const without: unknown[] = []
        const constraints: Record<string, Constraint> = {}
        let limits: Limits = { ...defaultLimits }
        let timeout: DurationInput | false = defaultTimeout
        for (const options of this.#stack) {
            if (options.prefix) prefix = joinPaths(prefix, options.prefix)
            middleware.push(...(options.middleware ?? []))
            without.push(...(options.without ?? []))
            Object.assign(constraints, options.where ?? {})
            limits = { ...limits, ...options.limits }
            if (options.timeout !== undefined) timeout = options.timeout
        }
        return {
            methods,
            path: joinPaths(prefix, path),
            handler,
            kind: 'handler',
            middleware,
            without,
            where: constraints,
            limits,
            timeout,
            group: this.#group,
            source: `${callSite()} ${handlerLabel(handler)}`,
            prefixMatch: false,
            linkable: true,
            meta: {},
            ...extra,
        }
    }

    #chain(definition: RouteDefinition): Route {
        const route: Route = {
            middleware(...middleware) {
                definition.middleware.push(...middleware)
                return route
            },
            without(...factories) {
                definition.without.push(...factories)
                return route
            },
            where(parameter, constraint) {
                definition.where[parameter] = constraint
                return route
            },
            limits(limits) {
                definition.limits = { ...definition.limits, ...limits }
                return route
            },
            timeout(limit) {
                definition.timeout = limit
                return route
            },
            head(data) {
                definition.meta = { ...definition.meta, head: data }
                return route
            },
        }
        return route
    }
}
