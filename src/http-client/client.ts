// A client: options for outgoing requests (base URL, headers, timeout, retries, throw, safe) and the verbs that send
// them. Every modifier returns a new client, so a configured client is a template that requests start from.
import diagnostics from 'node:diagnostics_channel'
import { MimarError } from '../errors/index.ts'
import { refuseOutsideStep, type Scope, scope } from '../scope/index.ts'
import { type DurationInput, parseSizeBytes, type SizeInput } from '../support/index.ts'
import { sleep } from '../task/index.ts'
import { clockIsFrozen, milliseconds } from '../time/index.ts'
import { appendParameters, encodeBody, type HttpQueryOptions, type HttpRequestOptions } from './body.ts'
import { ConnectionError, displayUrl, HttpClientError, ResponseTooLargeError, TimeoutError } from './errors.ts'
import { addressPolicy, HttpClientManager, transportFor } from './manager.ts'
import { type BodyLifecycle, discardBody, HttpResponse } from './response.ts'
import { checkUrlWithoutResolving } from './safe.ts'
import { type BodyValue, failureReason, type Transport } from './transport.ts'

/** What `mimar:httpClient.request` publishes for each attempt of an outgoing request. */
export interface HttpClientRequestEvent {
    readonly method: string
    /** The full URL. Subscribers that record it should leave out the query string, where keys often appear. */
    readonly url: string
    /** The outgoing headers. A `start` subscriber may add one (a tracer adds `traceparent`) before the request is sent. */
    readonly headers: Headers
    /** 1 for the first attempt, 2 for the first retry, … */
    readonly attempt: number
    /** The response's status, once it has arrived. */
    status: number | null
}

/** Traces every attempt of an outgoing request: subscribe with `diagnostics.tracingChannel('mimar:httpClient.request')`. */
export const httpClientRequestChannel = diagnostics.tracingChannel<HttpClientRequestEvent>('mimar:httpClient.request')

/** Options of `retry()`. */
export interface HttpRetryOptions {
    /**
     * Whether to try again after this failure. `response` is null when no response arrived. Default: retry a connection
     * failure, a timeout, and a 4xx or 5xx response.
     */
    readonly when?: (error: Error, response: HttpResponse | null) => boolean
}

/** Options of `safe()`. */
export interface HttpSafeOptions {
    /** The largest response body to read. Default `'10mb'`. */
    readonly maxResponseSize?: SizeInput
}

interface RetryState {
    readonly times: number
    readonly backoff: readonly number[]
    readonly when: ((error: Error, response: HttpResponse | null) => boolean) | null
}

interface ClientState {
    readonly baseUrl: string | null
    readonly headers: Readonly<Record<string, string>>
    readonly timeout: { readonly milliseconds: number; readonly label: string }
    readonly retry: RetryState | null
    readonly throwOnFailure: boolean
    readonly maxResponseSize: number | null
}

interface Prepared {
    readonly method: string
    readonly url: URL
    readonly headers: Headers
    readonly body: BodyValue | null
    readonly timeout: { readonly milliseconds: number; readonly label: string }
    readonly scope: Scope
    readonly manager: HttpClientManager
}

const defaults: ClientState = Object.freeze({
    baseUrl: null,
    headers: Object.freeze({}),
    timeout: Object.freeze({ milliseconds: 30_000, label: '30s' }),
    retry: null,
    throwOnFailure: false,
    maxResponseSize: null,
})

function timeoutOf(input: DurationInput, helper: string): { milliseconds: number; label: string } {
    const value = milliseconds(input)
    if (!(value > 0)) throw new MimarError('E_HTTP_CLIENT_TIMEOUT', `${helper} needs a duration longer than zero.`)
    return { milliseconds: value, label: typeof input === 'string' ? input : input.toString() }
}

function headerRecord(headers: Readonly<Record<string, string>>, helper: string): Record<string, string> {
    try {
        return Object.fromEntries(new Headers(headers))
    } catch (error) {
        throw new MimarError('E_HTTP_CLIENT_HEADER', `${helper} was given a header that cannot be sent: ${(error as Error).message}`)
    }
}

