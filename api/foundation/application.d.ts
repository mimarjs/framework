import type { IncomingMessage, ServerResponse } from 'node:http';
import { type AuthSetup } from '../auth/index.ts';
import { type Config, type ConfigSection } from '../config/index.ts';
import { type AnyCommand, ConsoleKernel, type RunOptions } from '../console/index.ts';
import { Container } from '../container/index.ts';
import { type Env, type EnvValues } from '../env/index.ts';
import { type StartupProblem } from '../errors/index.ts';
import { type Seeder } from '../factory/index.ts';
import { HttpKernel, MiddlewareConfig } from '../http/index.ts';
import { type MigrationSource } from '../migrations/index.ts';
import { type RuntimeModel } from '../model/index.ts';
import { type WorkerOptions, type WorkerResult } from '../queue/index.ts';
import { Routing, RouteTable } from '../routing/index.ts';
import { type ScopeApplication, type ScopeKind } from '../scope/index.ts';
import { type Clock, type Frozen, type Key } from '../support/index.ts';
import { CommandResult } from './command-result.ts';
import { type Discovery, type DiscoveryOptions } from './discovery.ts';
import { Exceptions } from './exceptions.ts';
import { type AboutValues, type OptimizeTask, type Provider, type Registrar, type Services } from './provider.ts';
export type Host = {
    kind: 'server';
} | {
    kind: 'worker';
    connection: string;
    queues: readonly string[];
} | {
    kind: 'command';
    name: string;
} | {
    kind: 'test';
};
/** What differs in a fresh copy of an application: a test's environment, bindings, host and clock. */
export interface AppOverrides {
    env?: EnvValues;
    /** Runs after every provider's register: the last word on bindings and drivers. */
    register?(app: Registrar): void;
    host?: Host;
    clock?: Clock;
}
type Callback<T> = (subject: T, config: Frozen<Config>) => void;
interface Setup {
    readonly basePath: string;
    readonly routing: readonly Callback<Routing>[];
    readonly middleware: readonly Callback<MiddlewareConfig>[];
    readonly exceptions: readonly Callback<Exceptions>[];
    readonly auth: readonly Callback<AuthSetup>[];
    readonly providers: readonly Provider[];
    readonly discovery: Readonly<Required<DiscoveryOptions>>;
}
/** The framework's version, read from its own package.json. */
export declare function frameworkVersion(): string;
export declare class ApplicationBuilder {
    #private;
    constructor(setup: Setup);
    /** Route files: `routing.web(web).api(api).health('/up')`. */
    withRouting(configure: Callback<Routing>): ApplicationBuilder;
    /** The global, web and api middleware stacks: `middleware.web.append(…)`. */
    withMiddleware(configure: Callback<MiddlewareConfig>): ApplicationBuilder;
    /** Reporting and rendering of errors: `report`, `dontReport`, `render`, `dontFlash`. */
    withExceptions(configure: Callback<Exceptions>): ApplicationBuilder;
    /** The session guard and the pages the framework redirects to: `auth.session(User)`, `auth.pages({ login, home })`. */
    withAuth(configure: Callback<AuthSetup>): ApplicationBuilder;
    /** Service providers, in order: packages first, the application's own last. */
    withProviders(providers: readonly Provider[]): ApplicationBuilder;
    /** Moves or switches off a convention folder. Rarely needed. */
    withDiscovery(options: DiscoveryOptions): ApplicationBuilder;
    /** The application. Nothing has run: no file or variable has been read. */
    create(): Application;
}
export declare class Application implements ScopeApplication, Services {
    #private;
    readonly basePath: string;
    /** Starts the setup of an application rooted at `basePath`. */
    static configure(options: {
        basePath: string;
    }): ApplicationBuilder;
    constructor(setup: Setup, overrides: AppOverrides);
    /** A new, independent, un-booted application with the same setup, plus overrides. Tests make one per test. */
    fresh(overrides?: AppOverrides): Application;
    get booted(): boolean;
    get config(): Frozen<Config>;
    /** One of the application's own configuration sections. */
    section<T>(section: ConfigSection<T>): Frozen<T>;
    get environment(): string;
    get debug(): boolean;
    get timeZone(): string;
    get clock(): Clock;
    get host(): Host;
    /** Problems found at boot that did not stop it (only for the commands that run on an incomplete setup). */
    get startupProblems(): readonly StartupProblem[];
    get routes(): RouteTable;
    get providers(): readonly Provider[];
    /** What discovery found, and where, for `mimar about`. */
    get discovered(): readonly Discovery[];
    /** The files of the config folder that define or change configuration, for `mimar about`. */
    get configFiles(): readonly string[];
    /** The sections the files of the config folder define, with the names they are exported as, for `mimar config:show`. */
    get configSections(): readonly {
        name: string;
        file: string;
        section: ConfigSection<unknown>;
    }[];
    /** The sections providers added to `mimar about`, in the order they were added. */
    get aboutSections(): readonly {
        section: string;
        values: AboutValues | (() => AboutValues | Promise<AboutValues>);
    }[];
    /** The folders discovery imports at boot, which `mimar optimize` writes into the manifest. Migrations are not imported. */
    get discoveryFolders(): string[];
    /** True when this boot read the files discovery imports from the manifest `mimar optimize` wrote. */
    get optimized(): boolean;
    /** The commands providers added to `mimar optimize` and `mimar optimize:clear` with `app.optimizes()`. */
    get optimizeTasks(): readonly OptimizeTask[];
    /** The seeders found at boot (database/seeders/), in the order of their files. */
    get seeders(): readonly Seeder[];
    /** The models found at boot, in the order of their files. */
    get models(): readonly RuntimeModel[];
    /** Where a model was found: its file (`app/models/post.ts`), or `app.add()`. */
    modelSource(model: RuntimeModel): string | undefined;
    /** The application's models folder, relative to its root, or false when discovery of models is off. */
    get modelsFolder(): string | false;
    /** The application's handlers folder, relative to its root, or false when discovery of handlers is off. */
    get handlersFolder(): string | false;
    /** The application's config folder, relative to its root, or false when discovery of config files is off. */
    get configFolder(): string | false;
    /** The application's migrations folder, relative to its root, or false when discovery of migrations is off. */
    get migrationsFolder(): string | false;
    /** The migrations of the application and its packages, in the order they run. Found at boot; imported only to run. */
    get migrations(): readonly MigrationSource[];
    get console(): ConsoleKernel;
    get container(): Container<Application>;
    path(...segments: string[]): string;
    resolve<T>(key: Key<T>): T;
    has(key: Key<unknown>): boolean;
    /** Replaces a binding with a fake, for this application only. Returns the fake. */
    swap<T, F extends T>(key: Key<T>, fake: F): F;
    /** Records an error without failing the unit of work: logs it and runs the report hooks. Each error once. */
    report(error: unknown, information?: Record<string, unknown>): void;
    /** Runs `work` in a new scope of this application. The scope's deferred work runs once `work` has finished. */
    scope<T>(work: () => T, kind?: ScopeKind): T;
    /** Boots (once): environment, configuration, providers, discovery, setup callbacks, startup checks, providers' boot. */
    boot(options?: {
        lenient?: boolean;
    }): Promise<this>;
    /** The HTTP kernel, built on first use. */
    get http(): HttpKernel;
    /** Handles a web-standard Request: to embed the application in another server or runtime, and for tests. */
    fetch(request: Request): Promise<Response>;
    /** A Node request listener, for an existing node:http server. Boot the application first. */
    get listener(): (request: IncomingMessage, response: ServerResponse) => void;
    /** Runs a console command in this application and captures its output. */
    command(line: string | readonly string[] | AnyCommand, args?: readonly string[], options?: Pick<RunOptions, 'answers'>): Promise<CommandResult>;
    /** Serves HTTP until `signal` aborts (a SIGTERM or SIGINT in `run()`), then stops gracefully. */
    serve(options?: {
        host?: string;
        port?: number;
        signal?: AbortSignal;
        onListening?: (url: string) => void;
    }): Promise<void>;
    /**
     * Runs the scheduled tasks due at `at` (default now), as `schedule:run` would at that minute, and gives the names
     * of those that ran or failed: `await app.runSchedule('2026-12-25T08:00:00+01:00')`. Tasks that repeat within the
     * minute run once, if `at` falls on their second. A failure is reported, not thrown.
     */
    runSchedule(at?: string | Temporal.Instant | Temporal.ZonedDateTime): Promise<string[]>;
    /**
     * Works the queue until `signal` aborts (a SIGTERM or SIGINT in `run()`), `queue:restart`, or a limit in `options`,
     * running the worker ticks alongside. The worker of `queue:work`.
     */
    work(options?: WorkerOptions): Promise<WorkerResult>;
    /** Boots, then serves HTTP (no arguments, or `serve`) or runs the command in `argv`. Sets `process.exitCode`. */
    run(argv?: readonly string[]): Promise<void>;
    /** Stops ticks and closes every service (database pools, log files), newest first. */
    close(): Promise<void>;
}
export type { Env };
