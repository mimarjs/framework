// Route paths: `{post}` is one segment, `{post?}` an optional last segment, `{path...}` the rest of the path.
import { MimarError } from '../errors/index.ts'

/** The parameters a path supplies: `PathParams<'/posts/{post}/comments/{comment?}'>` is `{ post: string; comment?: string }`. */
export type PathParams<Path extends string> = Path extends `${string}{${infer Param}}${infer Rest}`
    ? (Param extends `${infer Name}?`
          ? { [K in Name]?: string }
          : Param extends `${infer Name}...`
            ? { [K in Name]: string }
            : { [K in Param]: string }) &
          PathParams<Rest>
    : {}

export type Segment =
    | { readonly kind: 'static'; readonly value: string }
    | { readonly kind: 'param'; readonly name: string; readonly optional: boolean }
    | { readonly kind: 'rest'; readonly name: string }

/** `/posts/` and `posts` become `/posts`; repeated slashes collapse. */
export function normalizePath(path: string): string {
    const trimmed = `/${path}`.replace(/\/{2,}/g, '/').replace(/\/+$/, '')
    return trimmed === '' ? '/' : trimmed
}

export function joinPaths(prefix: string, path: string): string {
    return normalizePath(`${prefix}/${path}`)
}

/** Parses a route path and checks its syntax. */
export function parsePath(path: string): Segment[] {
    const normalized = normalizePath(path)
    if (normalized === '/') return []
    const segments: Segment[] = []
    const names = new Set<string>()
    const parts = normalized.slice(1).split('/')
    parts.forEach((part, index) => {
        const last = index === parts.length - 1
        const match = /^\{([A-Za-z_][A-Za-z0-9_]*)(\?|\.\.\.)?\}$/.exec(part)
        if (match === null) {
            if (part.includes('{') || part.includes('}')) {
                throw new MimarError(
                    'E_INVALID_ROUTE_PATH',
                    `The route path ${path} has a malformed segment "${part}". A parameter fills a whole segment: /posts/{post}, /files/{path...}, /posts/{page?}.`,
                )
            }
            segments.push({ kind: 'static', value: part })
            return
        }
        const name = match[1]!
        if (names.has(name)) throw new MimarError('E_INVALID_ROUTE_PATH', `The route path ${path} uses the parameter {${name}} twice.`)
        names.add(name)
        const modifier = match[2]
        if (modifier !== undefined && !last) {
            throw new MimarError(
                'E_INVALID_ROUTE_PATH',
                `In ${path}, {${name}${modifier}} must be the last segment: only the last parameter can be optional or take the rest of the path.`,
            )
        }
        segments.push(modifier === '...' ? { kind: 'rest', name } : { kind: 'param', name, optional: modifier === '?' })
    })
    return segments
}

/** The parameter names of a path, in order. */
export function parameterNames(segments: readonly Segment[]): string[] {
    return segments.filter((segment) => segment.kind !== 'static').map((segment) => (segment as { name: string }).name)
}
