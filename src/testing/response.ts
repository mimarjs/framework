// The response a test request returns, with assertions whose failures show what came back.
import assert from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'
import type { InertiaPage } from '../inertia/index.ts'
import { AssertableInertia, pageOf } from './inertia.ts'

function at(value: unknown, path: string): unknown {
    return path
        .split('.')
        .reduce<unknown>(
            (current, key) => (current !== null && typeof current === 'object' ? (current as Record<string, unknown>)[key] : undefined),
            value,
        )
}

function contains(actual: unknown, expected: unknown): boolean {
    if (expected !== null && typeof expected === 'object' && !Array.isArray(expected)) {
        if (actual === null || typeof actual !== 'object') return false
        return Object.entries(expected).every(([key, value]) => contains((actual as Record<string, unknown>)[key], value))
    }
    if (Array.isArray(expected)) {
        return (
            Array.isArray(actual) && expected.length === actual.length && expected.every((value, index) => contains(actual[index], value))
        )
    }
    return isDeepStrictEqual(actual, expected)
}

/** A cookie the response set, as the browser receives it. */
export interface SetCookie {
    readonly name: string
    readonly value: string
    readonly expired: boolean
    readonly attributes: Readonly<Record<string, string | true>>
}

export function parseSetCookie(header: string): SetCookie {
    const [pair = '', ...parts] = header.split(';')
    const index = pair.indexOf('=')
    const name = pair.slice(0, index).trim()
    let value = pair.slice(index + 1).trim()
    try {
        value = decodeURIComponent(value)
    } catch {}
    const attributes: Record<string, string | true> = {}
    for (const part of parts) {
        const equals = part.indexOf('=')
        if (equals === -1) attributes[part.trim().toLowerCase()] = true
        else attributes[part.slice(0, equals).trim().toLowerCase()] = part.slice(equals + 1).trim()
    }
    const maxAge = attributes['max-age']
    return { name, value, expired: typeof maxAge === 'string' && Number(maxAge) <= 0, attributes }
}

/** What the test client knows besides the response itself: the session after the request, and how to read cookies. */
export interface ResponseContext {
    /** The session's values after the request, or null when there is none. */
    readonly session: Readonly<Record<string, unknown>> | null
    /** Decrypts a cookie set through encryptCookies(); null when the value is not encrypted. */
    readonly decryptCookie: (name: string, value: string) => string | null
    /** Makes a GET request with the same client: how an Inertia page reloads itself. */
    readonly visit?: (url: string, headers: Readonly<Record<string, string>>) => Promise<TestResponse>
}

/** What an Inertia partial reload asks for, as the client's `router.reload()` options. */
export interface InertiaReloadOptions {
    /** Only these props (and the shared ones that are always sent). */
    only?: readonly string[]
    /** Every prop but these. */
    except?: readonly string[]
    /** Props to send whole, replacing what the client has instead of merging into it. */
    reset?: readonly string[]
    /** More headers: `X-Inertia-Except-Once-Props`, or the merge intent of an infinite scroll. */
    headers?: Readonly<Record<string, string>>
}

export class TestResponse {
    readonly status: number
    readonly headers: Headers
    readonly text: string
    readonly #request: string
    readonly #context: ResponseContext

    constructor(
        request: string,
        status: number,
        headers: Headers,
        text: string,
        context: ResponseContext = { session: null, decryptCookie: () => null },
    ) {
        this.#request = request
        this.status = status
        this.headers = headers
        this.text = text
        this.#context = context
    }

    static async from(request: string, response: Response, context?: ResponseContext): Promise<TestResponse> {
        return new TestResponse(request, response.status, response.headers, await response.text(), context)
    }

    /** The cookies the response set. */
    cookies(): SetCookie[] {
        return this.headers.getSetCookie().map(parseSetCookie)
    }

