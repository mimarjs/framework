import type { CommandDefinition } from '../console/index.ts';
import type { EnvValues } from '../env/index.ts';
import { type Application, CommandResult, type Registrar } from '../foundation/index.ts';
import type { DurationInput, Frozen, Key } from '../support/index.ts';
import type { Config } from '../config/index.ts';
import { type SessionData } from '../session/index.ts';
import { TestClock } from '../time/index.ts';
import { TestResponse } from './response.ts';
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
    /** Runs a console command and captures its output. */
    command(command: string | CommandDefinition<any, any>, args?: readonly string[], options?: {
        answers?: Readonly<Record<string, unknown>>;
    }): Promise<CommandResult>;
    /** Moves the application's clock forward (or back). */
    travel(duration: DurationInput): void;
    travelTo(instant: Temporal.Instant): void;
    /** Stops the application's clock at the current instant (or at `instant`). */
    freezeTime(instant?: Temporal.Instant): Temporal.Instant;
    travelBack(): void;
}
export interface TestOverrides {
    /** Environment values for the test application. */
    env?: EnvValues;
    /** Bindings and drivers replaced for every test, after every provider has registered. */
    register?(app: Registrar): void;
}
/**
 * A fresh, booted copy of `app` for one test: its own container, configuration, routes and clock. APP_ENV is `testing`,
 * and APP_KEY is generated when neither the overrides nor .env set one.
 */
export declare function createTestApp(app: Application, overrides?: TestOverrides): Promise<TestApplication>;
export interface TestSetup extends TestOverrides {
    /** Rebuilds the database for each test (with the database layer). */
    refreshDatabase?: boolean;
    /** Another runner's `test` function (Vitest), instead of node:test. */
    runner?: (name: string, fn: () => Promise<void>) => unknown;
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
