// The route table: compiled once at boot into a tree of path segments. Static segments beat parameters, constrained
// parameters beat plain ones, and parameters beat the rest-of-path wildcard, whatever the registration order.
import type { StartupProblem } from '../errors/index.ts'
import { MimarError } from '../errors/index.ts'
import { type Handler, type MatchResult, type Method, middlewareName, type ResolvedRoute, type RouteMatcher } from '../http/index.ts'
import { formatList } from '../support/index.ts'
import { normalizePath, parameterNames, parsePath, type Segment } from './paths.ts'
import type { Constraint, RouteDefinition } from './router.ts'

interface Entry {
    readonly route: ResolvedRoute
    readonly names: readonly string[]
    readonly constraints: Readonly<Record<string, Constraint>>
    readonly definition: RouteDefinition
}

interface Node {
    readonly statics: Map<string, Node>
    readonly params: { readonly key: string; readonly node: Node }[]
    rest: Node | null
    readonly routes: Map<Method, Entry>
}

const newNode = (): Node => ({ statics: new Map(), params: [], rest: null, routes: new Map() })

/** One row of `route:list`. */
export interface RouteListing {
    readonly methods: readonly Method[]
    readonly path: string
    readonly handler: string
    readonly middleware: readonly string[]
    readonly group: 'web' | 'api' | null
    readonly source: string
}

function resolved(definition: RouteDefinition): ResolvedRoute {
    return Object.freeze({
        methods: Object.freeze([...definition.methods]),
        path: definition.path,
        handler: definition.handler,
        middleware: Object.freeze([...definition.middleware]),
        without: Object.freeze([...definition.without]),
        group: definition.group,
        limits: Object.freeze({ ...definition.limits }),
        timeout: definition.timeout,
        kind: definition.kind,
        source: definition.source,
        meta: Object.freeze({ ...definition.meta }),
    })
}

export class RouteTable implements RouteMatcher {
    readonly #root = newNode()
    readonly #problems: StartupProblem[] = []
    readonly #byHandler = new Map<Handler<any>, RouteDefinition[]>()
    readonly #definitions: readonly RouteDefinition[]
    readonly #fallback: ResolvedRoute | null
    readonly #appUrl: string