    /** A cookie's value as the application set it (decrypted), or null when the response did not set it. */
    cookie(name: string): string | null {
        const cookie = this.cookies().find((item) => item.name === name)
        if (cookie === undefined) return null
        return this.#context.decryptCookie(name, cookie.value) ?? cookie.value
    }

    /** The session's values after the request. */
    session(): Readonly<Record<string, unknown>> {
        return this.#context.session ?? {}
    }

    /** The body parsed as JSON. */
    json<T = unknown>(): T {
        try {
            return JSON.parse(this.text) as T
        } catch {
            return assert.fail(`${this.#request} did not answer JSON.${this.#body()}`)
        }
    }

    header(name: string): string | null {
        return this.headers.get(name)
    }

    /** The Inertia page in the response: the JSON of an Inertia visit, or the page a first visit embeds in its HTML. */
    inertiaPage(): InertiaPage {
        return pageOf(this.text, this.headers.get('x-inertia') === 'true', this.#request)
    }

    /**
     * The response is an Inertia page, of `component` when given; `check` asserts on its props:
     * `response.assertInertia('Posts/Show', (page) => page.where('post.title', 'Hello').missing('comments'))`.
     */
    assertInertia(component?: string, check?: (page: AssertableInertia) => unknown): this {
        const page = new AssertableInertia(this.inertiaPage(), this.#request)
        if (component !== undefined) page.component(component)
        check?.(page)
        return this
    }

    /** Requests the page again, as the client's partial reload does: `await response.inertiaReload({ only: ['users'] })`. */
    async inertiaReload(options: InertiaReloadOptions = {}): Promise<TestResponse> {
        const visit = this.#context.visit
        if (visit === undefined) return assert.fail(`${this.#request} was not made by a test application, so its page cannot reload.`)
        const page = this.inertiaPage()
        const headers: Record<string, string> = {
            'x-inertia': 'true',
            'x-requested-with': 'XMLHttpRequest',
            accept: 'text/html, application/xhtml+xml',
        }
        if (page.version) headers['x-inertia-version'] = page.version
        const only = [...(options.only ?? []), ...(options.reset ?? [])]
        const except = options.except ?? []
        if (only.length > 0 || except.length > 0) headers['x-inertia-partial-component'] = page.component
        if (only.length > 0) headers['x-inertia-partial-data'] = only.join(',')
        if (except.length > 0) headers['x-inertia-partial-except'] = except.join(',')
        if (options.reset !== undefined && options.reset.length > 0) headers['x-inertia-reset'] = options.reset.join(',')
        return visit(page.url, { ...headers, ...options.headers })
    }

    /** Loads the page's deferred props, as the client does once the page shows: those of every group, or of these. */
    async loadDeferredProps(...groups: string[]): Promise<TestResponse> {
        const deferred = this.inertiaPage().deferredProps ?? {}
        for (const group of groups) {
            if (deferred[group] === undefined)
                assert.fail(`The page of ${this.#request} defers no props in the group "${group}". It defers: ${JSON.stringify(deferred)}`)
        }
        const only = (groups.length > 0 ? groups : Object.keys(deferred)).flatMap((group) => deferred[group] ?? [])
        if (only.length === 0) assert.fail(`The page of ${this.#request} defers no props.`)
        return this.inertiaReload({ only })
    }

    #body(): string {
        const type = this.headers.get('content-type') ?? ''
        const shown = this.text.length > 2000 ? `${this.text.slice(0, 2000)}…` : this.text
        return `\n\nResponse ${this.status}${type ? ` (${type})` : ''}:\n${shown || '(empty body)'}`
    }

    assertStatus(status: number): this {
        if (this.status !== status) assert.fail(`${this.#request} answered ${this.status}, not ${status}.${this.#body()}`)
        return this
    }

    assertOk(): this {
        return this.assertStatus(200)
    }

    assertSuccessful(): this {
        if (this.status < 200 || this.status > 299)
            assert.fail(`${this.#request} answered ${this.status}, not a 2xx status.${this.#body()}`)
        return this
    }

    assertCreated(): this {
        return this.assertStatus(201)
    }

    assertNoContent(): this {
        return this.assertStatus(204)
    }

    assertNotFound(): this {
        return this.assertStatus(404)
    }

    assertForbidden(): this {
        return this.assertStatus(403)
    }

    assertUnauthorized(): this {
        return this.assertStatus(401)
    }

    assertUnprocessable(): this {
        return this.assertStatus(422)
    }

    assertTooManyRequests(): this {
        return this.assertStatus(429)
    }

    assertServerError(): this {
        if (this.status < 500) assert.fail(`${this.#request} answered ${this.status}, not a 5xx status.${this.#body()}`)
        return this
    }

    /** A redirect, optionally to `to` (a path or URL). */
    assertRedirect(to?: string): this {
        if (this.status < 300 || this.status > 399) assert.fail(`${this.#request} answered ${this.status}, not a redirect.${this.#body()}`)
        if (to !== undefined) {
            const location = this.headers.get('location') ?? ''
            const normalized = (value: string) => {
                const url = new URL(value, 'http://localhost')
                return `${url.pathname}${url.search}${url.hash}`
            }
            if (normalized(location) !== normalized(to))
                assert.fail(`${this.#request} redirected to ${location || '(no Location header)'}, not ${to}.`)
        }
        return this
    }

    assertHeader(name: string, value?: string): this {
        const actual = this.headers.get(name)
        if (actual === null) assert.fail(`${this.#request} answered without the header ${name}.${this.#body()}`)
        if (value !== undefined && actual !== value) assert.fail(`The header ${name} is "${actual}", not "${value}".`)
        return this
    }

    assertHeaderMissing(name: string): this {
        if (this.headers.has(name)) assert.fail(`${this.#request} answered with the header ${name}: ${this.headers.get(name)}.`)
        return this
    }

    /** The response set the cookie (to `value`, compared after decryption). */
    assertCookie(name: string, value?: string): this {
        const cookie = this.cookies().find((item) => item.name === name)
        if (cookie === undefined || cookie.expired) {
            const names = this.cookies().map((item) => item.name)
            assert.fail(`${this.#request} did not set the cookie ${name}.${names.length > 0 ? ` It set: ${names.join(', ')}.` : ''}`)
        }
        const actual = this.cookie(name)
        if (value !== undefined && actual !== value) assert.fail(`The cookie ${name} is "${actual}", not "${value}".`)
        return this
    }

    assertCookieMissing(name: string): this {
        const cookie = this.cookies().find((item) => item.name === name)
        if (cookie !== undefined && !cookie.expired) assert.fail(`${this.#request} set the cookie ${name}.`)
        return this
    }

    /** The response cleared the cookie. */
    assertCookieExpired(name: string): this {
        const cookie = this.cookies().find((item) => item.name === name)
        if (cookie === undefined || !cookie.expired) assert.fail(`${this.#request} did not clear the cookie ${name}.`)
        return this
    }

    /** The session holds `key` (equal to `value`) after the request. */
    assertSessionHas(key: string, value?: unknown): this {
        const session = this.session()
        if (session[key] === undefined || session[key] === null) {
            const keys = Object.keys(session).filter((item) => !item.startsWith('_'))
            assert.fail(`The session has no "${key}" after ${this.#request}.${keys.length > 0 ? ` It has: ${keys.join(', ')}.` : ''}`)
        }
        if (value !== undefined && !isDeepStrictEqual(session[key], value))
            assert.fail(`The session's "${key}" is ${JSON.stringify(session[key])}, not ${JSON.stringify(value)}.`)
        return this
    }

    assertSessionMissing(key: string): this {
        const value = this.session()[key]
        if (value !== undefined && value !== null)
            assert.fail(`The session has "${key}" (${JSON.stringify(value)}) after ${this.#request}.`)
        return this
    }

    /** The request flashed `key` (equal to `value`) for the next request. */
    assertFlash(key: string, value?: unknown): this {
        const flashed = (this.session()._flash as { old?: string[] } | undefined)?.old ?? []
        if (!flashed.includes(key))
            assert.fail(`${this.#request} did not flash "${key}".${flashed.length > 0 ? ` It flashed: ${flashed.join(', ')}.` : ''}`)
        return this.assertSessionHas(key, value)
    }

    #validationErrors(bag: string): Record<string, readonly string[]> | null {
        if (this.status === 422 && (this.headers.get('content-type') ?? '').includes('json')) {
            return (this.json<{ errors?: Record<string, string[]> }>().errors ?? {}) as Record<string, readonly string[]>
        }
        const bags = this.session()._errors as Record<string, Record<string, string[]>> | undefined
        if (this.status >= 300 && this.status < 400) return bags?.[bag] ?? {}
        return null
    }

