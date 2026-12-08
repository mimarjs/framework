import { type AuthUser } from '../auth/index.ts';
import type { Config } from '../config/index.ts';
import type { CommandDefinition } from '../console/index.ts';
import type { QueryEvent } from '../db/index.ts';
import type { EnvValues } from '../env/index.ts';
import { type Factory, type FactoryOverrides, type Seeder } from '../factory/index.ts';
import { type Application, CommandResult, type Registrar } from '../foundation/index.ts';
import type { AnyModel, UpdateValues } from '../model/index.ts';
import type { WorkerOptions, WorkerResult } from '../queue/index.ts';
import { type SessionData } from '../session/index.ts';
import type { DurationInput, Frozen, Key } from '../support/index.ts';
import { TestClock } from '../time/index.ts';
import type { AnyWorkflow, WorkflowInput, WorkflowOutput } from '../workflow/index.ts';
import { TestResponse } from './response.ts';
import { type RunWorkflowArgs, type TestRun } from './workflow.ts';
export interface RequestOptions {
    headers?: Readonly<Record<string, string>>;
    query?: Readonly<Record<string, string | number | boolean>>;
    /** A JSON body (sets Content-Type and Accept to JSON). */
    json?: unknown;
    /** A browser-style form body (application/x-www-form-urlencoded). */
    form?: Readonly<Record<string, string | number | boolean | readonly (string | number)[]>>;
    /** A multipart body, for uploads: strings and files (see `fakeFile`). */
    multipart?: Readonly<Record<string, string | number | boolean | Blob | readonly (string | Blob)[]>>;
    /** A raw body. */
    body?: string | Uint8Array;
}
interface ClientState {
    readonly headers: Readonly<Record<string, string>>;
    readonly followRedirects: boolean;
    readonly ip: string;
    /** The cookies the browser holds, as sent on the wire. Shared by every client derived from one test application. */
    readonly jar: Map<string, string>;
    /** Cookies this client adds to every request: [name, value, encrypted]. */
    readonly cookies: readonly (readonly [string, string, boolean])[];
    /** Values to put in the session before the next request (once). */
    readonly seed: {
        readonly data: SessionData;
        done: boolean;
    } | null;
    /** Whether requests leave out the same-origin marker, so CSRF protection applies. */
    readonly csrf: boolean;
    /** The user every request is signed in as (`actingAs`), without the session. */
    readonly user: object | null;
}
/** The application a test works with. Requests go through the whole kernel in-process. */
export declare class TestApplication {
    #private;
    readonly app: Application;
    readonly clock: TestClock;
    constructor(app: Application, clock: TestClock, state?: ClientState);
    get config(): Frozen<Config>;
    /** A client that sends these headers with every request. */
    withHeaders(headers: Readonly<Record<string, string>>): TestApplication;
    withToken(token: string, type?: string): TestApplication;
    /** A client whose requests come from `url` (sets Referer). */
    from(url: string): TestApplication;
    followingRedirects(): TestApplication;
    /** A client whose requests come from this IP address. */
    withIp(ip: string): TestApplication;
    /** A client that sends this cookie, encrypted as encryptCookies() expects. */
    withCookie(name: string, value: string): TestApplication;
    /** A client that sends this cookie as it is. */
    withUnencryptedCookie(name: string, value: string): TestApplication;
    /** Puts these values in the session before the next request. */
    withSession(data: SessionData): TestApplication;
    /**
     * A client whose requests are not marked same-origin, so CSRF protection applies: send `_token` or the X-CSRF-TOKEN
     * header with `await app.csrfToken()`.
     */
    withCsrf(): TestApplication;
    /**
     * A client whose requests are signed in as `user`, whatever the session holds: `await app.actingAs(user).get('/home')`.
     * The session is left alone, so `auth.logout()` in a request signs out that request only.
     */
    actingAs(user: AuthUser): TestApplication;
    /** Runs `work` signed in as `user`, outside a request: for code that calls `auth.user()` (an action, a policy). */
    asUser<T>(user: AuthUser, work: () => T | Promise<T>): Promise<T>;
    /** Fails unless the client is signed in (as `user`, when given): by `actingAs`, or by a sign-in in its session. */
    assertAuthenticated(user?: AuthUser): Promise<void>;
    /** Fails when the client is signed in. */
    assertGuest(): Promise<void>;
    /** The session's CSRF token (a session is started when there is none yet). */
    csrfToken(): Promise<string>;
    /** The session's values as the browser's cookie stands now. */
    session(): Promise<SessionData>;
    get(path: string, options?: RequestOptions): Promise<TestResponse>;
    post(path: string, options?: RequestOptions): Promise<TestResponse>;
    put(path: string, options?: RequestOptions): Promise<TestResponse>;
    patch(path: string, options?: RequestOptions): Promise<TestResponse>;
    delete(path: string, options?: RequestOptions): Promise<TestResponse>;
    head(path: string, options?: RequestOptions): Promise<TestResponse>;
    options(path: string, options?: RequestOptions): Promise<TestResponse>;
    request(method: string, path: string, options?: RequestOptions, redirects?: number): Promise<TestResponse>;
    resolve<T>(key: Key<T>): T;
    /** Replaces a binding with a fake, for this test's application only. Returns the fake. */
    swap<T, F extends T>(key: Key<T>, fake: F): F;
    /**
     * Makes `vite()` render no tags and `vite.asset()` return an empty string, so a page that loads assets renders with
     * neither a build nor the development server. For this test's application only.
     */
    withoutVite(): TestApplication;
    /** Runs a console command and captures its output. */
    command(command: string | CommandDefinition<any, any>, args?: readonly string[], options?: {
        answers?: Readonly<Record<string, unknown>>;
    }): Promise<CommandResult>;
    /**
     * Runs the scheduled tasks due at `at` (default the clock's now) and gives the names of those that ran:
     * `await app.runSchedule('2026-12-25T08:00:00+01:00')`.
     */
    runSchedule(at?: string | Temporal.Instant | Temporal.ZonedDateTime): Promise<string[]>;
    /**
     * Runs a queue worker in this application, as `queue:work` does: `await app.work({ stopWhenEmpty: true })` runs the
     * jobs waiting, for a test that sets QUEUE_CONNECTION to a real connection. No watchdog thread is started unless
     * `watchdog: true` asks for one.
     */
    work(options?: WorkerOptions): Promise<WorkerResult>;
    /**
     * Starts a run of `workflow` in this application's workflow store and advances it in this process, without a queue or
     * a worker, until it ends or waits: `const run = await app.runWorkflow(OnboardUser, { userId: user.id })`. The run
     * advances again when the test calls `run.advance()` (after `app.travel()`, for a sleep) or `run.resume()`.
     */
    runWorkflow<W extends AnyWorkflow>(workflow: W, ...args: RunWorkflowArgs<WorkflowInput<W>>): Promise<TestRun<Awaited<WorkflowOutput<W>>>>;
    /** Moves the application's clock forward (or back). */
    travel(duration: DurationInput): void;
    travelTo(instant: Temporal.Instant): void;
    /** Stops the application's clock at the current instant (or at `instant`). */
    freezeTime(instant?: Temporal.Instant): Temporal.Instant;
    travelBack(): void;
    /** Inserts a factory's row (or rows, after `count()`): `await app.create(users)`. */
    create<M extends AnyModel, Many extends boolean>(factory: Factory<M, Many>, overrides?: FactoryOverrides<M>): Promise<Many extends true ? InstanceType<M>[] : InstanceType<M>>;
    /** Inserts `count` rows of a factory: `await app.createMany(posts, 3, { userId: user.id })`. */
    createMany<M extends AnyModel>(factory: Factory<M, boolean>, count: number, overrides?: FactoryOverrides<M>): Promise<InstanceType<M>[]>;
    /** Runs a seeder as `db:seed` does. Returns the names of the seeders that ran. */
    seed(seeder: Seeder): Promise<readonly string[]>;
    /** Fails unless a row matches the values: `assertDatabaseHas(Post, { title: 'Hello', userId: user.id })`. */
    assertDatabaseHas<M extends AnyModel>(model: M, values: UpdateValues<M['columns']>): Promise<void>;
    /** Fails unless a row of the table matches the values, by its column names: `assertDatabaseHas('post_tag', { … })`. */
    assertDatabaseHas(table: string, values: Readonly<Record<string, unknown>>): Promise<void>;
    /** Fails when a row matches the values. */
    assertDatabaseMissing<M extends AnyModel>(model: M, values: UpdateValues<M['columns']>): Promise<void>;
    assertDatabaseMissing(table: string, values: Readonly<Record<string, unknown>>): Promise<void>;
    /** Fails unless the model's table (or the table) has exactly `count` rows. */
    assertDatabaseCount(target: AnyModel | string, count: number): Promise<void>;
    /** Fails unless the model's table (or the table) has no rows. */
    assertDatabaseEmpty(target: AnyModel | string): Promise<void>;
    /** Fails unless the row is still in its table, by its key. */
    assertModelExists(row: object): Promise<void>;
    /** Fails unless the row is gone from its table, by its key. */
    assertModelMissing(row: object): Promise<void>;
    /** Every statement this test's application ran, in order. Transaction control (begin, savepoints) is left out. */
    queryLog(): readonly QueryEvent[];
    /**
     * Runs `work` and fails unless it ran exactly `expected` statements, transaction control aside: a guard against
     * N+1 queries, `await app.expectQueryCount(2, () => app.get('/posts'))`. Returns what `work` returned.
     */
    expectQueryCount<T>(expected: number, work: () => T | Promise<T>): Promise<Awaited<T>>;
}
export interface TestOverrides {
    /** Environment values for the test application. */
    env?: EnvValues;
    /** Bindings and drivers replaced for every test, after every provider has registered. */
    register?(app: Registrar): void;
}
/**
 * A fresh, booted copy of `app` for one test: its own container, configuration, routes and clock. APP_ENV is `testing`,
 * and APP_KEY is generated when neither the overrides nor .env set one. Sessions are kept in the test application's
 * memory, as Laravel's phpunit.xml sets SESSION_DRIVER=array, unless the overrides name a driver (undefined for the
 * application's own).
 */
