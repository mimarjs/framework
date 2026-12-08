// The HTTP kernel: one request in, one response out, in the order of the request lifecycle.
//
//   1. wrap the request; resolve scheme, host and client address through trusted proxies; assign a request id;
//      open the scope; answer the health route before any middleware
//   2. global middleware → routing (405, OPTIONS, HEAD, trailing slash, static files, fallback, 404)
//   3. group middleware (web or api) → route middleware → body checks → handler, under the route's timeout
//   4. an error anywhere becomes a response before it travels back out through middleware
//   5. after the response: onFinish callbacks, deferred work, the request log line
import { randomUUID } from 'node:crypto'
import diagnostics from 'node:diagnostics_channel'
import { existsSync, statSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { BlockList, isIP, type Socket } from 'node:net'
import { join, normalize, sep } from 'node:path'
import { HttpError, MimarError } from '../errors/index.ts'
import { type LogManager, logFields } from '../log/index.ts'
import { openScope, requestUrlSlot, type ScopeApplication, type ScopeHandle } from '../scope/index.ts'
import { isHiddenPath } from '../support/index.ts'
import { milliseconds, now } from '../time/index.ts'
import { compose, fixedSecurityHeaders, isMiddleware } from './middleware.ts'
import type { DurationInput, SizeInput } from '../support/index.ts'
import {
    type BodyLimitBeforeRouting,
    type BodySource,
    checkCharset,
    HttpRequest,
    isJsonType,
    mediaTypeOf,
    parseJsonBody,
    requestSlot,
    sizeBytes,
} from './request.ts'
import { declaredStatus, renderError, renderOwn } from './render.ts'
import { file, fromWebResponse, HttpResponse, withFrameworkHeaders } from './response.ts'
import { defaultLimits, defaultTimeout, type Method, methods, type Middleware, type ResolvedRoute, type RouteMatcher } from './types.ts'
import { prepare, toWebResponse, writeToNode } from './write.ts'

/** The request as the kernel receives it from a Node server, `app.fetch` or the test client. */
export interface IncomingRequest {
    method: string
    /** Path and query, as sent: `/posts?page=2`. */
    target: string
    headers: Headers
    remoteAddress: string
    /**
     * False when the caller did not say who sent the request (`fetch()` without an address): `remoteAddress` is then a
     * stand-in, and is never trusted as a proxy.
     */
    peerKnown?: boolean
    /** Whether the connection itself was TLS. */
    encrypted: boolean
    body: BodySource
    raw: IncomingMessage | null
    /** Aborted when the client goes away. */
    signal?: AbortSignal
    /** Values for the request's scope, set before any middleware runs: a test's signed-in user. */
    slots?: readonly [symbol, unknown][]
}

/** A check the health route runs: `check.database()`, or your own with `check('billing', …)` from mimarjs/health. */
export interface HealthCheck {
    /** The name the health route lists when the check fails. */
    readonly name: string
    /** How long the check may take, in milliseconds: 2,000 when omitted. */
    readonly timeout?: number
    /** Throws when what it checks is unwell. `signal` is aborted when the check runs out of time. */
    run(signal: AbortSignal): Promise<void>
}

/** How long a health check may take when it does not say. */
const healthCheckTimeout = 2000
/** How long a health result is reused, so a storm of probes runs the checks once a second at most. */
const healthReuse = 1000

/** One run of the health checks: the names that failed, and when it settled (null while it runs). */
interface HealthRun {
    failed: Promise<string[]>
    settled: number | null
}

class HealthCheckTimeoutError extends MimarError {
    constructor(name: string, timeout: number) {
        super('E_HEALTH_CHECK_TIMEOUT', `The health check "${name}" did not finish within ${timeout} ms.`)
    }
}

/** A route's clock: started with its first middleware, stopped once its handler has answered. */
class Deadline {
    /** The 503, once the time has run out. */
    expired: HttpError | null = null
    readonly #timer: ReturnType<typeof setTimeout>
    #reject: ((error: HttpError) => void) | null = null

    constructor(limit: number, expire: () => HttpError) {
        this.#timer = setTimeout(() => {
            this.expired = expire()
            this.#reject?.(this.expired)
        }, limit)
    }

    /** The handler's answer, or the 503 when the time runs out first. The clock stops either way. */
    async race<T>(answer: Promise<T>): Promise<T> {
        try {
            const reached = new Promise<never>((_resolve, reject) => {
                // The time may have run out while the body was read.
                if (this.expired !== null) reject(this.expired)
                else this.#reject = reject
            })
            return await Promise.race([answer, reached])
        } finally {
            this.stop()
        }
    }

    stop(): void {
        clearTimeout(this.#timer)
        this.#reject = null
    }
}