    constructor(definitions: readonly RouteDefinition[], fallback: RouteDefinition | null = null, appUrl = 'http://localhost:8000') {
        this.#definitions = definitions
        this.#fallback = fallback === null ? null : resolved(fallback)
        this.#appUrl = appUrl
        for (const definition of definitions) this.#insert(definition)
        for (const [handler, routes] of this.#byHandler) {
            const paths = [...new Set(routes.map((route) => route.path))]
            if (paths.length > 1) {
                this.#problems.push({
                    code: 'E_HANDLER_ON_TWO_ROUTES',
                    message: `The handler ${handler.name || '(anonymous)'} is registered on ${paths.length} routes, so a link to it would be ambiguous:\n${routes
                        .map((route) => `  ${route.methods.join('|')} ${route.path}  (${route.source})`)
                        .join('\n')}\nGive each route its own handler, or replace the extra paths with route.redirect().`,
                })
            }
        }
    }

    /** Problems found while compiling: conflicting routes, a handler on two paths. Reported at boot. */
    problems(): readonly StartupProblem[] {
        return this.#problems
    }

    /** The application's base URL, for absolute URLs outside a request. */
    get appUrl(): string {
        return this.#appUrl
    }

    fallback(): ResolvedRoute | null {
        return this.#fallback
    }

    /** Every route, in the order it was registered, without the fallback. */
    all(): readonly ResolvedRoute[] {
        return this.#definitions.map(resolved)
    }

    match(method: Method, path: string, _host: string): MatchResult {
        const normalized = normalizePath(path)
        const segments = normalized === '/' ? [] : normalized.slice(1).split('/')
        const allowed = new Set<Method>()
        // Without a `%`, every segment is spelled as it reads: the route's path is the path asked for.
        const found = this.#search(this.#root, segments, 0, [], normalized.includes('%') ? [] : normalized, method, allowed)
        if (found !== null) return found
        if (allowed.size > 0) return { kind: 'method-not-allowed', allowed: [...allowed] }
        return { kind: 'not-found' }
    }

    /** The routes for `route:list`, sorted by path. */
    list(): RouteListing[] {
        return [...this.#definitions]
            .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.methods.join() < b.methods.join() ? -1 : 1))
            .map((definition) => ({
                methods: definition.methods,
                path: definition.path,
                handler: definition.source,
                middleware: definition.middleware.map(middlewareName),
                group: definition.group,
                source: definition.source,
            }))
    }

    /** The routes `route()` can link to, in the order they were registered: what `mimar types` writes for the browser. */
    linkable(): readonly { readonly methods: readonly Method[]; readonly path: string; readonly handler: Handler<never> }[] {
        return this.#definitions
            .filter((definition) => definition.linkable)
            .map((definition) => ({ methods: definition.methods, path: definition.path, handler: definition.handler }))
    }

    /** The route `handler` is registered on, for URL generation. */
    routeOf(handler: Handler<any>, helper: string): RouteDefinition {
        const routes = this.#byHandler.get(handler)
        if (routes === undefined || routes.length === 0) {
            const name = handler.name || 'This handler'
            throw new MimarError(
                'E_HANDLER_NOT_ROUTED',
                `${helper}: ${name} is not registered on any route, so there is no URL for it. Register it in a route file: route.get('/path', ${handler.name || 'handler'}).`,
            )
        }
        return routes[0]!
    }

    #insert(definition: RouteDefinition): void {
        let segments: Segment[]
        try {
            segments = parsePath(definition.path)
        } catch (error) {
            this.#problems.push({ code: 'E_INVALID_ROUTE_PATH', message: `${(error as Error).message} (${definition.source})` })
            return
        }
        if (definition.linkable) {
            const list = this.#byHandler.get(definition.handler) ?? []
            list.push(definition)
            this.#byHandler.set(definition.handler, list)
        }
        const last = segments.at(-1)
        const variants: Segment[][] = [segments]
        if (last?.kind === 'param' && last.optional) variants.unshift(segments.slice(0, -1))
        if (definition.prefixMatch) variants.push([...segments, { kind: 'rest', name: '*' }])
        for (const variant of variants) this.#place(definition, variant)
    }

    #place(definition: RouteDefinition, segments: readonly Segment[]): void {
        let node = this.#root
        for (const segment of segments) {
            if (segment.kind === 'static') {
                let next = node.statics.get(segment.value)
                if (next === undefined) {
                    next = newNode()
                    node.statics.set(segment.value, next)
                }
                node = next
            } else if (segment.kind === 'param') {
                const constraint = definition.where[segment.name]
                const key = constraint?.name ?? ''
                let entry = node.params.find((candidate) => candidate.key === key)
                if (entry === undefined) {
                    entry = { key, node: newNode() }
                    // constrained parameters are tried before plain ones
                    if (key === '') node.params.push(entry)
                    else
                        node.params.splice(
                            node.params.findIndex((candidate) => candidate.key === '') === -1
                                ? node.params.length
                                : node.params.findIndex((candidate) => candidate.key === ''),
                            0,
                            entry,
                        )
                }
                node = entry.node
            } else {
                node.rest ??= newNode()
                node = node.rest
            }
        }
        const entry: Entry = {
            route: resolved(definition),
            names: parameterNames(segments as Segment[]),
            constraints: definition.where,
            definition,
        }
        for (const method of definition.methods) {
            const existing = node.routes.get(method)
            if (existing !== undefined && existing.definition !== definition) {
                this.#problems.push({
                    code: 'E_ROUTE_CONFLICT',
                    message: `Two routes answer ${method} ${definition.path}:\n  ${existing.definition.source}\n  ${definition.source}\nRemove one, or change one of the paths.`,
                })
                continue
            }
            node.routes.set(method, entry)
        }
    }

    /**
     * `values` are the decoded parameters found so far; `spelled` the segments so far as `request.path` gives them: a
     * static segment as the route writes it (`/a%2Bb` matched `/a+b`), a parameter as it was sent. A string is the
     * whole path, when it reads as it is spelled.
     */
    #search(
        node: Node,
        segments: readonly string[],
        index: number,
        values: string[],
        spelled: readonly string[] | string,
        method: Method,
        allowed: Set<Method>,
    ): MatchResult | null {
        if (index === segments.length) return this.#accept(node, values, spelled, method, allowed)
        const raw = segments[index]!
        let decoded: string
        try {
            decoded = decodeURIComponent(raw)
        } catch {
            return null
        }
        const next = node.statics.get(decoded)
        if (next !== undefined) {
            const found = this.#search(
                next,
                segments,
                index + 1,
                values,
                typeof spelled === 'string' ? spelled : [...spelled, decoded],
                method,
                allowed,
            )
            if (found !== null) return found
        }
        if (decoded !== '') {
            for (const param of node.params) {
                const found = this.#search(
                    param.node,
                    segments,
                    index + 1,
                    [...values, decoded],
                    typeof spelled === 'string' ? spelled : [...spelled, raw],
                    method,
                    allowed,
                )
                if (found !== null) return found
            }
        }
        if (node.rest !== null) {
            const rest = segments
                .slice(index)
                .map((part) => {
                    try {
                        return decodeURIComponent(part)
                    } catch {
                        return part
                    }
                })
                .join('/')
            const found = this.#accept(
                node.rest,
                [...values, rest],
                typeof spelled === 'string' ? spelled : [...spelled, ...segments.slice(index)],
                method,
                allowed,
            )
            if (found !== null) return found
        }
        return null
    }

    #accept(
        node: Node,
        values: readonly string[],
        spelled: readonly string[] | string,
        method: Method,
        allowed: Set<Method>,
    ): MatchResult | null {
        if (node.routes.size === 0) return null
        const entry = node.routes.get(method)
        const candidates = entry === undefined ? [...node.routes.values()] : [entry]
        for (const candidate of candidates) {
            const params: Record<string, string> = {}
            let valid = true
            candidate.names.forEach((name, index) => {
                const value = values[index]
                if (value === undefined) return
                const constraint = candidate.constraints[name]
                if (constraint !== undefined && !constraint.test(value)) valid = false
                if (name !== '*') params[name] = value
            })
            if (!valid) continue
            if (entry !== undefined)
                return {
                    kind: 'found',
                    route: candidate.route,
                    params,
                    path: typeof spelled === 'string' ? spelled : `/${spelled.join('/')}`,
                }
            for (const one of candidate.route.methods) allowed.add(one)
        }
        return null
    }
}

/** Explains a route table to a person: the handlers registered, for messages. */
export function describeHandlers(table: RouteTable): string {
    return formatList(table.list().map((row) => row.handler))
}
