// The request a handler receives. Input is read through validation (M2: `validate()` and `query()`); the methods here
// answer questions about the request and give raw access for webhooks and proxies.
import type { IncomingMessage } from 'node:http'
import { HttpError, MimarError } from '../errors/index.ts'
import { scopeSlot } from '../scope/index.ts'
import { parseSizeBytes } from '../support/index.ts'
import { verifySignedUrl } from './signature.ts'
import { defaultLimits, type Handler, type Limits, type Method, type ResolvedRoute } from './types.ts'

/** A body that has not been read yet: the Node request, or a web stream, or bytes in tests. */
export type BodySource = AsyncIterable<Uint8Array> | null

export interface RequestInit {
    method: Method
    url: URL
    headers: Headers
    ip: string
    id: string
    signal: AbortSignal
    body: BodySource
    raw: IncomingMessage | null
}

const forbiddenKeys: readonly string[] = ['__proto__', 'constructor', 'prototype']

function parseCookies(header: string | null): Map<string, string> {
    const cookies = new Map<string, string>()
    for (const part of (header ?? '').split(';')) {
        const index = part.indexOf('=')
        if (index < 1) continue
        const name = part.slice(0, index).trim()
        if (cookies.has(name)) continue
        const value = part
            .slice(index + 1)
            .trim()
            .replace(/^"(.*)"$/, '$1')
        try {
            cookies.set(name, decodeURIComponent(value))
        } catch {
            cookies.set(name, value)
        }
    }
    return cookies
}

function mediaTypes(accept: string | null): { type: string; quality: number; index: number }[] {
    return (accept ?? '')
        .split(',')
        .map((part, index) => {
            const [type = '', ...parameters] = part.split(';').map((piece) => piece.trim())
            const q = parameters.find((parameter) => parameter.startsWith('q='))
            return { type: type.toLowerCase(), quality: q ? Number(q.slice(2)) : 1, index }
        })
        .filter((entry) => entry.type !== '' && entry.quality > 0)
        .sort((a, b) => b.quality - a.quality || a.index - b.index)
}

function typeMatches(pattern: string, type: string): boolean {
    if (pattern === '*/*' || pattern === type) return true
    const [patternMain, patternSub] = pattern.split('/')
    const [main, sub] = type.split('/')
    return (patternSub === '*' && patternMain === main) || (patternMain === '*' && patternSub === sub)
}

/** Parses JSON, refusing prototype keys and nesting deeper than `depth`. */
export function parseJsonBody(text: string, depth: number): unknown {
    let value: unknown
    try {
        value = JSON.parse(text, (key, inner: unknown) => {
            if (forbiddenKeys.includes(key)) throw new HttpError(400, `The JSON body contains the forbidden key "${key}".`)
            if (inner !== null && typeof inner === 'object' && !Array.isArray(inner)) return Object.assign(Object.create(null), inner)
            return inner
        })
    } catch (error) {
        if (error instanceof HttpError) throw error
        throw new HttpError(400, 'The request body is not valid JSON.')
    }
    const measure = (node: unknown, level: number): void => {
        if (level > depth) throw new HttpError(400, `The JSON body is nested more than ${depth} levels deep.`)
        if (node !== null && typeof node === 'object') for (const child of Object.values(node)) measure(child, level + 1)
    }
    measure(value, 0)
    return value
}

export class HttpRequest<Params = {}> {
    readonly method: Method
    /** The URL as the client asked for it; scheme and host come from trusted proxies' headers when there are any. */
    readonly url: URL
    readonly path: string
    readonly headers: Headers
    readonly id: string
    readonly ip: string
    /** Aborted when the client goes away, the route times out or the unit of work ends. */
    readonly signal: AbortSignal
    /** The Node request, when there is one (not for `app.fetch` or in-process tests). */
    readonly raw: IncomingMessage | null

    #params: Readonly<Record<string, string>> = Object.freeze({})
    #route: ResolvedRoute | null = null
    #limits: Readonly<Limits> = defaultLimits
    #body: BodySource
    #bytes: Promise<Uint8Array> | null = null
    #cookies: Map<string, string> | null = null
    readonly #finished: (() => void | Promise<void>)[] = []

    constructor(init: RequestInit) {
        this.method = init.method
        this.url = init.url
        this.path = init.url.pathname
        this.headers = init.headers
        this.id = init.id
        this.ip = init.ip
        this.signal = init.signal
        this.raw = init.raw
        this.#body = init.body
    }

    /** The kernel attaches the matched route and its parameters. */
    static attachRoute(request: HttpRequest<unknown>, route: ResolvedRoute, params: Readonly<Record<string, string>>): void {
        request.#route = route
        request.#params = Object.freeze({ ...params })
        request.#limits = route.limits
    }

    /** The callbacks registered with `onFinish`, for the kernel to run after the response. */
    static finishCallbacks(request: HttpRequest<unknown>): readonly (() => void | Promise<void>)[] {
        return request.#finished
    }

    get params(): Params {
        return this.#params as Params
    }

    /** The route this request matched, or null (404s and the health route). */
    get route(): ResolvedRoute | null {
        return this.#route
    }