export interface ErrorHandling {
    /** The application's renderers (`exceptions.render`); null when none applies. */
    render(error: unknown, request: HttpRequest<unknown>): Promise<HttpResponse | null>
    /** The HTML page for an error status: the application's error pages, or the debug page. Null for the built-in page. */
    page?(status: number, message: string, error: unknown, request: HttpRequest<unknown>): Promise<HttpResponse | null>
    /** Records an error (log and report hooks); the kernel calls it for 5xx and status-less errors. */
    report(error: unknown, context: Record<string, unknown>): void
    debug: boolean
}

export interface KernelOptions {
    app: ScopeApplication
    matcher: RouteMatcher
    middleware: { global: readonly Middleware[]; web: readonly Middleware[]; api: readonly Middleware[] }
    errors: ErrorHandling
    trustedProxies: readonly string[]
    /** The configured URL (APP_URL), for requests that carry no usable Host. */
    appUrl: string
    health?: { path: string; checks: readonly HealthCheck[] } | null
    /** Serves files from this folder when no route matches a GET or HEAD (the `public/` folder). */
    publicDirectory?: string | null
    /** Answers a GET or HEAD no route or public file matched, or gives null: the files of storage disks. */
    files?: ((request: HttpRequest, path: string) => Promise<HttpResponse | null>) | null
    log?: LogManager | null
}

/** Publishes start, end and error events for every request: `mimar:http.request`. */
export const httpRequestChannel = diagnostics.tracingChannel<{ request: HttpRequest<unknown>; response?: HttpResponse }>(
    'mimar:http.request',
)

function proxyList(rules: readonly string[]): BlockList | 'all' | null {
    if (rules.includes('*')) return 'all'
    if (rules.length === 0) return null
    const list = new BlockList()
    for (const rule of rules) {
        const [address = '', prefix] = rule.split('/')
        const type = isIP(address) === 6 ? 'ipv6' : 'ipv4'
        if (prefix === undefined) list.addAddress(address, type)
        else list.addSubnet(address, Number(prefix), type)
    }
    return list
}

/**
 * A host as the Host and X-Forwarded-Host headers may give it: a name or an address, and a port. Nothing that could end
 * the authority of a URL (`/`, `?`, `#`, `@`, `\`), which would let the header replace the path the request is routed to.
 */
const hostPattern = /^(?:\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9_.-]+)(?::\d{1,5})?$/

/** An address as a proxy may write it in X-Forwarded-For, without a port: `203.0.113.9:4711` and `[2001:db8::1]:80` too. */
function forwardedAddress(entry: string): string | null {
    const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(entry)
    const withPort = /^(\d+\.\d+\.\d+\.\d+):\d+$/.exec(entry)
    const address = (bracketed?.[1] ?? withPort?.[1] ?? entry).replace(/^::ffff:/i, '')
    return isIP(address) === 0 ? null : address
}

function isTrusted(list: BlockList | 'all' | null, address: string): boolean {
    if (list === null) return false
    if (list === 'all') return true
    const plain = address.replace(/^::ffff:/, '')
    const type = isIP(plain) === 6 ? 'ipv6' : 'ipv4'
    return isIP(plain) !== 0 && list.check(plain, type)
}

/** How long a connection closed after a refused body goes on dropping what the client sends, so it sees the answer. */
const lingerMilliseconds = 1000