/** How long a 429 or 503 response asks to wait, from its Retry-After header, in milliseconds; null without one. */
function retryAfter(response: HttpResponse, now: Temporal.Instant): number | null {
    if (response.status !== 429 && response.status !== 503) return null
    const value = response.headers.get('retry-after')?.trim()
    if (value === undefined || value === '') return null
    if (/^\d+$/.test(value)) return Number(value) * 1000
    // An HTTP date: `Wed, 21 Oct 2015 07:28:00 GMT`.
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
    const date = /^[A-Z][a-z]{2}, (\d{2}) ([A-Z][a-z]{2}) (\d{4}) (\d{2}):(\d{2}):(\d{2}) GMT$/.exec(value)
    const month = date === null ? -1 : months.indexOf(date[2]!)
    if (date === null || month === -1) return null
    const at = Temporal.Instant.from(`${date[3]}-${String(month + 1).padStart(2, '0')}-${date[1]}T${date[4]}:${date[5]}:${date[6]}Z`)
    return Math.max(0, at.epochMilliseconds - now.epochMilliseconds)
}

/** The error a request ends with when its unit of work has ended: the visitor left, the job was stopped. */
function cancelled(method: string, url: URL, reason: unknown): ConnectionError {
    return new ConnectionError(`The ${method} request to ${displayUrl(url)} was cancelled: the unit of work it belongs to has ended.`, {
        code: 'E_HTTP_CLIENT_CANCELLED',
        cause: reason,
    })
}

/** The timers of one attempt: the total timeout, then, once the body streams, the longest wait for its next piece. */
class AttemptTimer implements BodyLifecycle {
    readonly controller = new AbortController()
    readonly signal: AbortSignal
    readonly #prepared: Prepared
    #timer: NodeJS.Timeout | null = null

    constructor(prepared: Prepared) {
        this.#prepared = prepared
        this.signal = AbortSignal.any([prepared.scope.signal, this.controller.signal])
        this.#arm(() => `The ${prepared.method} request to ${displayUrl(prepared.url)} did not finish within ${prepared.timeout.label}.`)
    }

    #arm(message: () => string): void {
        if (this.#timer !== null) clearTimeout(this.#timer)
        this.#timer = setTimeout(() => this.controller.abort(new TimeoutError(message())), this.#prepared.timeout.milliseconds)
        this.#timer.unref()
    }

    done(): void {
        if (this.#timer !== null) clearTimeout(this.#timer)
        this.#timer = null
    }

    streaming(): () => void {
        const { url, timeout } = this.#prepared
        const idle = () => `The response from ${displayUrl(url)} sent nothing for ${timeout.label}.`
        this.#arm(idle)
        return () => {
            if (!this.controller.signal.aborted) this.#arm(idle)
        }
    }

    failure(error: unknown): Error {
        const { method, url, scope } = this.#prepared
        if (this.controller.signal.aborted && this.controller.signal.reason instanceof TimeoutError) return this.controller.signal.reason
        if (scope.signal.aborted) return cancelled(method, url, scope.signal.reason)
        if (error instanceof MimarError) return error
        return new ConnectionError(`The ${method} request to ${displayUrl(url)} failed: ${failureReason(error)}.`, { cause: error })
    }
}

/** Sends requests: `http.get(url)`, or a configured client such as `http.baseUrl('https://api.github.com').withToken(token)`. */
export class HttpClient {
    #state: ClientState = defaults

    #with(changes: Partial<ClientState>): HttpClient {
        const next = new HttpClient()
        next.#state = Object.freeze({ ...this.#state, ...changes })
        return next
    }

    /** Resolves relative URLs against `url`: `http.baseUrl('https://api.github.com').get('/user/repos')`. */
    baseUrl(url: string): HttpClient {
        const parsed = URL.parse(url)
        if (parsed === null || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
            throw new MimarError('E_HTTP_CLIENT_INVALID_URL', `http.baseUrl() needs an absolute http or https URL, not "${url}".`)
        }
        return this.#with({ baseUrl: url })
    }

    /** Adds headers to every request; each replaces an earlier header of the same name. */
    withHeaders(headers: Readonly<Record<string, string>>): HttpClient {
        return this.#with({ headers: Object.freeze({ ...this.#state.headers, ...headerRecord(headers, 'withHeaders()') }) })
    }