    /**
     * The request failed validation on these fields: a list of fields, or fields with (part of) their message. Works for
     * JSON 422 answers and for redirects back to a form alike.
     */
    assertInvalid(fields: string | readonly string[] | Readonly<Record<string, string>>, bag = 'default'): this {
        const errors = this.#validationErrors(bag)
        if (errors === null) assert.fail(`${this.#request} did not fail validation: it answered ${this.status}.${this.#body()}`)
        const expected: [string, string | null][] =
            typeof fields === 'string'
                ? [[fields, null]]
                : Array.isArray(fields)
                  ? (fields as readonly string[]).map((field) => [field, null])
                  : Object.entries(fields)
        for (const [field, message] of expected) {
            const messages = errors[field]
            if (messages === undefined || messages.length === 0) {
                const failed = Object.keys(errors)
                assert.fail(
                    `${this.#request} has no validation error for "${field}".${failed.length > 0 ? ` The failing fields are: ${failed.join(', ')}.` : ''}`,
                )
            }
            if (message !== null && !messages.some((item) => item.includes(message)))
                assert.fail(`The validation errors for "${field}" are ${JSON.stringify(messages)}, and none contains "${message}".`)
        }
        return this
    }

    /** The request passed validation (on `fields`, or on every field). */
    assertValid(fields?: readonly string[], bag = 'default'): this {
        const errors = this.#validationErrors(bag) ?? {}
        const failing = Object.keys(errors).filter((field) => fields === undefined || fields.includes(field))
        if (failing.length > 0) assert.fail(`${this.#request} failed validation on ${failing.join(', ')}: ${JSON.stringify(errors)}`)
        return this
    }

