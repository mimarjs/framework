// The test harness: one application per test, requests through the kernel without a socket, a clock the test controls.
import { test as nodeTest } from 'node:test'
import type { CommandDefinition } from '../console/index.ts'
import { generateKey } from '../crypt/index.ts'
import type { EnvValues } from '../env/index.ts'
import { type Application, type AppOverrides, CommandResult, type Registrar } from '../foundation/index.ts'
import type { DurationInput, Frozen, Key } from '../support/index.ts'
import type { Config } from '../config/index.ts'
import { TestClock } from '../time/index.ts'
import { TestResponse } from './response.ts'

export interface RequestOptions {
    headers?: Readonly<Record<string, string>>
    query?: Readonly<Record<string, string | number | boolean>>
    /** A JSON body (sets Content-Type and Accept to JSON). */
    json?: unknown
    /** A browser-style form body (application/x-www-form-urlencoded). */
    form?: Readonly<Record<string, string | number | boolean | readonly (string | number)[]>>
    /** A raw body. */
    body?: string | Uint8Array
}

interface ClientState {
    readonly headers: Readonly<Record<string, string>>
    readonly followRedirects: boolean
    readonly ip: string
}

/** The application a test works with. Requests go through the whole kernel in-process. */
export class TestApplication {
    readonly app: Application
    readonly clock: TestClock
    readonly #state: ClientState

    constructor(app: Application, clock: TestClock, state: ClientState = { headers: {}, followRedirects: false, ip: '127.0.0.1' }) {
        this.app = app
        this.clock = clock
        this.#state = state
    }

    get config(): Frozen<Config> {
        return this.app.config
    }