/**
 * Closes the connection once the answer is written, as `Connection: close` does, but first reads and drops what the
 * client still sends, for a second at most. Closing a connection with unread data makes the operating system reset it,
 * and a client still sending may then lose the answer it was sent. The connection joins `closing`, whose requests are
 * never handled: Node goes on reading requests from it until it is gone.
 */
function closeAfterAnswer(socket: Socket, outgoing: ServerResponse, closing: WeakSet<Socket>): void {
    outgoing.setHeader('connection', 'close')
    closing.add(socket)
    // Node ends a `Connection: close` connection with destroySoon() once the answer is written.
    socket.destroySoon = () => {
        socket.end()
        socket.resume()
        const timer = setTimeout(() => socket.destroy(), lingerMilliseconds)
        socket.once('close', () => clearTimeout(timer))
    }
}

export class HttpKernel {
    readonly #options: KernelOptions
    readonly #proxies: BlockList | 'all' | null
    readonly #pipelines = new WeakMap<ResolvedRoute, (request: HttpRequest) => Promise<HttpResponse>>()
    readonly #global: (request: HttpRequest) => Promise<HttpResponse>
    readonly #inFlight = new Set<Promise<unknown>>()
    #healthRun: HealthRun | null = null
    /** Each request's own abort controller: aborted when the client leaves, the route times out or the request ends. */
    readonly #aborts = new WeakMap<HttpRequest, AbortController>()
    /** Each routed request's clock, for routes with a timeout. */
    readonly #deadlines = new WeakMap<HttpRequest, Deadline>()
    /** Connections that close after refusing a body that was still arriving. */
    readonly #closing = new WeakSet<Socket>()