    param(name: keyof Params & string): string {
        const value = this.#params[name]
        if (value === undefined) {
            throw new MimarError('E_UNKNOWN_PARAMETER', `The route ${this.#route?.path ?? this.path} has no parameter "${name}".`)
        }
        return value
    }

    /** The parameter as an integer; a value that is not one is a 404, so a mangled URL is "not found", not a crash. */
    paramInt(name: keyof Params & string): number {
        const value = this.param(name)
        if (!/^-?\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new HttpError(404)
        return Number(value)
    }

    header(name: string): string | null {
        return this.headers.get(name)
    }

    cookie(name: string): string | null {
        this.#cookies ??= parseCookies(this.headers.get('cookie'))
        return this.#cookies.get(name) ?? null
    }

    bearerToken(): string | null {
        const match = /^Bearer\s+(.+)$/i.exec(this.headers.get('authorization') ?? '')
        return match ? match[1]!.trim() : null
    }

    isSecure(): boolean {
        return this.url.protocol === 'https:'
    }

    /** The body is JSON. */
    isJson(): boolean {
        return /[/+]json\b/i.test(this.headers.get('content-type') ?? '')
    }

    /** The client's preferred response type is JSON. */
    wantsJson(): boolean {
        const [first] = mediaTypes(this.headers.get('accept'))
        return first !== undefined && /[/+]json$/.test(first.type)
    }

    /** The client expects JSON back: it asked for it, or it is a script that did not ask for HTML. */
    expectsJson(): boolean {
        if (this.wantsJson()) return true
        if (this.isInertia()) return false
        return this.headers.get('x-requested-with') === 'XMLHttpRequest' && !this.accepts('text/html')
    }

    /** The best of `types` for the Accept header, or null when none is acceptable. No Accept header accepts anything. */
    accepts(...types: string[]): string | null {
        const accepted = mediaTypes(this.headers.get('accept'))
        if (accepted.length === 0) return types[0] ?? null
        for (const entry of accepted) {
            const found = types.find((type) => typeMatches(entry.type, type.toLowerCase()))
            if (found) return found
        }
        return null
    }

    isInertia(): boolean {
        return this.headers.get('x-inertia') === 'true'
    }

    isPrefetch(): boolean {
        return /prefetch/i.test(this.headers.get('sec-purpose') ?? this.headers.get('purpose') ?? '')
    }

    /** Whether the URL carries a valid signature that has not expired (`signedRoute`, `temporarySignedRoute`). */
    hasValidSignature(): boolean {
        return verifySignedUrl(this.url)
    }

    /** Whether this request was routed to one of `handlers`. */
    routeIs(...handlers: Handler<any>[]): boolean {
        return this.#route !== null && handlers.includes(this.#route.handler)
    }

    /** Runs `callback` after the response has been sent. */
    onFinish(callback: () => void | Promise<void>): void {
        this.#finished.push(callback)
    }

    /** The raw body, read once, within the route's size limit. */
    bytes(): Promise<Uint8Array> {
        this.#bytes ??= this.#read()
        return this.#bytes
    }

    async text(): Promise<string> {
        return new TextDecoder().decode(await this.bytes())
    }

    /** The raw parsed JSON body, unvalidated: for webhooks. Objects have no prototype; prototype keys are refused. */
    async json<T = unknown>(): Promise<T> {
        return parseJsonBody(await this.text(), this.#limits.jsonDepth) as T
    }

    /** The body as a stream, for proxies. Can be read once, instead of the other body methods. */
    stream(): ReadableStream<Uint8Array> {
        const source = this.#take()
        return ReadableStream.from(source ?? [])
    }

    #take(): BodySource {
        if (this.#bytes !== null) throw new MimarError('E_BODY_READ', 'The request body was already read; it can be streamed or read once.')
        const source = this.#body
        this.#body = null
        this.#bytes = Promise.resolve(new Uint8Array())
        return source
    }

    async #read(): Promise<Uint8Array> {
        const source = this.#body
        this.#body = null
        if (source === null) return new Uint8Array()
        const limit = parseSizeBytes(String(this.#limits.body)) ?? Number(this.#limits.body)
        const declared = Number(this.headers.get('content-length') ?? Number.NaN)
        if (Number.isFinite(declared) && declared > limit)
            throw new HttpError(413, `The request body is larger than the ${this.#limits.body} limit.`)
        const chunks: Uint8Array[] = []
        let size = 0
        for await (const chunk of source) {
            size += chunk.byteLength
            if (size > limit) throw new HttpError(413, `The request body is larger than the ${this.#limits.body} limit.`)
            chunks.push(chunk)
        }
        return Buffer.concat(chunks)
    }
}

/** The current request, for helpers that need it (`url.current()`, `redirectRoute`). */
export const requestSlot = scopeSlot<HttpRequest<unknown>>('request')

/** The request of the current scope, or an error naming `helper` when there is none (a command, a job). */
export function currentRequest(helper: string): HttpRequest<unknown> {
    return requestSlot.require(helper, `${helper} needs the current request, and this unit of work is not a request.`)
}