    #with(state: Partial<ClientState>): TestApplication {
        return new TestApplication(this.app, this.clock, { ...this.#state, ...state })
    }

    /** A client that sends these headers with every request. */
    withHeaders(headers: Readonly<Record<string, string>>): TestApplication {
        return this.#with({ headers: { ...this.#state.headers, ...headers } })
    }

    withToken(token: string, type = 'Bearer'): TestApplication {
        return this.withHeaders({ authorization: `${type} ${token}` })
    }

    /** A client whose requests come from `url` (sets Referer). */
    from(url: string): TestApplication {
        return this.withHeaders({ referer: new URL(url, 'http://localhost').toString() })
    }

    followingRedirects(): TestApplication {
        return this.#with({ followRedirects: true })
    }

    get(path: string, options?: RequestOptions): Promise<TestResponse> {
        return this.request('GET', path, options)
    }
    post(path: string, options?: RequestOptions): Promise<TestResponse> {
        return this.request('POST', path, options)
    }
    put(path: string, options?: RequestOptions): Promise<TestResponse> {
        return this.request('PUT', path, options)
    }
    patch(path: string, options?: RequestOptions): Promise<TestResponse> {
        return this.request('PATCH', path, options)
    }
    delete(path: string, options?: RequestOptions): Promise<TestResponse> {
        return this.request('DELETE', path, options)
    }
    head(path: string, options?: RequestOptions): Promise<TestResponse> {
        return this.request('HEAD', path, options)
    }
    options(path: string, options?: RequestOptions): Promise<TestResponse> {
        return this.request('OPTIONS', path, options)
    }

    async request(method: string, path: string, options: RequestOptions = {}, redirects = 0): Promise<TestResponse> {
        const url = new URL(path, 'http://localhost')
        for (const [key, value] of Object.entries(options.query ?? {})) url.searchParams.set(key, String(value))
        const headers = new Headers({ ...this.#state.headers, ...options.headers })
        // Requests are same-origin, as a browser on the site would send them.
        if (!headers.has('sec-fetch-site')) headers.set('sec-fetch-site', 'same-origin')
        let body: string | Uint8Array | undefined = options.body
        if (options.json !== undefined) {
            body = JSON.stringify(options.json)
            if (!headers.has('content-type')) headers.set('content-type', 'application/json')
            if (!headers.has('accept')) headers.set('accept', 'application/json')
        } else if (options.form !== undefined) {
            const form = new URLSearchParams()
            for (const [key, value] of Object.entries(options.form)) {
                if (Array.isArray(value)) for (const item of value) form.append(`${key}[]`, String(item))
                else form.set(key, String(value))
            }
            body = form.toString()
            if (!headers.has('content-type')) headers.set('content-type', 'application/x-www-form-urlencoded')
        }
        const label = `${method} ${url.pathname}${url.search}`
        const response = await this.app.http.fetch(
            new Request(url, { method, headers, ...(body !== undefined ? { body } : {}) }),
            this.#state.ip,
        )
        const result = await TestResponse.from(label, response)
        const location = result.headers.get('location')
        if (this.#state.followRedirects && location && result.status >= 300 && result.status < 400 && redirects < 10) {
            const next = result.status === 307 || result.status === 308 ? method : 'GET'
            return this.request(next, location, next === method ? options : {}, redirects + 1)
        }
        return result
    }

    resolve<T>(key: Key<T>): T {
        return this.app.resolve(key)
    }

    /** Replaces a binding with a fake, for this test's application only. Returns the fake. */
    swap<T, F extends T>(key: Key<T>, fake: F): F {
        return this.app.swap(key, fake)
    }

    /** Runs a console command and captures its output. */
    command(
        command: string | CommandDefinition<any, any>,
        args: readonly string[] = [],
        options: { answers?: Readonly<Record<string, unknown>> } = {},
    ): Promise<CommandResult> {
        return this.app.command(command, args, options)
    }

    /** Moves the application's clock forward (or back). */
    travel(duration: DurationInput): void {
        this.clock.travel(duration)
    }

    travelTo(instant: Temporal.Instant): void {
        this.clock.travelTo(instant)
    }

    /** Stops the application's clock at the current instant (or at `instant`). */
    freezeTime(instant?: Temporal.Instant): Temporal.Instant {
        this.clock.freeze(instant)
        return this.clock.now()
    }

    travelBack(): void {
        this.clock.travelBack()
    }
}

export interface TestOverrides {
    /** Environment values for the test application. */
    env?: EnvValues
    /** Bindings and drivers replaced for every test, after every provider has registered. */
    register?(app: Registrar): void
}

/**
 * A fresh, booted copy of `app` for one test: its own container, configuration, routes and clock. APP_ENV is `testing`,
 * and APP_KEY is generated when neither the overrides nor .env set one.
 */
export async function createTestApp(app: Application, overrides: TestOverrides = {}): Promise<TestApplication> {
    const clock = new TestClock()
    const env: EnvValues = { APP_ENV: 'testing', ...overrides.env }
    const fresh = app.fresh({
        env: 'APP_KEY' in env ? env : { APP_KEY: generateKey(), ...env },
        host: { kind: 'test' },
        clock,
        ...(overrides.register ? { register: overrides.register } : {}),
    } satisfies AppOverrides)
    await fresh.boot()
    return new TestApplication(fresh, clock)
}

export interface TestSetup extends TestOverrides {
    /** Rebuilds the database for each test (with the database layer). */
    refreshDatabase?: boolean
    /** Another runner's `test` function (Vitest), instead of node:test. */
    runner?: (name: string, fn: () => Promise<void>) => unknown
}

type TestBody = (app: TestApplication) => void | Promise<void>

export interface TestFunction {
    (name: string, body: TestBody): void
    (name: string, overrides: TestOverrides, body: TestBody): void
    skip(name: string, body?: TestBody): void
    only(name: string, body: TestBody): void
    todo(name: string): void
    describe(name: string, body: () => void): void
}

/** The `test` function for an application's suite: each test gets its own booted application and runs inside its scope. */
export function defineTests(app: Application, setup: TestSetup = {}): TestFunction {
    const prepare = (overrides: TestOverrides = {}) =>
        createTestApp(app, {
            env: { ...setup.env, ...overrides.env },
            register: (registrar) => {
                setup.register?.(registrar)
                overrides.register?.(registrar)
            },
        })
    const run = (body: TestBody, overrides?: TestOverrides) => async () => {
        const instance = await prepare(overrides)
        try {
            await instance.app.scope(() => body(instance), 'test')
        } finally {
            await instance.app.close()
        }
    }
    const runner = setup.runner ?? ((name: string, fn: () => Promise<void>) => nodeTest(name, fn))
    const test = ((name: string, second: TestBody | TestOverrides, third?: TestBody) => {
        const body = (typeof second === 'function' ? second : third) as TestBody
        const overrides = typeof second === 'function' ? undefined : second
        runner(name, run(body, overrides))
    }) as TestFunction
    test.skip = (name: string) => void nodeTest.skip(name)
    test.only = (name: string, body: TestBody) => void nodeTest.only(name, run(body))
    test.todo = (name: string) => void nodeTest.todo(name)
    test.describe = (name: string, body: () => void) => void nodeTest.describe(name, body)
    return test
}

export { CommandResult }
