// The request a handler receives. Input is read through validation (M2: `validate()` and `query()`); the methods here
// answer questions about the request and give raw access for webhooks and proxies.
import type { IncomingMessage } from 'node:http'
import { HttpError, MimarError } from '../errors/index.ts'
import { scopeSlot } from '../scope/index.ts'
import { type DurationInput, parseSizeBytes, type SizeInput } from '../support/index.ts'
import { milliseconds } from '../time/index.ts'
import type { Output, Shape } from '../validation/index.ts'
import { parseForm } from './form.ts'
import { verifySignedUrl } from './signature.ts'
import { defaultLimits, type Handler, type Limits, type Method, type ResolvedRoute, type Validates, validateWith } from './types.ts'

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

/** How much body may be read before the request is routed, and for how long: from the routes the request may reach. */
export interface BodyLimitBeforeRouting {
    readonly body: SizeInput
    readonly timeout: DurationInput | false
}

/** A size limit in bytes: `'2mb'` or a number. */
export function sizeBytes(size: SizeInput): number {
    return parseSizeBytes(String(size)) ?? Number(size)
}

// Parsed objects have no prototype, so `constructor` and `prototype` are keys like any other; `__proto__` is refused,
// since code that copies the values into an ordinary object may still treat it as the prototype.
const forbiddenKeys: readonly string[] = ['__proto__']

/** The media type of a Content-Type header, lower-cased and without its parameters: `application/json`. */
export function mediaTypeOf(header: string | null): string {
    return (header ?? '').split(';', 1)[0]!.trim().toLowerCase()
}

/** The charsets a JSON or form body may be declared in. It is read as UTF-8, and US-ASCII is a part of UTF-8. */
const readableCharsets: readonly string[] = ['utf-8', 'utf8', 'us-ascii']

/**
 * Refuses, with 415, a JSON or form body whose Content-Type declares a charset other than UTF-8: it is read as UTF-8,
 * so any character outside ASCII would come out as another.
 */
export function checkCharset(header: string | null): void {
    const charset = /;\s*charset\s*=\s*"?([^";\s]*)/i.exec(header ?? '')?.[1]?.toLowerCase()
    if (charset !== undefined && !readableCharsets.includes(charset))
        throw new HttpError(415, `The request body is declared in the charset "${charset.slice(0, 40)}": send JSON and forms in UTF-8.`)
}

/** Whether a media type is JSON: `application/json`, or a type with the `+json` suffix. */
export function isJsonType(type: string): boolean {
    return type.endsWith('/json') || type.endsWith('+json')
}

/**
 * The path the router matches: repeated slashes collapsed and percent-encoded letters, digits and `-._~` decoded. A
 * check written on `request.path` then sees `/admin/users` whether the client sent `//admin//users` or `/%61dmin/users`.
 * Other escapes stay as they are, and so does a trailing slash.
 */
function canonicalPath(pathname: string): string {
    return pathname.replace(/\/{2,}/g, '/').replace(/%[0-9A-Fa-f]{2}/g, (encoded) => {
        const character = String.fromCharCode(Number.parseInt(encoded.slice(1), 16))
        return /^[A-Za-z0-9\-._~]$/.test(character) ? character : encoded
    })
}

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

