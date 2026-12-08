// The test harness: one application per test, requests through the kernel without a socket, a clock the test controls,
// and with `refreshDatabase` a database whose changes each test rolls back.
import assert from 'node:assert/strict'
import { after as nodeAfter, test as nodeTest } from 'node:test'
import { AuthManager, type AuthUser, auth } from '../auth/index.ts'
import type { Config } from '../config/index.ts'
import type { CommandDefinition } from '../console/index.ts'
import { Encrypter, generateKey } from '../crypt/index.ts'
import type { QueryEvent } from '../db/index.ts'
import type { EnvValues } from '../env/index.ts'
import { type Factory, type FactoryOverrides, runSeeder, type Seeder } from '../factory/index.ts'
import { type Application, type AppOverrides, CommandResult, type Registrar } from '../foundation/index.ts'
import { decryptCookie, encryptCookie } from '../http/index.ts'
import { HttpClientManager } from '../http-client/index.ts'
import type { AnyModel, UpdateValues } from '../model/index.ts'
import type { WorkerOptions, WorkerResult } from '../queue/index.ts'
import { currentScope, userSlot } from '../scope/index.ts'
import { type SessionData, SessionManager } from '../session/index.ts'
import type { DurationInput, Frozen, Key } from '../support/index.ts'
import { TestClock } from '../time/index.ts'
import { type Html, html } from '../view/index.ts'
import { Vite } from '../vite/index.ts'
import type { AnyWorkflow, WorkflowInput, WorkflowOutput } from '../workflow/index.ts'
import {
    assertDatabaseCount,
    assertDatabaseEmpty,
    assertDatabaseHas,
    assertDatabaseMissing,
    assertModelExists,
    assertModelMissing,
    describeQuery,
} from './assert-database.ts'
import { type TestDatabaseLease, TestDatabases } from './database.ts'
import { QueryLog } from './query-log.ts'
import { parseSetCookie, TestResponse } from './response.ts'
import { type RunWorkflowArgs, startTestRun, type TestRun } from './workflow.ts'

export interface RequestOptions {
    headers?: Readonly<Record<string, string>>
    query?: Readonly<Record<string, string | number | boolean>>
    /** A JSON body (sets Content-Type and Accept to JSON). */
    json?: unknown
    /** A browser-style form body (application/x-www-form-urlencoded). */
    form?: Readonly<Record<string, string | number | boolean | readonly (string | number)[]>>
    /** A multipart body, for uploads: strings and files (see `fakeFile`). */
    multipart?: Readonly<Record<string, string | number | boolean | Blob | readonly (string | Blob)[]>>
    /** A raw body. */
    body?: string | Uint8Array
}

interface ClientState {
    readonly headers: Readonly<Record<string, string>>
    readonly followRedirects: boolean
    readonly ip: string
    /** The cookies the browser holds, as sent on the wire. Shared by every client derived from one test application. */
    readonly jar: Map<string, string>
    /** Cookies this client adds to every request: [name, value, encrypted]. */
    readonly cookies: readonly (readonly [string, string, boolean])[]
    /** Values to put in the session before the next request (once). */
    readonly seed: { readonly data: SessionData; done: boolean } | null
    /** Whether requests leave out the same-origin marker, so CSRF protection applies. */
    readonly csrf: boolean
    /** The user every request is signed in as (`actingAs`), without the session. */
    readonly user: object | null
}

/** The application a test works with. Requests go through the whole kernel in-process. */
export class TestApplication {
    readonly app: Application
    readonly clock: TestClock
    readonly #state: ClientState

