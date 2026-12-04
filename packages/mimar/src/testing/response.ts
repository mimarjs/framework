// The response a test request returns, with assertions whose failures show what came back.
import assert from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'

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

export class TestResponse {
    readonly status: number
    readonly headers: Headers
    readonly text: string
    readonly #request: string

    constructor(request: string, status: number, headers: Headers, text: string) {
        this.#request = request
        this.status = status
        this.headers = headers
        this.text = text
    }

    static async from(request: string, response: Response): Promise<TestResponse> {
        return new TestResponse(request, response.status, response.headers, await response.text())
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
