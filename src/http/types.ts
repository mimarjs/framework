// The shapes every part of the HTTP layer shares.
import type { DurationInput, SizeInput } from '../support/index.ts'
import type { HttpRequest } from './request.ts'
import type { HttpResponse } from './response.ts'

export type Method = 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'OPTIONS'
export const methods: readonly Method[] = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']

/** The one handler signature: a request in, a response out. */
export type Handler<Params = {}> = (request: HttpRequest<Params>) => HttpResponse | Promise<HttpResponse>

export type Next = (request: HttpRequest) => Promise<HttpResponse>

/** Code before `await next(request)` runs before the handler; code after it sees the finished response. */
export type Middleware = (request: HttpRequest, next: Next) => Promise<HttpResponse>

/** The safety limits of a route. Over a limit, the request is answered before the handler runs. */
export interface Limits {
    /** The largest body, while it streams in. Default 2mb; over it: 413. */
    body: SizeInput
    /** The total size of uploaded files. Default 16mb; over it: 413. */
    uploads: SizeInput
    /** Form fields. Default 1000; over it: 413. */
    fields: number
    /** Uploaded files. Default 20; over it: 413. */
    files: number
    /** JSON nesting depth. Default 32; over it: 400. */
    jsonDepth: number
}

export const defaultLimits: Readonly<Limits> = Object.freeze({ body: '2mb', uploads: '16mb', fields: 1000, files: 20, jsonDepth: 32 })

/** How long a route may take unless it says otherwise with `.timeout()`. */
export const defaultTimeout: DurationInput = '30s'

/** What the router resolved a request to. The kernel runs it; `route:list` and URL generation read it. */
export interface ResolvedRoute {
    readonly methods: readonly Method[]
    readonly path: string
    readonly handler: Handler<any>
    /** Route and group middleware, in order. The middleware group (web, api) is applied by the kernel. */
    readonly middleware: readonly Middleware[]
    /** Middleware factories to leave out of the group and global stacks for this route. */
    readonly without: readonly unknown[]
    readonly group: 'web' | 'api' | null
    readonly limits: Readonly<Limits>
    readonly timeout: DurationInput | false
    /** How the handler should be called: an ordinary handler, a web-standard fetch handler, or a raw Node listener. */
    readonly kind: 'handler' | 'mount' | 'node'
    /** Where it was registered, for messages: `routes/web.ts` or `app/http/handlers/posts.ts show`. */
    readonly source: string
    /** Data other modules attach to the route: `head` (the view module's head metadata). */
    readonly meta: Readonly<Record<string, unknown>>
}

export type MatchResult =
    | {
          readonly kind: 'found'
          readonly route: ResolvedRoute
          readonly params: Readonly<Record<string, string>>
          /** The path in the route's spelling: static segments as the route writes them, parameters as they were sent. */
          readonly path?: string
      }
    | { readonly kind: 'method-not-allowed'; readonly allowed: readonly Method[] }
    | { readonly kind: 'not-found' }

/** The router as the kernel sees it. */
export interface RouteMatcher {
    match(method: Method, path: string, host: string): MatchResult
    /** The fallback route, if one was registered. */
    fallback(): ResolvedRoute | null
}

/** How `request.validate(input)` reaches the validation layer without the HTTP layer depending on it. */
export const validateWith = Symbol.for('mimar.validateWith')

/** Something `request.validate()` accepts: an input that says who may send it. */
export interface Validates<T> {
    [validateWith](request: HttpRequest<unknown>): Promise<T>
}
