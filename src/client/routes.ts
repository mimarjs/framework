// Links in the browser. Browser code cannot import handlers to call `route()`, so `mimar types` writes
// `.mimar/routes.ts`, one `clientRoute()` per handler, typed from the handler through `import type`. This file runs in
// the browser: it imports nothing at run time.
import type { Query, RouteArgs } from '../routing/index.ts'

/** What a generated route gives Inertia's `<Link href>` and `<Form action>`: the URL and its method. */
export interface RouteTarget<M extends string> {
    readonly url: string
    readonly method: M
}

/**
 * A route for browser code, typed from its handler `H`: `routes.posts.show({ post: 42 })` is `{ url, method }`,
 * `routes.posts.show.url({ post: 42 }, { tab: 'comments' })` the URL, with the same arguments as the server's `route()`.
 */
export interface ClientRoute<H, M extends string> {
    (...args: RouteArgs<H>): RouteTarget<M>
    /** The method: `'get'`, `'post'`, `'put'`, `'patch'` or `'delete'`. */
    readonly method: M
    /** The route's path: `/posts/{post}`. */
    readonly path: string
    /** The URL, with the parameters filled in and the query after them. */
    url(...args: RouteArgs<H>): string
}

type Segment = { readonly kind: 'static'; readonly value: string } | { readonly kind: 'param' | 'optional' | 'rest'; readonly name: string }

function parse(path: string): Segment[] {
    return path
        .split('/')
        .filter((part) => part !== '')
        .map((part): Segment => {
            const match = /^\{([A-Za-z_][A-Za-z0-9_]*)(\?|\.\.\.)?\}$/.exec(part)
            if (match === null) return { kind: 'static', value: part }
            const kind = match[2] === '?' ? 'optional' : match[2] === '...' ? 'rest' : 'param'
            return { kind, name: match[1]! }
        })
}

/** A route key: a string, a number, or a row from the page's props, by its `id`. */
function keyOf(value: unknown, name: string, path: string): string {
    if (typeof value === 'string' || typeof value === 'number') return String(value)
    if (value !== null && typeof value === 'object') {
        const id = (value as { id?: unknown }).id
        if (typeof id === 'string' || typeof id === 'number') return String(id)
    }
    throw new Error(`The route ${path}: the parameter \`${name}\` must be a string, a number or an object with an id.`)
}

function build(path: string, segments: readonly Segment[], params: Readonly<Record<string, unknown>> = {}, query: Query = {}): string {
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
            if (segment.kind === 'optional') continue
            throw new Error(`The route ${path} needs the parameter \`${segment.name}\`.`)
        }
        const key = keyOf(value, segment.name, path)
        parts.push(segment.kind === 'rest' ? key.split('/').map(encodeURIComponent).join('/') : encodeURIComponent(key))
    }
    const unknown = Object.keys(params).filter((name) => !names.has(name) && params[name] !== undefined)
    if (unknown.length > 0) {
        throw new Error(
            `The route ${path} has no parameter${unknown.length === 1 ? '' : 's'} ${unknown.map((name) => `\`${name}\``).join(', ')}. Pass query values in the second argument.`,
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

/** A route for browser code. `.mimar/routes.ts` is made of these; there is no need to call it yourself. */
export function clientRoute<H, M extends string>(method: M, path: string): ClientRoute<H, M> {
    const segments = parse(path)
    const url = (...args: unknown[]): string =>
        build(path, segments, args[0] as Record<string, unknown> | undefined, args[1] as Query | undefined)
    const target = (...args: unknown[]): RouteTarget<M> => ({ url: url(...args), method })
    return Object.freeze(Object.assign(target, { method, path, url })) as unknown as ClientRoute<H, M>
}