    /** Sends `Authorization: Bearer <token>`, or another scheme given as `type`. */
    withToken(token: string, type = 'Bearer'): HttpClient {
        return this.#with({
            headers: Object.freeze({
                ...this.#state.headers,
                ...headerRecord({ authorization: `${type} ${token}`.trim() }, 'withToken()'),
            }),
        })
    }

    /** Sends HTTP basic authentication. */
    withBasicAuth(username: string, password: string): HttpClient {
        const credentials = Buffer.from(`${username}:${password}`, 'utf8').toString('base64')
        return this.#with({ headers: Object.freeze({ ...this.#state.headers, authorization: `Basic ${credentials}` }) })
    }

    /** Asks for JSON: `Accept: application/json`. */
    acceptJson(): HttpClient {
        return this.#with({ headers: Object.freeze({ ...this.#state.headers, accept: 'application/json' }) })
    }

    /** How long each attempt may take, response body included. Default 30 seconds. */
    timeout(duration: DurationInput): HttpClient {
        return this.#with({ timeout: timeoutOf(duration, 'timeout()') })
    }

    /**
     * Tries a failed request again, `times` attempts in all, waiting `backoff` between them (one duration, or one per
     * retry with the last repeating). A 429 or 503 response's Retry-After header lengthens the wait, or ends the retries
     * when it is longer than the timeout. Retry only requests that are safe to repeat.
     */
    retry(times: number, backoff: DurationInput | readonly DurationInput[] = [], options: HttpRetryOptions = {}): HttpClient {
        if (!Number.isInteger(times) || times < 1) {
            throw new MimarError('E_HTTP_CLIENT_RETRY', `retry() needs a number of attempts of at least 1, not ${times}.`)
        }
        const waits = (Array.isArray(backoff) ? backoff : [backoff]) as readonly DurationInput[]
        return this.#with({
            retry: Object.freeze({ times, backoff: Object.freeze(waits.map((wait) => milliseconds(wait))), when: options.when ?? null }),
        })
    }

    /** Makes a 4xx or 5xx response reject with `HttpClientError`, after any retries. */
    throw(): HttpClient {
        return this.#with({ throwOnFailure: true })
    }

    /**
     * A client for URLs that users supply (webhooks, link previews). It refuses hosts that are, or resolve to, private,
     * loopback, link-local or metadata addresses, connects only to the address it checked, checks every redirect the
     * same way, and stops reading a response larger than `maxResponseSize`.
     */
    safe(options: HttpSafeOptions = {}): HttpClient {
        const input = options.maxResponseSize ?? '10mb'
        const bytes = typeof input === 'number' ? input : parseSizeBytes(input)
        if (bytes === null || !Number.isInteger(bytes) || bytes < 0) {
            throw new MimarError('E_HTTP_CLIENT_SIZE', `safe() needs a size such as '10mb' or a number of bytes, not ${String(input)}.`)
        }
        return this.#with({ maxResponseSize: bytes })
    }

    /** Sends a GET request: `http.get(url, { query: { page: 2 } })`. */
    get(url: string, options: HttpQueryOptions = {}): Promise<HttpResponse> {
        return this.#send('GET', url, options)
    }

    /** Sends a HEAD request. */
    head(url: string, options: HttpQueryOptions = {}): Promise<HttpResponse> {
        return this.#send('HEAD', url, options)
    }

    /** Sends a POST request: `http.post(url, { json: { name: 'Ada' } })`. */
    post(url: string, options: HttpRequestOptions = {}): Promise<HttpResponse> {
        return this.#send('POST', url, options)
    }

    /** Sends a PUT request. */
    put(url: string, options: HttpRequestOptions = {}): Promise<HttpResponse> {
        return this.#send('PUT', url, options)
    }

    /** Sends a PATCH request. */
    patch(url: string, options: HttpRequestOptions = {}): Promise<HttpResponse> {
        return this.#send('PATCH', url, options)
    }

    /** Sends a DELETE request. */
    delete(url: string, options: HttpRequestOptions = {}): Promise<HttpResponse> {
        return this.#send('DELETE', url, options)
    }

    // Mistakes in the call (a bad URL, two bodies, no scope) are thrown here, at the call; failures of the request reject.
    #send(method: string, url: string, options: HttpRequestOptions): Promise<HttpResponse> {
        const current = scope(`http.${method.toLowerCase()}()`)
        refuseOutsideStep('sent an HTTP request')
        const manager = current.app.resolve(HttpClientManager)
        const target = this.#url(url)
        if (options.query !== undefined) appendParameters(target.searchParams, options.query)
        const body = encodeBody(method, options)
        const headers = new Headers(this.#state.headers)
        if (options.headers !== undefined)
            for (const [name, value] of Object.entries(headerRecord(options.headers, `http.${method.toLowerCase()}()`)))
                headers.set(name, value)
        if (body.contentType !== null && !headers.has('content-type')) headers.set('content-type', body.contentType)
        const retry = this.#state.retry
        if (body.value instanceof ReadableStream && retry !== null && retry.times > 1) {
            throw new MimarError(
                'E_HTTP_CLIENT_RETRY',
                `This ${method} request sends a stream, which can be read only once, so it cannot be retried. Send bytes or a Blob, or remove retry().`,
            )
        }
        const timeout = options.timeout === undefined ? this.#state.timeout : timeoutOf(options.timeout, 'The timeout option')
        return this.#run({ method, url: target, headers, body: body.value, timeout, scope: current, manager })
    }

    #url(url: string): URL {
        const absolute = URL.parse(url)
        if (absolute !== null) {
            if (absolute.protocol === 'http:' || absolute.protocol === 'https:') return absolute
            throw new MimarError('E_HTTP_CLIENT_INVALID_URL', `Only http and https URLs can be requested, not "${displayUrl(absolute)}".`)
        }
        const base = this.#state.baseUrl
        if (base === null) {
            throw new MimarError(
                'E_HTTP_CLIENT_INVALID_URL',
                `"${url}" is not an absolute http or https URL. Give a full URL, or start from http.baseUrl('https://…').`,
            )
        }
        const joined = URL.parse(`${base.replace(/\/+$/, '')}/${url.replace(/^\/+/, '')}`)
        if (joined === null)
            throw new MimarError('E_HTTP_CLIENT_INVALID_URL', `"${url}" cannot be joined to the base URL ${displayUrl(base)}.`)
        return joined
    }

    async #run(prepared: Prepared): Promise<HttpResponse> {
        const { method, url, scope: current, manager } = prepared
        const fake = manager.faked
        const transport = manager[transportFor](this.#state.maxResponseSize !== null)
        // Under the fake nothing is resolved, but an IP address or localhost a safe client would refuse is still refused.
        if (fake !== null && this.#state.maxResponseSize !== null) checkUrlWithoutResolving(url, manager[addressPolicy])
        const retry = this.#state.retry
        for (let attempt = 1; ; attempt++) {
            let response: HttpResponse | null = null
            let error: Error | null = null
            try {
                response = await this.#attempt(prepared, attempt, transport)
            } catch (failure) {
                error = failure instanceof Error ? failure : new Error(String(failure))
            }
            if (current.signal.aborted) {
                await response?.[discardBody]()
                throw error instanceof ConnectionError && error.code === 'E_HTTP_CLIENT_CANCELLED'
                    ? error
                    : cancelled(method, url, current.signal.reason)
            }
            const failed = error !== null || response!.status >= 400
            if (failed && retry !== null && attempt < retry.times) {
                const reason = error ?? new HttpClientError(response!, method)
                const again = retry.when !== null ? retry.when(reason, response) : error === null || error instanceof ConnectionError
                let wait = retry.backoff.length === 0 ? 0 : retry.backoff[Math.min(attempt - 1, retry.backoff.length - 1)]!
                const asked = response === null ? null : retryAfter(response, current.app.clock.now())
                const tooLong = asked !== null && asked > prepared.timeout.milliseconds
                if (again && !tooLong) {
                    if (asked !== null) wait = Math.max(wait, asked)
                    await response?.[discardBody]()
                    await this.#pause(wait, fake !== null, prepared)
                    continue
                }
            }
            if (error !== null) throw error
            if (this.#state.throwOnFailure && response!.status >= 400) {
                const text = await response!.text().catch(() => null)
                throw new HttpClientError(response!, method, text)
            }
            return response!
        }
    }

    // A faked request does not wait between retries, except that a frozen test clock moves by the wait.
    async #pause(wait: number, faked: boolean, prepared: Prepared): Promise<void> {
        if (wait <= 0 || (faked && !clockIsFrozen())) return
        try {
            await sleep(`${wait}ms`)
        } catch (reason) {
            throw cancelled(prepared.method, prepared.url, reason)
        }
    }

    async #attempt(prepared: Prepared, attempt: number, transport: Transport): Promise<HttpResponse> {
        const timer = new AttemptTimer(prepared)
        const event: HttpClientRequestEvent = {
            method: prepared.method,
            url: prepared.url.href,
            headers: new Headers(prepared.headers),
            attempt,
            status: null,
        }
        const limit = this.#state.maxResponseSize
        const work = async (): Promise<HttpResponse> => {
            let raw: Awaited<ReturnType<Transport>>
            try {
                raw = await transport({
                    method: prepared.method,
                    url: prepared.url,
                    headers: event.headers,
                    body: prepared.body,
                    signal: timer.signal,
                })
            } catch (error) {
                timer.done()
                throw timer.failure(error)
            }
            event.status = raw.status
            const length = Number(raw.headers.get('content-length') ?? Number.NaN)
            if (limit !== null && length > limit) {
                timer.done()
                await raw.body?.cancel().catch(() => {})
                throw new ResponseTooLargeError(raw.url, limit)
            }
            return new HttpResponse(raw, { method: prepared.method, lifecycle: timer, limit })
        }
        return httpClientRequestChannel.hasSubscribers ? httpClientRequestChannel.tracePromise(work, event) : work()
    }
}