    constructor(options: KernelOptions) {
        this.#options = options
        this.#proxies = proxyList(options.trustedProxies)
        this.#global = compose(
            options.middleware.global,
            (request) => this.#route(request),
            (error, request) => this.#error(error, request),
        )
    }

    /** How many requests are being handled now. */
    get inFlight(): number {
        return this.#inFlight.size
    }

    /** Waits until every request in flight has finished (graceful shutdown). */
    async drain(): Promise<void> {
        while (this.#inFlight.size > 0) await Promise.allSettled([...this.#inFlight])
    }

    /** A Node request listener. */
    readonly listener = (incoming: IncomingMessage, outgoing: ServerResponse): void => {
        // The connection, kept here: a request whose body is given up is detached from it.
        const socket = incoming.socket
        // A request the client sent after an answer that closes its connection is dropped unanswered, as the client
        // was told: the connection is only kept a moment longer so that the client can read that answer.
        if (this.#closing.has(socket)) {
            incoming.resume()
            return
        }
        const client = new AbortController()
        outgoing.on('close', () => {
            if (!outgoing.writableFinished) client.abort(new Error('The client closed the connection.'))
        })
        const headers = new Headers()
        for (let index = 0; index < incoming.rawHeaders.length; index += 2) {
            try {
                headers.append(incoming.rawHeaders[index]!, incoming.rawHeaders[index + 1]!)
            } catch {
                // a header Node accepted but the Headers class refuses is dropped
            }
        }
        const work = this.#run(
            {
                method: incoming.method ?? 'GET',
                target: incoming.url ?? '/',
                headers,
                remoteAddress: incoming.socket.remoteAddress ?? '',
                encrypted: (incoming.socket as { encrypted?: boolean }).encrypted === true,
                body: incoming,
                raw: incoming,
                signal: client.signal,
            },
            (response, head, signal, secure) => {
                if (response.statusCode < 400 || incoming.complete) return writeToNode(response, outgoing, head, signal, secure)
                // A refusal sent before the body has arrived in full (over a limit, too slow, not wanted) closes the
                // connection once it is written: otherwise Node would go on reading whatever the client still sends.
                // Node may hold the rest of the body already, parsed once this turn of the event loop ends: a body
                // that has arrived in full keeps the connection, and the requests after it are answered.
                return new Promise((resolve) => setImmediate(resolve)).then(() => {
                    if (!incoming.complete) closeAfterAnswer(socket, outgoing, this.#closing)
                    return writeToNode(response, outgoing, head, signal, secure)
                })
            },
        ).catch((error: unknown) => {
            this.#options.errors.report(error, { during: 'writing the response' })
            if (!outgoing.headersSent) outgoing.writeHead(500).end()
            else outgoing.destroy()
        })
        this.#track(work)
    }

    /**
     * Handles a web-standard Request: for `app.fetch`, other runtimes and in-process tests. `remoteAddress` is the
     * connecting peer: without it, `request.ip` reads 127.0.0.1 and no forwarded header is believed, whatever
     * TRUSTED_PROXIES says. `slots` are scope values the request starts with (the test harness's signed-in user).
     */
    async fetch(request: Request, remoteAddress?: string, options: { slots?: readonly [symbol, unknown][] } = {}): Promise<Response> {
        const url = new URL(request.url)
        const headers = new Headers(request.headers)
        if (!headers.has('host')) headers.set('host', url.host)
        let result: Response | undefined
        const work = this.#run(
            {
                method: request.method,
                target: `${url.pathname}${url.search}`,
                headers,
                remoteAddress: remoteAddress ?? '127.0.0.1',
                peerKnown: remoteAddress !== undefined,
                encrypted: url.protocol === 'https:',
                body: request.body as BodySource,
                raw: null,
                signal: request.signal,
                ...(options.slots === undefined ? {} : { slots: options.slots }),
            },
            async (response, head, signal, secure) => {
                result = toWebResponse(response, head, signal, secure)
            },
        )
        this.#track(work)
        await work
        return result!
    }

    #track(work: Promise<unknown>): void {
        this.#inFlight.add(work)
        void work.finally(() => this.#inFlight.delete(work))
    }

    async #run(
        incoming: IncomingRequest,
        send: (response: HttpResponse, head: boolean, signal: AbortSignal, secure: boolean) => Promise<void>,
    ): Promise<void> {
        const started = performance.now()
        const { app } = this.#options
        let request: HttpRequest | null = null
        let handle: ScopeHandle | null = null
        let response: HttpResponse | undefined
        try {
            const abort = new AbortController()
            if (incoming.signal?.aborted) abort.abort(incoming.signal.reason)
            else incoming.signal?.addEventListener('abort', () => abort.abort(incoming.signal?.reason), { once: true })
            request = this.#wrap(incoming, abort.signal)
            this.#aborts.set(request, abort)
            HttpRequest.limitBeforeRouting(request, this.#limitBeforeRouting)
            handle = openScope(app, 'request', {
                signal: abort.signal,
                slots: [
                    ...(incoming.slots ?? []),
                    requestSlot.entry(request),
                    requestUrlSlot.entry(request.url),
                    logFields.entry({ request: { id: request.id, method: request.method, path: request.path } }),
                ],
            })
            const current = request
            const signal = handle.scope.signal
            // The health route answers a load balancer every few seconds: it is not traced.
            const health = this.#options.health
            const traced = httpRequestChannel.hasSubscribers && !(health && current.path === health.path)
            await handle.run(async () => {
                let answered = await (traced
                    ? httpRequestChannel.tracePromise(() => this.#respond(current), { request: current })
                    : this.#respond(current))
                if (answered.session.length > 0) {
                    app.report(
                        new MimarError(
                            'E_SESSION_NOT_STARTED',
                            `The response to ${current.method} ${current.path} flashes to the session (with(), withErrors() or withInput()), but the route has no session. Move the route to routes/web.ts, or add startSession() to its middleware.`,
                        ),
                    )
                }
                const secure = current.isSecure()
                try {
                    answered = prepare(answered, secure)
                } catch (error) {
                    answered = await this.#unprepared(error, current, secure)
                }
                response = answered
                await send(answered, current.method === 'HEAD', signal, secure)
            })
        } catch (error) {
            // Only reachable for requests that could not be wrapped (a malformed URL) or a failure while sending.
            if (request === null) {
                response = withFrameworkHeaders(await renderError(error, null, { debug: false, json: false }), fixedSecurityHeaders)
                await send(prepare(response, false), false, new AbortController().signal, false)
                return
            }
            throw error
        } finally {
            if (request !== null && handle !== null) {
                const finished = request
                const scopeHandle = handle
                await scopeHandle.run(async () => {
                    for (const callback of HttpRequest.finishCallbacks(finished)) {
                        try {
                            await callback()
                        } catch (error) {
                            app.report(error, { during: 'request.onFinish' })
                        }
                    }
                    this.#logRequest(finished, response!, performance.now() - started)
                })
                await scopeHandle.finish()
            }
        }
    }

    #wrap(incoming: IncomingRequest, signal: AbortSignal): HttpRequest {
        const method = incoming.method.toUpperCase() as Method
        if (!(methods as readonly string[]).includes(method))
            throw new HttpError(501, `The method ${incoming.method.slice(0, 20)} is not supported.`)
        const trusted = incoming.peerKnown !== false && isTrusted(this.#proxies, incoming.remoteAddress)
        const forwarded = (name: string) => (trusted ? (incoming.headers.get(name)?.split(',')[0]?.trim() ?? null) : null)
        const scheme = forwarded('x-forwarded-proto') ?? (incoming.encrypted ? 'https' : 'http')
        const host = forwarded('x-forwarded-host') || incoming.headers.get('host') || new URL(this.#options.appUrl).host
        if (!hostPattern.test(host)) throw new HttpError(400, 'The Host header is malformed.')
        if (!incoming.target.startsWith('/')) throw new HttpError(400, 'The request target must be a path.')
        let url: URL
        try {
            url = new URL(`${scheme === 'https' ? 'https' : 'http'}://${host}${incoming.target}`)
        } catch {
            throw new HttpError(400, 'The request URL is malformed.')
        }
        let ip = incoming.remoteAddress.replace(/^::ffff:/, '')
        if (trusted) {
            const chain = (incoming.headers.get('x-forwarded-for') ?? '')
                .split(',')
                .map((part) => part.trim())
                .filter(Boolean)
            // From the right, each entry is the address the proxy after it saw; the first one that is not a trusted proxy
            // is the client, and anything to its left was written by the client. When every address is trusted (`*`),
            // only the peer is known to be a proxy: the right-most entry is the client. A value that is not an address
            // ends the walk at the last one that was.
            for (let index = chain.length - 1; index >= 0; index--) {
                const address = forwardedAddress(chain[index]!)
                if (address === null) break
                ip = address
                if (this.#proxies === 'all' || !isTrusted(this.#proxies, address)) break
            }
        }
        const incomingId = trusted ? incoming.headers.get('x-request-id') : null
        const id = incomingId !== null && /^[\w.:-]{1,128}$/.test(incomingId) ? incomingId : randomUUID()
        return new HttpRequest({
            method,
            url,
            headers: incoming.headers,
            ip,
            id,
            signal,
            body: incoming.body,
            raw: incoming.raw,
        })
    }

    async #respond(request: HttpRequest): Promise<HttpResponse> {
        try {
            const health = this.#options.health
            if (health && request.path === health.path) return await this.#health(health.checks)
            return await this.#global(request)
        } catch (error) {
            return this.#error(error, request)
        }
    }

    async #route(request: HttpRequest): Promise<HttpResponse> {
        if (request.path.length > 1 && request.path.endsWith('/')) {
            const trimmed = request.path.replace(/\/+$/, '') || '/'
            if (request.method === 'GET' || request.method === 'HEAD') {
                // Built from request.path, whose repeated slashes are collapsed: the target starts with one slash and is
                // a path on this site. From the path as sent, `//evil.com/` would send the browser to evil.com.
                return new HttpResponse(308, { kind: 'empty' }, { location: `/${trimmed.replace(/^[/\\]+/, '')}${request.url.search}` })
            }
            return this.#dispatch(request, trimmed)
        }
        return this.#dispatch(request, request.path)
    }

    async #dispatch(request: HttpRequest, path: string): Promise<HttpResponse> {
        const { matcher } = this.#options
        const result = matcher.match(request.method === 'HEAD' ? 'GET' : request.method, path, request.url.hostname)
        if (result.kind === 'found') {
            HttpRequest.attachRoute(request, result.route, result.params, result.path ?? path)
            return this.#pipeline(result.route)(request)
        }
        if (result.kind === 'method-not-allowed') {
            const allow = [
                ...new Set([...result.allowed, ...(result.allowed.includes('GET') ? (['HEAD'] as Method[]) : []), 'OPTIONS']),
            ].join(', ')
            if (request.method === 'OPTIONS') return new HttpResponse(204, { kind: 'empty' }, { allow })
            throw new HttpError(405, undefined, { allow })
        }
        if (request.method === 'GET' || request.method === 'HEAD') {
            const asset = this.#publicFile(path)
            if (asset !== null) return file(asset).header('cache-control', 'public, max-age=3600')
            const served = (await this.#options.files?.(request, path)) ?? null
            if (served !== null) return served
        }
        const fallback = matcher.fallback()
        if (fallback !== null) {
            HttpRequest.attachRoute(request, fallback, {})
            return this.#pipeline(fallback)(request)
        }
        throw new HttpError(404)
    }

    #publicFile(path: string): string | null {
        const root = this.#options.publicDirectory
        if (!root) return null
        let decoded: string
        try {
            decoded = decodeURIComponent(path)
        } catch {
            return null
        }
        // Dotfiles (`.env`, `.git/`) are never served from the public folder; `.well-known` is.
        if (decoded.includes('\0') || isHiddenPath(decoded)) return null
        const candidate = normalize(join(root, decoded))
        if (candidate !== root && !candidate.startsWith(root.endsWith(sep) ? root : `${root}${sep}`)) return null
        if (!existsSync(candidate)) return null
        try {
            return statSync(candidate).isFile() ? candidate : null
        } catch {
            return null
        }
    }

    /**
     * How much body may be read before routing, and for how long. spoofMethod reads a form POST's body to learn whether
     * it becomes a PUT, PATCH or DELETE, so the most any of the routes for those methods at this path allows: the largest
     * body limit and the longest timeout, or the default limit and no timeout of its own when none matches (the server's
     * request timeout still holds). Asked only when a body is read before routing.
     */
    readonly #limitBeforeRouting = (request: HttpRequest<unknown>): BodyLimitBeforeRouting => {
        // As routing will see the path: a trailing slash is ignored for methods other than GET.
        const path = request.path.length > 1 ? request.path.replace(/\/+$/, '') || '/' : request.path
        let body: SizeInput | null = null
        let timeout: DurationInput | false | null = null
        for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'] as const) {
            const result = this.#options.matcher.match(method, path, request.url.hostname)
            if (result.kind !== 'found') continue
            const { limits, timeout: allowed } = result.route
            if (body === null || sizeBytes(limits.body) > sizeBytes(body)) body = limits.body
            if (timeout === null || (timeout !== false && (allowed === false || milliseconds(allowed) > milliseconds(timeout))))
                timeout = allowed
        }
        // A path without such routes keeps to the defaults: it is answered 404 or 405 once the form is read.
        return { body: body ?? defaultLimits.body, timeout: timeout ?? defaultTimeout }
    }

    #pipeline(route: ResolvedRoute): (request: HttpRequest) => Promise<HttpResponse> {
        let pipeline = this.#pipelines.get(route)
        if (pipeline !== undefined) return pipeline
        const { middleware } = this.#options
        const group = route.group === 'web' ? middleware.web : route.group === 'api' ? middleware.api : []
        const stack = [...group, ...route.middleware].filter((item) => !route.without.some((target) => isMiddleware(item, target)))
        const rescue = (error: unknown, request: HttpRequest) => this.#error(error, request)
        const run = compose(
            stack,
            async (request) => {
                try {
                    return await this.#handler(route, request)
                } catch (error) {
                    return rescue(error, request)
                }
            },
            rescue,
        )
        const limit = route.timeout === false ? false : milliseconds(route.timeout)
        pipeline = limit === false ? run : (request) => this.#timed(route, request, limit, run)
        this.#pipelines.set(route, pipeline)
        return pipeline
    }

    /**
     * Runs a route's middleware and handler on the route's clock. Time runs from its first middleware, so reading the
     * body counts wherever that happens (csrf(), the checks before the handler, the handler itself). When it runs out,
     * the request's signal aborts with a 503, which stops a body being read, and the handler is no longer waited for.
     * The clock stops once the handler has answered: what middleware does with the response is not timed.
     */
    async #timed(
        route: ResolvedRoute,
        request: HttpRequest,
        limit: number,
        run: (request: HttpRequest) => Promise<HttpResponse>,
    ): Promise<HttpResponse> {
        const deadline = new Deadline(limit, () => {
            const expired = new HttpError(503, `The request took longer than ${String(route.timeout)}.`)
            this.#aborts.get(request)?.abort(expired)
            this.#options.errors.report(expired, { route: route.path })
            return expired
        })
        this.#deadlines.set(request, deadline)
        try {
            return await run(request)
        } finally {
            deadline.stop()
        }
    }

    async #handler(route: ResolvedRoute, request: HttpRequest): Promise<HttpResponse> {
        const deadline = this.#deadlines.get(request)
        // The route ran out of time in its middleware: the handler does not start.
        if (deadline?.expired) throw deadline.expired
        if (route.kind === 'mount') return this.#mounted(route, request, deadline)
        if (route.kind === 'handler' && request.method !== 'GET' && request.method !== 'HEAD') {
            // Bodies are read and checked before application code runs, so an oversized or malformed body never reaches it.
            // A body still arriving when the route's time runs out stops being read: the request's signal aborts.
            const type = mediaTypeOf(request.header('content-type'))
            if (isJsonType(type) || type === 'application/x-www-form-urlencoded') checkCharset(request.header('content-type'))
            if (isJsonType(type)) parseJsonBody(await request.text(), route.limits.jsonDepth ?? defaultLimits.jsonDepth)
            else if (type === 'application/x-www-form-urlencoded') await request.bytes()
        }
        const returned: unknown = route.handler(request)
        // A handler that answered at once has nothing to time out.
        if (typeof (returned as PromiseLike<unknown> | null)?.then !== 'function') {
            deadline?.stop()
            return this.#checked(returned, route)
        }
        const result = Promise.resolve(returned)
        return this.#checked(await (deadline === undefined ? result : deadline.race(result)), route)
    }

    /**
     * Calls a mounted web-standard handler with the route's limits: its body stream fails past the body limit, and the
     * answer is then 413 whatever the handler made of that; a body declared larger is refused before it runs. The
     * route's timeout holds as for any handler.
     */
    async #mounted(route: ResolvedRoute, request: HttpRequest, deadline: Deadline | undefined): Promise<HttpResponse> {
        const declared = Number(request.header('content-length') ?? Number.NaN)
        if (Number.isFinite(declared) && declared > sizeBytes(route.limits.body))
            throw new HttpError(413, `The request body is larger than the ${route.limits.body} limit.`)
        let refused: unknown = null
        let body: ReadableStream<Uint8Array> | null = null
        if (request.method !== 'GET' && request.method !== 'HEAD') {
            const reader = request.stream().getReader()
            body = new ReadableStream<Uint8Array>({
                async pull(controller) {
                    try {
                        const { done, value } = await reader.read()
                        if (done) controller.close()
                        else controller.enqueue(value)
                    } catch (error) {
                        refused = error
                        controller.error(error)
                    }
                },
                cancel: (reason) => reader.cancel(reason),
            })
        }
        const web = new Request(request.url, {
            method: request.method,
            headers: new Headers(request.headers),
            body,
            duplex: 'half',
            signal: request.signal,
        } as RequestInit)
        const answered = Promise.resolve((route.handler as unknown as (request: Request) => Response | Promise<Response>)(web))
        const response = await (deadline === undefined ? answered : deadline.race(answered))
        if (refused instanceof HttpError) throw refused
        return fromWebResponse(response)
    }

    #checked(response: unknown, route: ResolvedRoute): HttpResponse {
        if (response instanceof HttpResponse) return response
        throw new TypeError(
            `The handler for ${route.methods.join('|')} ${route.path} returned ${response === undefined ? 'nothing' : typeof response}, not a response. Return json(…), html(…), redirect(…) or another response helper.`,
        )
    }

    /** The prepared error response for a response that could not be prepared (a cookie a browser would refuse). */
    async #unprepared(error: unknown, request: HttpRequest, secure: boolean): Promise<HttpResponse> {
        try {
            return prepare(await this.#error(error, request), secure)
        } catch (failure) {
            // The error's own response cannot be sent either (a renderer that sets such a cookie): the built-in one is.
            this.#options.errors.report(failure, { during: 'preparing the error response' })
            const json = request.route?.group === 'api'
            return prepare(await renderError(failure, request, { debug: this.#options.errors.debug, json }), secure)
        }
    }

    async #error(error: unknown, request: HttpRequest): Promise<HttpResponse> {
        const { errors } = this.#options
        // A 4xx the error declares itself (the framework's errors, an error with render()) is not reported; any other is.
        const status = declaredStatus(error)
        if (status === null || status >= 500) errors.report(error, {})
        // 1. the error's own render(), 2. the application's renderers, 3. its status, 4. a 500
        try {
            const own = await renderOwn(error, request)
            if (own !== null) return own
        } catch (failure) {
            errors.report(failure, { during: 'the render() method of the error' })
        }
        try {
            const custom = await errors.render(error, request)
            if (custom !== null) return custom
        } catch (failure) {
            errors.report(failure, { during: 'an exceptions.render callback' })
        }
        return renderError(error, request, {
            debug: errors.debug,
            json: request.route?.group === 'api',
            page: async (code, message) => {
                try {
                    return (await errors.page?.(code, message, error, request)) ?? null
                } catch (failure) {
                    errors.report(failure, { during: `rendering the ${code} error page` })
                    return null
                }
            },
        })
    }

    /**
     * The health route's answer. The checks run concurrently, each within its timeout; their result is shared by the
     * probes that arrive while they run and for a second after, on the application clock.
     */
    async #health(checks: readonly HealthCheck[]): Promise<HttpResponse> {
        const at = now().epochMilliseconds
        const last = this.#healthRun
        const reuse = last !== null && (last.settled === null || (at >= last.settled && at - last.settled < healthReuse))
        const run = reuse ? last : this.#startHealthRun(checks)
        const failed = await run.failed
        const body = failed.length === 0 ? { status: 'up' } : { status: 'down', failed }
        // Answered before the global stack, so without securityHeaders(): the fixed ones are set here.
        return new HttpResponse(
            failed.length === 0 ? 200 : 503,
            { kind: 'json', value: body },
            { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...fixedSecurityHeaders },
        )
    }

    #startHealthRun(checks: readonly HealthCheck[]): HealthRun {
        const run: HealthRun = { failed: Promise.resolve([]), settled: null }
        run.failed = Promise.all(checks.map(async (check) => ((await this.#runCheck(check)) ? null : check.name))).then((names) => {
            run.settled = now().epochMilliseconds
            return names.filter((name) => name !== null).sort()
        })
        this.#healthRun = run
        return run
    }

    /** Runs one check within its timeout; whether it passed. A failure is reported with the check's name. */
    async #runCheck(check: HealthCheck): Promise<boolean> {
        const timeout = check.timeout ?? healthCheckTimeout
        const controller = new AbortController()
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
            await Promise.race([
                Promise.resolve().then(() => check.run(controller.signal)),
                new Promise<never>((_resolve, reject) => {
                    timer = setTimeout(() => {
                        const error = new HealthCheckTimeoutError(check.name, timeout)
                        controller.abort(error)
                        reject(error)
                    }, timeout)
                }),
            ])
            return true
        } catch (error) {
            this.#options.errors.report(error, { healthCheck: check.name })
            return false
        } finally {
            clearTimeout(timer)
        }
    }

    #logRequest(request: HttpRequest, response: HttpResponse, durationMs: number): void {
        const log = this.#options.log
        if (!log) return
        const status = response?.statusCode ?? 500
        log.write(status >= 500 ? 'error' : 'info', `${request.method} ${request.path} ${status}`, {
            status,
            durationMs: Math.round(durationMs * 10) / 10,
            ip: request.ip,
        })
    }
}