    /** The JSON body contains `expected` (objects may have more keys; arrays must match in length and order). */
    assertJson(expected: unknown): this {
        const actual = this.json()
        if (!contains(actual, expected))
            assert.fail(`The JSON of ${this.#request} does not contain ${JSON.stringify(expected)}.${this.#body()}`)
        return this
    }

    /** The JSON body is exactly `expected`. */
    assertExactJson(expected: unknown): this {
        assert.deepStrictEqual(this.json(), expected, `The JSON of ${this.#request} is not the expected value.${this.#body()}`)
        return this
    }

    /** The value at a dotted path (`data.0.title`) equals `expected`. */
    assertJsonPath(path: string, expected: unknown): this {
        const actual = at(this.json(), path)
        if (!isDeepStrictEqual(actual, expected))
            assert.fail(
                `At ${path} the JSON of ${this.#request} has ${JSON.stringify(actual)}, not ${JSON.stringify(expected)}.${this.#body()}`,
            )
        return this
    }

    /** The body contains `text`. */
    assertSee(text: string): this {
        if (!this.text.includes(text)) assert.fail(`The response to ${this.#request} does not contain "${text}".${this.#body()}`)
        return this
    }

    assertDontSee(text: string): this {
        if (this.text.includes(text)) assert.fail(`The response to ${this.#request} contains "${text}".${this.#body()}`)
        return this
    }
}