    constructor(
        app: Application,
        clock: TestClock,
        state: ClientState = {
            headers: {},
            followRedirects: false,
            ip: '127.0.0.1',
            jar: new Map(),
            cookies: [],
            seed: null,
            csrf: false,
            user: null,
        },
    ) {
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

    /** A client whose requests come from this IP address. */
    withIp(ip: string): TestApplication {
        return this.#with({ ip })
    }

    /** A client that sends this cookie, encrypted as encryptCookies() expects. */
    withCookie(name: string, value: string): TestApplication {
        return this.#with({ cookies: [...this.#state.cookies, [name, value, true]] })
    }

    /** A client that sends this cookie as it is. */
    withUnencryptedCookie(name: string, value: string): TestApplication {
        return this.#with({ cookies: [...this.#state.cookies, [name, value, false]] })
    }

    /** Puts these values in the session before the next request. */
    withSession(data: SessionData): TestApplication {
        return this.#with({ seed: { data, done: false } })
    }

    /**
     * A client whose requests are not marked same-origin, so CSRF protection applies: send `_token` or the X-CSRF-TOKEN
     * header with `await app.csrfToken()`.
     */
    withCsrf(): TestApplication {
        return this.#with({ csrf: true })
    }

    /**
     * A client whose requests are signed in as `user`, whatever the session holds: `await app.actingAs(user).get('/home')`.
     * The session is left alone, so `auth.logout()` in a request signs out that request only.
     */
    actingAs(user: AuthUser): TestApplication {
        return this.#with({ user: user as object })
    }

    /** Runs `work` signed in as `user`, outside a request: for code that calls `auth.user()` (an action, a policy). */
    asUser<T>(user: AuthUser, work: () => T | Promise<T>): Promise<T> {
        return this.#scoped(async () => auth.actingAs(user as object, work))
    }

    /** The key of the user the next request is signed in as: the `actingAs` user, else the session's sign-in. */
    async #signedIn(): Promise<{ key: string; id: unknown } | null> {
        const key = this.app.resolve(AuthManager).guard?.key ?? 'id'
        if (this.#state.user !== null) return { key, id: (this.#state.user as Record<string, unknown>)[key] }
        // What auth.login() keeps in the session.
        const record = (await this.session())._auth as { id?: unknown } | undefined
        return record?.id === undefined ? null : { key, id: record.id }
    }

    /** Fails unless the client is signed in (as `user`, when given): by `actingAs`, or by a sign-in in its session. */
    async assertAuthenticated(user?: AuthUser): Promise<void> {
        const signedIn = await this.#signedIn()
        if (signedIn === null) assert.fail('Expected a signed-in user, but the client is a guest.')
        if (user === undefined) return
        const expected = (user as unknown as Record<string, unknown>)[signedIn.key]
        if (expected !== signedIn.id) {
            assert.fail(
                `Expected to be signed in as the user with ${signedIn.key} ${String(expected)}, but the ${signedIn.key} is ${String(signedIn.id)}.`,
            )
        }
    }

    /** Fails when the client is signed in. */
    async assertGuest(): Promise<void> {
        const signedIn = await this.#signedIn()
        if (signedIn !== null)
            assert.fail(`Expected a guest, but the client is signed in as the user with ${signedIn.key} ${String(signedIn.id)}.`)
    }

    /** The session's CSRF token (a session is started when there is none yet). */
    async csrfToken(): Promise<string> {
        const manager = this.app.resolve(SessionManager)
        let session = await manager.open(this.#state.jar.get(manager.config.cookie) ?? null)
        if (!session.has('_token')) {
            const cookie = await manager.seed({}, this.#state.jar.get(manager.config.cookie) ?? null)
            this.#state.jar.set(cookie.name, cookie.value)
            session = await manager.open(cookie.value)
        }
        return session.token()
    }

    /** The session's values as the browser's cookie stands now. */
    async session(): Promise<SessionData> {
        const manager = this.app.resolve(SessionManager)
        return (await manager.open(this.#state.jar.get(manager.config.cookie) ?? null)).all()
    }

    #cookieEncrypter(): Encrypter {
        return this.app.resolve(Encrypter).forPurpose('cookies')
    }

    async #cookieHeader(given: string | null): Promise<string | null> {
        const state = this.#state
        if (state.seed !== null && !state.seed.done) {
            const manager = this.app.resolve(SessionManager)
            const cookie = await manager.seed(state.seed.data, state.jar.get(manager.config.cookie) ?? null)
            state.jar.set(cookie.name, cookie.value)
            state.seed.done = true
        }
        const cookies = new Map(state.jar)
        if (state.cookies.length > 0) {
            const encrypter = this.#cookieEncrypter()
            for (const [name, value, encrypted] of state.cookies)
                cookies.set(name, encrypted ? encryptCookie(encrypter, name, value) : value)
        }
        const parts = [...cookies].map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
        if (given) parts.push(given)
        return parts.length > 0 ? parts.join('; ') : null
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
        // Requests are same-origin, as a browser on the site would send them, unless the test checks CSRF.
        if (!headers.has('sec-fetch-site') && !this.#state.csrf) headers.set('sec-fetch-site', 'same-origin')
        const cookie = await this.#cookieHeader(headers.get('cookie'))
        if (cookie !== null) headers.set('cookie', cookie)
        let body: string | Uint8Array | FormData | undefined = options.body
        if (options.json !== undefined) {
            body = JSON.stringify(options.json)
            if (!headers.has('content-type')) headers.set('content-type', 'application/json')
            if (!headers.has('accept')) headers.set('accept', 'application/json')
        } else if (options.multipart !== undefined) {
            const form = new FormData()
            for (const [key, value] of Object.entries(options.multipart)) {
                const values = Array.isArray(value) ? value : [value]
                for (const item of values) {
                    if (item instanceof Blob)
                        form.append(Array.isArray(value) ? `${key}[]` : key, item, item instanceof File ? item.name : 'blob')
                    else form.append(Array.isArray(value) ? `${key}[]` : key, String(item))
                }
            }
            body = form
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
        const user = this.#state.user
        const response = await this.app.http.fetch(
            new Request(url, { method, headers, ...(body !== undefined ? { body } : {}) }),
            this.#state.ip,
            user === null ? {} : { slots: [userSlot.entry({ current: user })] },
        )
        for (const header of response.headers.getSetCookie()) {
            const set = parseSetCookie(header)
            if (set.expired) this.#state.jar.delete(set.name)
            else this.#state.jar.set(set.name, set.value)
        }
        const result = await TestResponse.from(label, response, {
            session: await this.#sessionAfter(),
            decryptCookie: (name, value) => decryptCookie(this.#cookieEncrypter(), name, value),
            visit: (target, extra) => this.request('GET', target, { headers: extra }),
        })
        const location = result.headers.get('location')
        if (this.#state.followRedirects && location && result.status >= 300 && result.status < 400 && redirects < 10) {
            const next = result.status === 307 || result.status === 308 ? method : 'GET'
            return this.request(next, location, next === method ? options : {}, redirects + 1)
        }
        return result
    }

    async #sessionAfter(): Promise<SessionData | null> {
        const manager = this.app.resolve(SessionManager)
        const cookie = this.#state.jar.get(manager.config.cookie)
        if (cookie === undefined) return null
        return (await manager.open(cookie)).all()
    }

    resolve<T>(key: Key<T>): T {
        return this.app.resolve(key)
    }

    /** Replaces a binding with a fake, for this test's application only. Returns the fake. */
    swap<T, F extends T>(key: Key<T>, fake: F): F {
        return this.app.swap(key, fake)
    }

    /**
     * Makes `vite()` render no tags and `vite.asset()` return an empty string, so a page that loads assets renders with
     * neither a build nor the development server. For this test's application only.
     */
    withoutVite(): TestApplication {
        this.app.swap(Vite, new WithoutVite())
        return this
    }

    /** Runs a console command and captures its output. */
    command(
        command: string | CommandDefinition<any, any>,
        args: readonly string[] = [],
        options: { answers?: Readonly<Record<string, unknown>> } = {},
    ): Promise<CommandResult> {
        return this.app.command(command, args, options)
    }

    /**
     * Runs the scheduled tasks due at `at` (default the clock's now) and gives the names of those that ran:
     * `await app.runSchedule('2026-12-25T08:00:00+01:00')`.
     */
    runSchedule(at?: string | Temporal.Instant | Temporal.ZonedDateTime): Promise<string[]> {
        return this.app.runSchedule(at)
    }

    /**
     * Runs a queue worker in this application, as `queue:work` does: `await app.work({ stopWhenEmpty: true })` runs the
     * jobs waiting, for a test that sets QUEUE_CONNECTION to a real connection. No watchdog thread is started unless
     * `watchdog: true` asks for one.
     */
    work(options: WorkerOptions = {}): Promise<WorkerResult> {
        return this.app.work({ watchdog: false, ...options })
    }

    /**
     * Starts a run of `workflow` in this application's workflow store and advances it in this process, without a queue or
     * a worker, until it ends or waits: `const run = await app.runWorkflow(OnboardUser, { userId: user.id })`. The run
     * advances again when the test calls `run.advance()` (after `app.travel()`, for a sleep) or `run.resume()`.
     */
    runWorkflow<W extends AnyWorkflow>(
        workflow: W,
        ...args: RunWorkflowArgs<WorkflowInput<W>>
    ): Promise<TestRun<Awaited<WorkflowOutput<W>>>> {
        const harness = { scoped: <T>(work: () => Promise<T>) => this.#scoped(work), now: () => this.clock.now() }
        return startTestRun(this.app, harness, workflow, args[0], args[1] ?? {}) as Promise<TestRun<Awaited<WorkflowOutput<W>>>>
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

    // ── database ─────────────────────────────────────────────────────────────────────────────────────────────────────

    /** Runs `work` in a unit of work of this application: the test's own, or a new one outside a test. */
    #scoped<T>(work: () => Promise<T>): Promise<T> {
        return currentScope()?.app === this.app ? work() : this.app.scope(work, 'test')
    }

    /** Inserts a factory's row (or rows, after `count()`): `await app.create(users)`. */
    create<M extends AnyModel, Many extends boolean>(
        factory: Factory<M, Many>,
        overrides?: FactoryOverrides<M>,
    ): Promise<Many extends true ? InstanceType<M>[] : InstanceType<M>> {
        return this.#scoped(() => factory.create(overrides))
    }

    /** Inserts `count` rows of a factory: `await app.createMany(posts, 3, { userId: user.id })`. */
    createMany<M extends AnyModel>(
        factory: Factory<M, boolean>,
        count: number,
        overrides?: FactoryOverrides<M>,
    ): Promise<InstanceType<M>[]> {
        return this.#scoped(() => factory.count(count).create(overrides))
    }

    /** Runs a seeder as `db:seed` does. Returns the names of the seeders that ran. */
    seed(seeder: Seeder): Promise<readonly string[]> {
        return this.#scoped(() => runSeeder(seeder))
    }

    /** Fails unless a row matches the values: `assertDatabaseHas(Post, { title: 'Hello', userId: user.id })`. */
    assertDatabaseHas<M extends AnyModel>(model: M, values: UpdateValues<M['columns']>): Promise<void>
    /** Fails unless a row of the table matches the values, by its column names: `assertDatabaseHas('post_tag', { … })`. */
    assertDatabaseHas(table: string, values: Readonly<Record<string, unknown>>): Promise<void>
    assertDatabaseHas(target: AnyModel | string, values: object): Promise<void> {
        return this.#scoped(() => assertDatabaseHas(target, values))
    }

    /** Fails when a row matches the values. */
    assertDatabaseMissing<M extends AnyModel>(model: M, values: UpdateValues<M['columns']>): Promise<void>
    assertDatabaseMissing(table: string, values: Readonly<Record<string, unknown>>): Promise<void>
    assertDatabaseMissing(target: AnyModel | string, values: object): Promise<void> {
        return this.#scoped(() => assertDatabaseMissing(target, values))
    }

    /** Fails unless the model's table (or the table) has exactly `count` rows. */
    assertDatabaseCount(target: AnyModel | string, count: number): Promise<void> {
        return this.#scoped(() => assertDatabaseCount(target, count))
    }

    /** Fails unless the model's table (or the table) has no rows. */
    assertDatabaseEmpty(target: AnyModel | string): Promise<void> {
        return this.#scoped(() => assertDatabaseEmpty(target))
    }

    /** Fails unless the row is still in its table, by its key. */
    assertModelExists(row: object): Promise<void> {
        return this.#scoped(() => assertModelExists(row))
    }

    /** Fails unless the row is gone from its table, by its key. */
    assertModelMissing(row: object): Promise<void> {
        return this.#scoped(() => assertModelMissing(row))
    }

    /** Every statement this test's application ran, in order. Transaction control (begin, savepoints) is left out. */
    queryLog(): readonly QueryEvent[] {
        return [...this.app.resolve(QueryLog).entries]
    }

    /**
     * Runs `work` and fails unless it ran exactly `expected` statements, transaction control aside: a guard against
     * N+1 queries, `await app.expectQueryCount(2, () => app.get('/posts'))`. Returns what `work` returned.
     */
    async expectQueryCount<T>(expected: number, work: () => T | Promise<T>): Promise<Awaited<T>> {
        const log = this.app.resolve(QueryLog)
        const before = log.entries.length
        const result = await work()
        const ran = log.entries.slice(before)
        if (ran.length !== expected) {
            const list = ran.map((event, index) => `\n  ${index + 1}. ${describeQuery(event)}`).join('')
            const counted = (count: number) => (count === 1 ? '1 query' : `${count} queries`)
            assert.fail(`Expected ${counted(expected)}, but ${ran.length === 0 ? 'none ran' : `${counted(ran.length)} ran:${list}`}`)
        }
        return result
    }
}

/** What `withoutVite()` puts in place of the application's Vite: no tags, empty asset URLs, no manifest to read. */
class WithoutVite extends Vite {
    constructor() {
        super({ publicPath: '', hotFile: '', buildDirectory: '', assetUrl: null, watch: false })
    }

    override hotUrl(): string | null {
        return null
    }

    override tags(): Html {
        return html``
    }

    override asset(): string {
        return ''
    }

    override reactRefresh(): Html {
        return html``
    }

    override manifestHash(): string | null {
        return null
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
 * and APP_KEY is generated when neither the overrides nor .env set one. Sessions are kept in the test application's
 * memory, as Laravel's phpunit.xml sets SESSION_DRIVER=array, unless the overrides name a driver (undefined for the
 * application's own).
 */
export async function createTestApp(app: Application, overrides: TestOverrides = {}): Promise<TestApplication> {
    const clock = new TestClock()
    const env: EnvValues = { APP_ENV: 'testing', SESSION_DRIVER: 'memory', ...overrides.env }
    const fresh = app.fresh({
        env: 'APP_KEY' in env ? env : { APP_KEY: generateKey(), ...env },
        host: { kind: 'test' },
        clock,
        ...(overrides.register ? { register: overrides.register } : {}),
    } satisfies AppOverrides)
    await fresh.boot()
    fresh.container.instance(QueryLog, new QueryLog(fresh))
    return new TestApplication(fresh, clock)
}

export interface TestSetup extends TestOverrides {
    /**
     * Runs each test in a transaction on a test database, rolled back when the test ends. The database is prepared once
     * per process: on SQLite one in memory, on PostgreSQL and MySQL a numbered copy of the configured database
     * (`mimar_test_1`, …) that no other running test process holds, migrated when the migrations changed.
     */
    refreshDatabase?: boolean
    /**
     * Makes `vite()` render no tags in every test, as `app.withoutVite()` does in one, so pages render with neither a
     * build nor the development server.
     */
    withoutVite?: boolean
    /**
     * Makes every test's outgoing request fail unless an `http.fake()` route answers it, so no test reaches the network
     * by accident.
     */
    preventStrayRequests?: boolean
    /** Another runner's `test` function (Vitest), instead of node:test. */
    runner?: (name: string, fn: () => Promise<void>) => unknown
    /** With `runner`: its hook that runs once after the tests (Vitest's `afterAll`), which closes the test database. */
    afterAll?: (fn: () => Promise<void>) => unknown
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
    const databases = setup.refreshDatabase === true ? new TestDatabases() : undefined
    if (databases !== undefined) {
        const afterAll = setup.afterAll ?? (setup.runner === undefined ? nodeAfter : undefined)
        afterAll?.(() => databases.close())
    }
    const run = (body: TestBody, overrides?: TestOverrides) => async (context?: unknown) => {
        const instance = await prepare(overrides)
        if (setup.withoutVite === true) instance.withoutVite()
        if (setup.preventStrayRequests === true) instance.app.resolve(HttpClientManager).fake().preventStrayRequests()
        let lease: TestDatabaseLease | undefined
        try {
            if (databases !== undefined) {
                const diagnostic = (context as { diagnostic?: unknown } | undefined)?.diagnostic
                lease = await databases.hold(
                    instance.app,
                    typeof diagnostic === 'function' ? (message) => diagnostic.call(context, message) : undefined,
                )
            }
            await instance.app.scope(() => body(instance), 'test')
        } finally {
            try {
                await lease?.release()
            } finally {
                await instance.app.close()
            }
        }
    }
    const runner = setup.runner ?? ((name: string, fn: (context?: unknown) => Promise<void>) => nodeTest(name, fn))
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