/** Parses JSON into objects without a prototype, refusing the `__proto__` key and nesting deeper than `depth`. */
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
    #method: Method
    /** The URL as the client asked for it; scheme and host come from trusted proxies' headers when there are any. */
    readonly url: URL
    readonly headers: Headers
    readonly id: string
    readonly ip: string
    /** Aborted when the client goes away, the route times out or the unit of work ends. */
    readonly signal: AbortSignal
    /** The Node request, when there is one (not for `app.fetch` or in-process tests). */
    readonly raw: IncomingMessage | null

    #path: string
    #params: Readonly<Record<string, string>> = Object.freeze({})
    #route: ResolvedRoute | null = null
    #limits: Readonly<Limits> = defaultLimits
    #beforeRouting: ((request: HttpRequest<unknown>) => BodyLimitBeforeRouting) | null = null
    #body: BodySource
    #bytes: Promise<Uint8Array> | null = null
    #streamed = false
    #cookies: Map<string, string> | null = null
    #input: Promise<{ data: unknown; source: 'form' | 'json' }> | null = null
    readonly #finished: (() => void | Promise<void>)[] = []

    constructor(init: RequestInit) {
        this.#method = init.method
        this.url = init.url
        this.#path = canonicalPath(init.url.pathname)
        this.headers = init.headers
        this.id = init.id
        this.ip = init.ip
        this.signal = init.signal
        this.raw = init.raw
        this.#body = init.body
    }

    get method(): Method {
        return this.#method
    }

    /**
     * The path as the router sees it: repeated slashes collapsed, and `%61` read as `a`. Once a route matched, the
     * path of that route: a static segment spelled as the route writes it (`/a%2Bb/x` reads `/a+b/x`), without the
     * trailing slash a POST may have, and the parameters as they were sent. The query is in `url`.
     */
    get path(): string {
        return this.#path
    }

    /** spoofMethod() turns a form's POST into the PUT, PATCH or DELETE its `_method` field asks for, before routing. */
    static overrideMethod(request: HttpRequest<unknown>, method: 'PUT' | 'PATCH' | 'DELETE'): void {
        if (request.#method !== 'POST')
            throw new MimarError('E_METHOD_OVERRIDE', `Only a POST can become ${method}, not a ${request.#method}.`)
        request.#method = method
    }

    /**
     * The kernel says how much body may be read before the route is known (by spoofMethod): the most any route the
     * request may reach allows. The route's own limit is checked again once it is attached.
     */
    static limitBeforeRouting(request: HttpRequest<unknown>, limit: (request: HttpRequest<unknown>) => BodyLimitBeforeRouting): void {
        request.#beforeRouting = limit
    }

    /** The kernel attaches the matched route, its parameters, and the path in the route's spelling. */
    static attachRoute(
        request: HttpRequest<unknown>,
        route: ResolvedRoute,
        params: Readonly<Record<string, string>>,
        path: string = request.#path,
    ): void {
        request.#path = path
        request.#route = route
        request.#params = Object.freeze({ ...params })
        request.#limits = route.limits
    }

    /** A cookie as the client sent it, before encryptCookies() decrypted anything: for code that protects its own cookie. */
    static rawCookie(request: HttpRequest<unknown>, name: string): string | null {
        return parseCookies(request.headers.get('cookie')).get(name) ?? null
    }

    /** The cookies as the client sent them, for encryptCookies(). */
    static rawCookies(request: HttpRequest<unknown>): ReadonlyMap<string, string> {
        return parseCookies(request.headers.get('cookie'))
    }

    /** Replaces the cookies `cookie()` reads: encryptCookies() puts the decrypted values here. */
    static replaceCookies(request: HttpRequest<unknown>, cookies: ReadonlyMap<string, string>): void {
        request.#cookies = new Map(cookies)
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
        return isJsonType(mediaTypeOf(this.headers.get('content-type')))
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

    /**
     * The validated body: `const form = await request.validate(StorePost)`. Only an input that declared who may send it
     * (`.authorize(...)`) is accepted. Throws ValidationError (422, or back to the form) when the rules fail.
     */
    validate<T>(input: Validates<T>): Promise<T> {
        const validator = (input as Partial<Validates<T>> | null)?.[validateWith]
        if (typeof validator !== 'function') {
            throw new MimarError(
                'E_INPUT_NOT_AUTHORIZED',
                'request.validate() takes an input that says who may send it: input({ … }).authorize(anyone), .authorize(authenticated) or .authorize(() => can(PostPolicy.create)).',
            )
        }
        return validator.call(input, this)
    }

    /** The validated query string: `await request.query({ page: v.number().integer().min(1) })`. */
    async query<S extends Shape>(shape: S): Promise<Output<S>> {
        const { validateQuery } = await import('../validation/index.ts')
        return validateQuery(shape, this.url.searchParams)
    }

    /**
     * The parsed body, for the validation layer: JSON as sent, forms with bracket notation into objects and lists. Not a
     * free-form input bag for handlers; they validate.
     */
    static parsedBody(request: HttpRequest<unknown>): Promise<{ data: unknown; source: 'form' | 'json' }> {
        request.#input ??= request.#parse()
        return request.#input
    }

    async #parse(): Promise<{ data: unknown; source: 'form' | 'json' }> {
        // The media type decides, never a word anywhere in the header: `text/plain; a=/json` is not JSON, and a page on
        // another site can send text/plain without asking first.
        const type = mediaTypeOf(this.headers.get('content-type'))
        if (isJsonType(type) || type === 'application/x-www-form-urlencoded') checkCharset(this.headers.get('content-type'))
        if (isJsonType(type)) {
            const text = await this.text()
            return { data: text.trim() === '' ? {} : parseJsonBody(text, this.#limits.jsonDepth), source: 'json' }
        }
        if (type === 'application/x-www-form-urlencoded') {
            return {
                data: parseForm(await this.text(), { maxFields: this.#limits.fields, maxDepth: this.#limits.jsonDepth }),
                source: 'form',
            }
        }
        if (type === 'multipart/form-data') {
            const { parseMultipart } = await import('./multipart.ts')
            // The parser keeps to the form's own limits (fields, files, uploads), not to the body limit as a whole.
            return { data: await parseMultipart(this, this.#limits, this.#take()), source: 'form' }
        }
        return { data: {}, source: 'form' }
    }

    /** The raw body, read once, within the route's size limit. */
    bytes(): Promise<Uint8Array> {
        this.#bytes ??= this.#read()
        // Middleware that runs before routing (spoofMethod) may have read the body under the limit of another route the
        // request could have reached; the route's own limit, attached since, still holds.
        const { size, bytes: limit } = this.#bodyLimit()
        return this.#bytes.then((bytes) => {
            if (bytes.byteLength > limit) throw new HttpError(413, `The request body is larger than the ${size} limit.`)
            return bytes
        })
    }

    async text(): Promise<string> {
        return new TextDecoder().decode(await this.bytes())
    }

    /** The raw parsed JSON body, unvalidated: for webhooks. Objects have no prototype; prototype keys are refused. */
    async json<T = unknown>(): Promise<T> {
        checkCharset(this.headers.get('content-type'))
        return parseJsonBody(await this.text(), this.#limits.jsonDepth) as T
    }

    /**
     * The body as a stream, for proxies, within the route's size limit (past it, the stream fails with the 413) and its
     * timeout. Can be read once, instead of the other body methods; a body middleware has read already (spoofMethod
     * reads a form's) comes from memory.
     */
    stream(): ReadableStream<Uint8Array> {
        if (this.#bytes !== null && !this.#streamed) {
            this.#streamed = true
            const bytes = this.bytes()
            return ReadableStream.from(
                (async function* () {
                    yield await bytes
                })(),
            )
        }
        const source = this.#take()
        this.#streamed = true
        return ReadableStream.from(source === null ? [] : this.#chunks(source))
    }

    #take(): BodySource {
        if (this.#bytes !== null) throw new MimarError('E_BODY_READ', 'The request body was already read; it can be streamed or read once.')
        const source = this.#body
        this.#body = null
        this.#bytes = Promise.resolve(new Uint8Array())
        return source
    }

    /** The body limit that holds now: the route's, or before routing the most of any route the request may reach. */
    #bodyLimit(): { size: SizeInput; bytes: number } {
        const size = this.#route === null && this.#beforeRouting !== null ? this.#beforeRouting(this).body : this.#limits.body
        return { size, bytes: sizeBytes(size) }
    }

    async #read(): Promise<Uint8Array> {
        const source = this.#body
        this.#body = null
        if (source === null) return new Uint8Array()
        const chunks: Uint8Array[] = []
        for await (const chunk of this.#chunks(source)) chunks.push(chunk)
        return Buffer.concat(chunks)
    }

    /**
     * The body's chunks, within the size limit that holds now. Reading stops when the request's signal aborts (the route
     * ran out of time, or the client left) and, before routing, when the most time any route the request may reach
     * allows has passed: a body that trickles in is cut off as a slow handler is.
     */
    async *#chunks(source: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array, void, undefined> {
        const { size: allowed, bytes: limit } = this.#bodyLimit()
        const declared = Number(this.headers.get('content-length') ?? Number.NaN)
        if (Number.isFinite(declared) && declared > limit) throw new HttpError(413, `The request body is larger than the ${allowed} limit.`)
        const timeout = this.#route === null && this.#beforeRouting !== null ? this.#beforeRouting(this).timeout : false
        const iterator = source[Symbol.asyncIterator]()
        let timer: ReturnType<typeof setTimeout> | undefined
        let stop = (): void => {}
        const stopped = new Promise<never>((_resolve, reject) => {
            stop = () => reject(this.signal.reason)
            if (timeout !== false)
                timer = setTimeout(
                    () => reject(new HttpError(503, `The request took longer than ${String(timeout)}.`)),
                    milliseconds(timeout),
                )
        })
        stopped.catch(() => {})
        if (this.signal.aborted) stop()
        else this.signal.addEventListener('abort', stop, { once: true })
        let finished = false
        let size = 0
        try {
            for (;;) {
                const next = await Promise.race([iterator.next(), stopped])
                if (next.done === true) {
                    finished = true
                    return
                }
                size += next.value.byteLength
                if (size > limit) throw new HttpError(413, `The request body is larger than the ${allowed} limit.`)
                yield next.value
            }
        } finally {
            clearTimeout(timer)
            this.signal.removeEventListener('abort', stop)
            // Stops reading without waiting for the client to send more. The rest is not drained: the answer to a body
            // that was not read to its end closes the connection.
            if (!finished) void Promise.resolve(iterator.return?.()).catch(() => {})
        }
    }
}

/** The current request, for helpers that need it (`url.current()`, `redirectRoute`). */
export const requestSlot = scopeSlot<HttpRequest<unknown>>('request')

/**
 * What the HTTP layer needs from the session: `back()` reads the last page viewed and `csrf()` the token. Set by
 * startSession(), so this module never imports the session.
 */
export interface SessionBridge {
    previousUrl(): string | null
    token(): string
}

export const sessionBridgeSlot = scopeSlot<SessionBridge>('sessionBridge')

/** The request of the current scope, or an error naming `helper` when there is none (a command, a job). */
export function currentRequest(helper: string): HttpRequest<unknown> {
    return requestSlot.require(helper, `${helper} needs the current request, and this unit of work is not a request.`)
}