export declare function createTestApp(app: Application, overrides?: TestOverrides): Promise<TestApplication>;
export interface TestSetup extends TestOverrides {
    /**
     * Runs each test in a transaction on a test database, rolled back when the test ends. The database is prepared once
     * per process: on SQLite one in memory, on PostgreSQL and MySQL a numbered copy of the configured database
     * (`mimar_test_1`, …) that no other running test process holds, migrated when the migrations changed.
     */
    refreshDatabase?: boolean;
    /**
     * Makes `vite()` render no tags in every test, as `app.withoutVite()` does in one, so pages render with neither a
     * build nor the development server.
     */
    withoutVite?: boolean;
    /**
     * Makes every test's outgoing request fail unless an `http.fake()` route answers it, so no test reaches the network
     * by accident.
     */
    preventStrayRequests?: boolean;
    /** Another runner's `test` function (Vitest), instead of node:test. */
    runner?: (name: string, fn: () => Promise<void>) => unknown;
    /** With `runner`: its hook that runs once after the tests (Vitest's `afterAll`), which closes the test database. */
    afterAll?: (fn: () => Promise<void>) => unknown;
}
type TestBody = (app: TestApplication) => void | Promise<void>;
export interface TestFunction {
    (name: string, body: TestBody): void;
    (name: string, overrides: TestOverrides, body: TestBody): void;
    skip(name: string, body?: TestBody): void;
    only(name: string, body: TestBody): void;
    todo(name: string): void;
    describe(name: string, body: () => void): void;
}
/** The `test` function for an application's suite: each test gets its own booted application and runs inside its scope. */
export declare function defineTests(app: Application, setup?: TestSetup): TestFunction;
export { CommandResult };
