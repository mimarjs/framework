// The application: `Application.configure({ basePath })….create()` records the setup; `boot()` turns it into a running
// application in a fixed order; `run()` boots and serves HTTP or runs a command.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import cluster from 'node:cluster'
import { createHash } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { isIP } from 'node:net'
import { isAbsolute, join, resolve as resolvePath } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { type AuthMailer, AuthManager, AuthRegistry, type AuthSetup, startAuth } from '../auth/index.ts'
import { type Cache, CacheManager, type CacheStoreFactory } from '../cache/index.ts'
import { type Config, ConfigRepository, type ConfigSection, frameworkConfig, isConfigChange, isConfigSection } from '../config/index.ts'
import { type AnyCommand, ConsoleKernel, isCommand, type RunOptions } from '../console/index.ts'
import { Container } from '../container/index.ts'
import { Encrypter } from '../crypt/index.ts'
import { DatabaseManager, type DriverFactory as DatabaseDriverFactory } from '../db/index.ts'
import { type AnyListener, EventBroadcaster, EventDispatcher, EventManager, isEvent, isListener } from '../events/index.ts'
import { createEnv, type Env, type EnvValues, processEnvironment, resolveEnvironment } from '../env/index.ts'
import { MimarError, StartupError, type StartupProblem } from '../errors/index.ts'
import { Faker, FactoryRegistry, isRootFactory, isSeeder, type Seeder } from '../factory/index.ts'
import { Hasher } from '../hash/index.ts'
import {
    cors,
    csrf,
    encryptCookies,
    HttpKernel,
    HttpServer,
    html,
    isMiddleware,
    type Middleware,
    MiddlewareConfig,
    MaintenanceMode,
    maintenance,
    RateLimiter,
    CacheRateLimitStore,
    type ResolvedRoute,
    securityHeaders,
    spoofMethod,
    statusText,
    trustHosts,
    UploadedFileStore,
} from '../http/index.ts'
import { HttpClientManager } from '../http-client/index.ts'
import { type DiskDriverFactory, DiskUploadedFileStore, S3Disk, StorageManager } from '../storage/index.ts'
import { type LogChannelFactory, LogManager, serializeError } from '../log/index.ts'
import {
    checkAddress,
    isMail,
    type Mail,
    MailManager,
    type MailTransportFactory,
    type Recipients,
    ResetPasswordMail,
    VerifyEmailMail,
} from '../mail/index.ts'
import { type AnyFeature, FeatureManager, type FeatureStoreFactory, isFeature } from '../feature/index.ts'
import { type BroadcastDriverFactory, BroadcastManager, broadcastingAuth, broadcastJob } from '../broadcast/index.ts'
import { type AnyNotification, isNotification, type NotificationChannelFactory, NotificationManager } from '../notification/index.ts'
import { SocialiteManager, type SocialiteProviderFactory } from '../socialite/index.ts'
import { collectMigrations, type MigrationSource } from '../migrations/index.ts'
import { checkModels, displayName, type FoundModel, isModel, type RuntimeModel } from '../model/index.ts'
import {
    type AnyJob,
    isJob,
    JobDispatcher,
    type QueueDriverFactory,
    QueueManager,
    QueueWorker,
    SqsQueueDriver,
    type WorkerOptions,
    type WorkerResult,
} from '../queue/index.ts'
import { RedisManager } from '../redis/index.ts'
import { isSchedule, type ScheduleDefinition, Scheduler } from '../schedule/index.ts'
import { DatabaseSessionStore, SessionManager, type SessionStoreFactory, startSession } from '../session/index.ts'
import { Routing, RouteTable, VendorAssets } from '../routing/index.ts'
import { context, openScope, type ScopeApplication, type ScopeKind } from '../scope/index.ts'
import { camel } from '../str/index.ts'
import { type Clock, type Draft, formatList, type Frozen, type Key, systemClock } from '../support/index.ts'
import { isUnauthorizedInput, ValidationRegistry } from '../validation/index.ts'
import { isTick, type TickDefinition, TickRunner } from '../task/index.ts'
import { humanize, milliseconds } from '../time/index.ts'
import { OtlpExporter, type SpanProcessor, Tracer } from '../tracing/index.ts'
import { type Catalogue, type HeadData, HeadManager, Translator } from '../view/index.ts'
import {
    advanceJob,
    isWorkflow,
    resumePath,
    resumeRequest,
    runEvents,
    WorkflowManager,
    WorkflowStarter,
    type WorkflowStoreFactory,
} from '../workflow/index.ts'
import { Inertia, inertiaOptionsOf } from '../inertia/index.ts'
import { Vite } from '../vite/index.ts'
import { builtInCommands } from './commands.ts'
import { CommandResult } from './command-result.ts'
import { debugPage } from './debug-page.ts'
import { type ErrorPageView, loadErrorPages, pageFor } from './error-pages.ts'
import {
    type Discovery,
    type DiscoveryManifest,
    type DiscoveryOptions,
    defaultDiscovery,
    discover,
    discoverModules,
    isDiscoveryManifest,
    manifestFile,
    manifestVersion,
} from './discovery.ts'
import { stopMessage } from './cluster.ts'
import { Exceptions } from './exceptions.ts'
import {
    type AboutValues,
    aboutReservedKeys,
    isProvider,
    type OptimizeTask,
    type Provider,
    type Registrar,
    type Services,
    type TracingRegistrar,
} from './provider.ts'

export type Host =
    | { kind: 'server' }
    | { kind: 'worker'; connection: string; queues: readonly string[] }
    | { kind: 'command'; name: string }
    | { kind: 'test' }

/** What differs in a fresh copy of an application: a test's environment, bindings, host and clock. */
export interface AppOverrides {
    env?: EnvValues
    /** Runs after every provider's register: the last word on bindings and drivers. */
    register?(app: Registrar): void
    host?: Host
    clock?: Clock
}

type Callback<T> = (subject: T, config: Frozen<Config>) => void

interface Setup {
    readonly basePath: string
    readonly routing: readonly Callback<Routing>[]
    readonly middleware: readonly Callback<MiddlewareConfig>[]
    readonly exceptions: readonly Callback<Exceptions>[]
    readonly auth: readonly Callback<AuthSetup>[]
    readonly providers: readonly Provider[]
    readonly discovery: Readonly<Required<DiscoveryOptions>>
}

/** Commands that must work on a fresh clone, before the environment is complete. */
// `types` and `optimize` run in a build, which has no secrets: a container image's build stage has no APP_KEY.
const lenientCommands = [
    'list',
    'help',
    'about',
    'config:show',
    'config:publish',
    'key:generate',
    'docs',
    'env',
    'dev',
    'test',
    'types',
    'optimize',
    'optimize:clear',
]

/** How long the server waits, before it listens, for the database to say whether the sessions table exists. */
const sessionTableCheckTimeout = 3000

/** The framework's version, read from its own package.json. */
export function frameworkVersion(): string {
    try {
        return (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }).version
    } catch {
        return '0.0.0'
    }
}

export class ApplicationBuilder {
    readonly #setup: Setup

    constructor(setup: Setup) {
        this.#setup = setup
    }

    #with(change: Partial<Setup>): ApplicationBuilder {
        return new ApplicationBuilder({ ...this.#setup, ...change })
    }

    /** Route files: `routing.web(web).api(api).health('/up')`. */
    withRouting(configure: Callback<Routing>): ApplicationBuilder {
        return this.#with({ routing: [...this.#setup.routing, configure] })
    }

    /** The global, web and api middleware stacks: `middleware.web.append(…)`. */
    withMiddleware(configure: Callback<MiddlewareConfig>): ApplicationBuilder {
        return this.#with({ middleware: [...this.#setup.middleware, configure] })
    }

    /** Reporting and rendering of errors: `report`, `dontReport`, `render`, `dontFlash`. */
    withExceptions(configure: Callback<Exceptions>): ApplicationBuilder {
        return this.#with({ exceptions: [...this.#setup.exceptions, configure] })
    }

    /** The session guard and the pages the framework redirects to: `auth.session(User)`, `auth.pages({ login, home })`. */
    withAuth(configure: Callback<AuthSetup>): ApplicationBuilder {
        return this.#with({ auth: [...this.#setup.auth, configure] })
    }

    /** Service providers, in order: packages first, the application's own last. */
    withProviders(providers: readonly Provider[]): ApplicationBuilder {
        providers.forEach((provider, index) => {
            if (!isProvider(provider)) {
                throw new MimarError(
                    'E_NOT_A_PROVIDER',
                    `withProviders() was given something that is not a provider at position ${index + 1}. Make providers with defineProvider({ name, register, boot }).`,
                )
            }
        })
        return this.#with({ providers: [...this.#setup.providers, ...providers] })
    }

    /** Moves or switches off a convention folder. Rarely needed. */
    withDiscovery(options: DiscoveryOptions): ApplicationBuilder {
        return this.#with({ discovery: { ...this.#setup.discovery, ...options } })
    }

    /** The application. Nothing has run: no file or variable has been read. */
    create(): Application {
        return new Application(this.#setup, {})
    }
}

export class Application implements ScopeApplication, Services {
    readonly basePath: string
    readonly #setup: Setup
    readonly #overrides: AppOverrides
    readonly #container: Container<Application>
    #booting: Promise<this> | null = null
    #booted = false
    #config: ConfigRepository | null = null
    #routing = new Routing({ provider: () => this.#registeringProvider })
    #middleware = new MiddlewareConfig()
    #exceptions = new Exceptions()
    #console: ConsoleKernel | null = null
    #http: HttpKernel | null = null
    #ticks: TickDefinition[] = []
    #seeders: readonly Seeder[] = []
    #models: readonly RuntimeModel[] = []
    #modelSources: ReadonlyMap<RuntimeModel, string> = new Map()
    #ticker: TickRunner | null = null
    #routes: RouteTable | null = null
    #problems: StartupProblem[] = []
    #discovered: Discovery[] = []
    #configFiles: string[] = []
    #configSections: { name: string; file: string; section: ConfigSection<unknown> }[] = []
    readonly #about: { section: string; values: AboutValues | (() => AboutValues | Promise<AboutValues>) }[] = []
    readonly #optimizes: OptimizeTask[] = []
    #registeringProvider: string | null = null
    #manifest: DiscoveryManifest | null = null
    readonly #reported = new WeakSet<object>()
    readonly #logChannels = new Map<string, LogChannelFactory>()
    readonly #sessionDrivers = new Map<string, SessionStoreFactory>()
    readonly #mailTransports = new Map<string, MailTransportFactory>()
    readonly #notificationChannels = new Map<string, NotificationChannelFactory>()
    readonly #cacheStores = new Map<string, CacheStoreFactory>()
    readonly #featureStores = new Map<string, FeatureStoreFactory>()
    readonly #workflowStores = new Map<string, WorkflowStoreFactory>()
    readonly #broadcastDrivers = new Map<string, BroadcastDriverFactory>()
    readonly #storageDrivers = new Map<string, DiskDriverFactory>()
    readonly #queueDrivers = new Map<string, QueueDriverFactory>()
    readonly #databaseDrivers = new Map<string, DatabaseDriverFactory>()
    readonly #socialiteProviders = new Map<string, SocialiteProviderFactory>()
    readonly #headDefaults: HeadData[] = []
    #validation = new ValidationRegistry('en')
    readonly #migrationDirectories: string[] = []
    readonly #spanProcessors: SpanProcessor[] = []
    #exporter = true
    #migrations: readonly MigrationSource[] = []
    #errorPages = new Map<string, ErrorPageView>()
    readonly #clock: Clock
    #host: Host

    /** Starts the setup of an application rooted at `basePath`. */
    static configure(options: { basePath: string }): ApplicationBuilder {
        if (typeof options?.basePath !== 'string' || options.basePath === '') {
            throw new MimarError(
                'E_INVALID_SETUP',
                'Application.configure() needs the application root: Application.configure({ basePath: import.meta.dirname + "/.." }).',
            )
        }
        return new ApplicationBuilder({
            basePath: resolvePath(options.basePath),
            routing: [],
            middleware: [],
            exceptions: [],
            auth: [],
            providers: [],
            discovery: defaultDiscovery,
        })
    }

    constructor(setup: Setup, overrides: AppOverrides) {
        this.#setup = setup
        this.#overrides = overrides
        this.basePath = setup.basePath
        this.#clock = overrides.clock ?? systemClock
        this.#host = overrides.host ?? { kind: 'command', name: 'script' }
        this.#container = new Container<Application>(() => this)
    }

    /** A new, independent, un-booted application with the same setup, plus overrides. Tests make one per test. */
    fresh(overrides: AppOverrides = {}): Application {
        return new Application(this.#setup, { ...this.#overrides, ...overrides, env: { ...this.#overrides.env, ...overrides.env } })
    }

    get booted(): boolean {
        return this.#booted
    }

    #needsBoot(member: string): never {
        throw new MimarError(
            'E_NOT_BOOTED',
            `app.${member} needs a booted application. Call await app.boot() first (app.run() and the test harness do).`,
        )
    }

    /**
     * Where rate limits and password reset tokens are kept: the default cache store, or `memory` when that is `null`,
     * which turns caching off and must not turn off limits and reset links with it.
     */
    #stateCache(): Cache {
        const caches = this.resolve(CacheManager)
        return caches.config.store === 'null' && !this.#cacheStores.has('null') ? caches.store('memory') : caches.default()
    }

    /** The application's version, from its package.json: named when a worker meets a job it does not know. */
    #version(): string {
        try {
            const version = (JSON.parse(readFileSync(join(this.basePath, 'package.json'), 'utf8')) as { version?: unknown }).version
            return typeof version === 'string' ? version : 'unknown'
        } catch {
            return 'unknown'
        }
    }

    get config(): Frozen<Config> {
        return (this.#config ?? this.#needsBoot('config')).framework
    }

    /** One of the application's own configuration sections. */
    section<T>(section: ConfigSection<T>): Frozen<T> {
        return (this.#config ?? this.#needsBoot('section()')).section(section)
    }

    get environment(): string {
        return this.config.app.environment
    }

    get debug(): boolean {
        return this.config.app.debug
    }

    get timeZone(): string {
        return this.#config?.framework.app.timeZone ?? 'UTC'
    }

    get clock(): Clock {
        return this.#clock
    }

    get host(): Host {
        return this.#host
    }

    /** Problems found at boot that did not stop it (only for the commands that run on an incomplete setup). */
    get startupProblems(): readonly StartupProblem[] {
        return this.#problems
    }

    get routes(): RouteTable {
        return this.#routes ?? this.#needsBoot('routes')
    }

    get providers(): readonly Provider[] {
        return this.#setup.providers
    }

    /** What discovery found, and where, for `mimar about`. */
    get discovered(): readonly Discovery[] {
        return this.#discovered
    }

    /** The files of the config folder that define or change configuration, for `mimar about`. */
    get configFiles(): readonly string[] {
        return this.#configFiles
    }

    /** The sections the files of the config folder define, with the names they are exported as, for `mimar config:show`. */
    get configSections(): readonly { name: string; file: string; section: ConfigSection<unknown> }[] {
        return this.#configSections
    }

    /** The sections providers added to `mimar about`, in the order they were added. */
    get aboutSections(): readonly { section: string; values: AboutValues | (() => AboutValues | Promise<AboutValues>) }[] {
        return this.#about
    }

    /** The folders discovery imports at boot, which `mimar optimize` writes into the manifest. Migrations are not imported. */
    get discoveryFolders(): string[] {
        const folders: string[] = []
        for (const [key, folder] of Object.entries(this.#setup.discovery)) {
            if (key !== 'migrations' && typeof folder === 'string' && !folders.includes(folder)) folders.push(folder)
        }
        return folders
    }

    /** True when this boot read the files discovery imports from the manifest `mimar optimize` wrote. */
    get optimized(): boolean {
        return this.#manifest !== null
    }

    /** The commands providers added to `mimar optimize` and `mimar optimize:clear` with `app.optimizes()`. */
    get optimizeTasks(): readonly OptimizeTask[] {
        return this.#optimizes
    }

    /** The seeders found at boot (database/seeders/), in the order of their files. */
    get seeders(): readonly Seeder[] {
        return this.#seeders
    }

    /** The models found at boot, in the order of their files. */
    get models(): readonly RuntimeModel[] {
        return this.#models
    }

    /** Where a model was found: its file (`app/models/post.ts`), or `app.add()`. */
    modelSource(model: RuntimeModel): string | undefined {
        return this.#modelSources.get(model)
    }

    /** The application's models folder, relative to its root, or false when discovery of models is off. */
    get modelsFolder(): string | false {
        return this.#setup.discovery.models
    }

    /** The application's handlers folder, relative to its root, or false when discovery of handlers is off. */
    get handlersFolder(): string | false {
        return this.#setup.discovery.handlers
    }

    /** The application's config folder, relative to its root, or false when discovery of config files is off. */
    get configFolder(): string | false {
        return this.#setup.discovery.config
    }

    /** The application's migrations folder, relative to its root, or false when discovery of migrations is off. */
    get migrationsFolder(): string | false {
        return this.#setup.discovery.migrations
    }

    /** The migrations of the application and its packages, in the order they run. Found at boot; imported only to run. */
    get migrations(): readonly MigrationSource[] {
        if (!this.#booted) this.#needsBoot('migrations')
        return this.#migrations
    }

    get console(): ConsoleKernel {
        return this.#console ?? this.#needsBoot('console')
    }

    get container(): Container<Application> {
        return this.#container
    }

    path(...segments: string[]): string {
        return join(this.basePath, ...segments)
    }

    resolve<T>(key: Key<T>): T {
        return this.#container.resolve(key)
    }

    has(key: Key<unknown>): boolean {
        return this.#container.has(key)
    }

    /** Replaces a binding with a fake, for this application only. Returns the fake. */
    swap<T, F extends T>(key: Key<T>, fake: F): F {
        return this.#container.swap(key, fake)
    }

    /** Records an error without failing the unit of work: logs it and runs the report hooks. Each error once. */
    report(error: unknown, information: Record<string, unknown> = {}): void {
        if (error !== null && typeof error === 'object') {
            if (this.#reported.has(error)) return
            this.#reported.add(error)
        }
        if (!this.#exceptions.shouldReport(error)) return
        try {
            if (this.#booted || this.#container.has(LogManager)) {
                this.resolve(LogManager).write('error', error instanceof Error ? error.message : String(error), {
                    ...information,
                    error: serializeError(error),
                })
            } else {
                process.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`)
            }
        } catch (logging) {
            process.stderr.write(`Reporting an error failed: ${String(logging)}\n${String(error)}\n`)
        }
        for (const hook of this.#exceptions.reporters) {
            try {
                void Promise.resolve(hook(error, information)).catch((failure: unknown) =>
                    process.stderr.write(`An exceptions.report hook failed: ${String(failure)}\n`),
                )
            } catch (failure) {
                process.stderr.write(`An exceptions.report hook failed: ${String(failure)}\n`)
            }
        }
    }

    /** Runs `work` in a new scope of this application. The scope's deferred work runs once `work` has finished. */
    scope<T>(work: () => T, kind: ScopeKind = 'command'): T {
        const handle = openScope(this, kind)
        let result: T
        try {
            result = handle.run(work)
        } catch (error) {
            void handle.finish()
            throw error
        }
        // A thenable (a job's pending dispatch) is waited for too: it is sent after `work` returns.
        if (result instanceof Promise) return result.finally(() => handle.finish()) as T
        if (typeof (result as { then?: unknown } | null)?.then === 'function') {
            return handle.run(() => Promise.resolve(result)).finally(() => handle.finish()) as T
        }
        void handle.finish()
        return result
    }

    /** Boots (once): environment, configuration, providers, discovery, setup callbacks, startup checks, providers' boot. */
    boot(options: { lenient?: boolean } = {}): Promise<this> {
        this.#booting ??= this.#boot(options.lenient ?? false).then(
            () => {
                this.#booted = true
                return this
            },
            (error: unknown) => {
                this.#booting = null
                throw error
            },
        )
        return this.#booting
    }

    async #boot(lenient: boolean): Promise<void> {
        const problems: StartupProblem[] = []
        const problem = (code: string, message: string, extra: Partial<StartupProblem> = {}) => problems.push({ code, message, ...extra })

        // 1. Environment
        const { values, problems: fileProblems } = resolveEnvironment({
            basePath: this.basePath,
            ...(this.#overrides.env ? { overrides: this.#overrides.env } : {}),
        })
        const env = createEnv(values, fileProblems)

        // 2. Configuration: environment defaults → providers' config hooks → the application's config/ files
        const built = frameworkConfig(env)
        for (const item of built.problems) problem('E_ENV', item.message)
        const draft = built.config
        // The manifest `mimar optimize` wrote: in production, discovery imports the files it lists instead of walking
        // the folders. The query names its content, so a manifest written again in this process is imported again.
        this.#manifest = null
        const manifestPath = this.path(manifestFile)
        if (draft.app.environment === 'production' && existsSync(manifestPath)) {
            try {
                const version = createHash('sha1').update(readFileSync(manifestPath)).digest('hex').slice(0, 12)
                const loaded = ((await import(`${pathToFileURL(manifestPath).href}?${version}`)) as { default?: unknown }).default
                if (isDiscoveryManifest(loaded) && loaded.version === manifestVersion) this.#manifest = loaded
                else {
                    problem(
                        'E_INVALID_MANIFEST',
                        `${manifestFile} was written by another version of Mimar. Run \`mimar optimize\` again, or \`mimar optimize:clear\` to remove it.`,
                    )
                }
            } catch (error) {
                problem(
                    'E_INVALID_MANIFEST',
                    `${manifestFile} could not be loaded: ${(error as Error).message}. Run \`mimar optimize\` again, or \`mimar optimize:clear\` to remove it.`,
                )
            }
        }
        const sections = new Map<ConfigSection<unknown>, unknown>()
        const add = (section: ConfigSection<unknown>) => {
            if (!isConfigSection(section)) {
                problem('E_INVALID_CONFIG', 'config.add() was given something that is not a defineConfig((env) => …) section.')
                return
            }
            if (!sections.has(section)) sections.set(section, section.build(env))
        }
        for (const provider of this.#setup.providers) {
            if (!provider.config) continue
            try {
                provider.config(Object.assign(draft as Draft<Config>, { add }) as never, env)
            } catch (error) {
                problem('E_PROVIDER_FAILED', `The "${provider.name}" provider failed in config(): ${(error as Error).message}`)
            }
        }
        delete (draft as unknown as Record<string, unknown>).add
        this.#configSections = []
        if (this.#setup.discovery.config !== false) {
            for (const { value, source } of await this.#discover(this.#setup.discovery.config)) {
                const file = source.slice(0, source.lastIndexOf(' '))
                if ((isConfigSection(value) || isConfigChange(value)) && !this.#configFiles.includes(file)) this.#configFiles.push(file)
                if (isConfigSection(value)) {
                    add(value)
                    this.#configSections.push({ name: source.slice(source.lastIndexOf(' ') + 1), file, section: value })
                } else if (isConfigChange(value)) {
                    if (!(value.section in draft)) {
                        problem(
                            'E_UNKNOWN_CONFIG_SECTION',
                            `${source} changes the configuration section "${value.section}", which does not exist. The sections are: ${formatList(Object.keys(draft))}.`,
                        )
                        continue
                    }
                    try {
                        value.change(draft[value.section] as never, env)
                    } catch (error) {
                        problem('E_INVALID_CONFIG', `${source} failed: ${(error as Error).message}`)
                    }
                }
            }
        }
        for (const item of env.problems()) {
            if (!problems.some((existing) => existing.message === item.message)) problem('E_ENV', item.message)
        }
        const repository = new ConfigRepository(draft, sections)
        this.#config = repository
        const config = repository.framework

        // Framework services: built on first use.
        const container = this.#container
        container.instance(ConfigRepository, repository, { internal: true })
        container.singleton(
            LogManager,
            () => new LogManager({ config: config.log, basePath: this.basePath, clock: this.#clock, custom: this.#logChannels }),
            { internal: true },
        )
        container.singleton(Encrypter, () => Encrypter.fromConfig(config.app), { internal: true })
        container.singleton(Hasher, () => new Hasher(config.hash.cost), { internal: true })
        const fakerSeed = env.string('FAKER_SEED')
        container.singleton(Faker, () => new Faker(fakerSeed), { internal: true })
        container.singleton(
            RateLimiter,
            () => new RateLimiter({ clock: this.#clock, store: new CacheRateLimitStore(() => this.#stateCache()) }),
            { internal: true },
        )
        container.singleton(
            Vite,
            () =>
                new Vite({
                    publicPath: this.path('public'),
                    hotFile: isAbsolute(config.vite.hotFile) ? config.vite.hotFile : this.path(config.vite.hotFile),
                    buildDirectory: config.vite.buildDirectory,
                    assetUrl: config.app.assetUrl,
                    watch: config.app.debug,
                }),
            { internal: true },
        )
        container.singleton(
            Inertia,
            () =>
                new Inertia({
                    basePath: this.basePath,
                    env: config.app.environment,
                    debug: config.app.debug,
                    locale: config.app.locale,
                    encryptHistory: config.inertia.encryptHistory,
                    ssr: {
                        enabled: config.inertia.ssr,
                        workers: config.inertia.ssrWorkers,
                        timeoutMs: milliseconds(config.inertia.ssrTimeout),
                        bundle: config.inertia.ssrBundle,
                        basePath: this.basePath,
                        hotUrl: () => container.resolve(Vite).hotUrl(),
                        report: (error) => this.report(error),
                    },
                }),
            { internal: true },
        )
        container.singleton(
            HeadManager,
            () => {
                const head = new HeadManager()
                for (const defaults of this.#headDefaults) head.defaults(defaults)
                return head
            },
            { internal: true },
        )
        const catalogues = new Map<string, Catalogue>()
        const lang = this.path('lang')
        if (existsSync(lang)) {
            for (const file of readdirSync(lang).sort()) {
                if (!file.endsWith('.json')) continue
                try {
                    const catalogue = JSON.parse(readFileSync(join(lang, file), 'utf8')) as unknown
                    if (catalogue === null || typeof catalogue !== 'object' || Array.isArray(catalogue)) throw new Error('not an object')
                    catalogues.set(file.slice(0, -5), catalogue as Catalogue)
                } catch (error) {
                    problem('E_INVALID_TRANSLATIONS', `lang/${file} is not a JSON object of translations (${(error as Error).message}).`)
                }
            }
        }
        container.singleton(Translator, () => new Translator(catalogues), { internal: true })
        container.singleton(MaintenanceMode, () => new MaintenanceMode(this.path('storage', 'framework', 'down')), { internal: true })
        container.singleton(
            SessionManager,
            (app) =>
                new SessionManager({
                    config: config.session,
                    basePath: this.basePath,
                    clock: this.#clock,
                    encrypter: app.resolve(Encrypter),
                    drivers: this.#sessionDrivers,
                    dontFlash: () => this.#exceptions.flashExceptions,
                    database: (name) => {
                        const manager = app.resolve(DatabaseManager)
                        return manager.connection(name ?? manager.defaultName)
                    },
                    redis: () => app.resolve(RedisManager),
                }),
            { internal: true },
        )
        container.singleton(
            MailManager,
            (app) =>
                new MailManager({
                    config: config.mail,
                    drivers: this.#mailTransports,
                    log: (message, values) => app.resolve(LogManager).write('info', message, values),
                    clock: this.#clock,
                    basePath: this.basePath,
                }),
            { internal: true },
        )
        container.singleton(
            SocialiteManager,
            () => new SocialiteManager({ providers: this.#socialiteProviders, config: config.services }),
            {
                internal: true,
            },
        )
        container.singleton(
            NotificationManager,
            () => new NotificationManager({ channels: this.#notificationChannels, models: () => this.#models, clock: this.#clock }),
            { internal: true },
        )
        container.singleton(
            FeatureManager,
            (app) =>
                new FeatureManager({
                    config: config.feature,
                    clock: this.#clock,
                    drivers: this.#featureStores,
                    database: (name) => {
                        const manager = app.resolve(DatabaseManager)
                        return manager.connection(name ?? manager.defaultName)
                    },
                }),
            { internal: true },
        )
        container.singleton(
            BroadcastManager,
            (app) =>
                new BroadcastManager({
                    config: config.broadcasting,
                    drivers: this.#broadcastDrivers,
                    log: (level, message, values) => app.resolve(LogManager).write(level, message, values),
                    clock: this.#clock,
                    jobs: () => app.resolve(JobDispatcher),
                    database: () => app.resolve(DatabaseManager).connection(),
                    environment: config.app.environment,
                }),
            { internal: true },
        )
        container.singleton(EventBroadcaster, (app) => app.resolve(BroadcastManager), { internal: true })
        container.singleton(HttpClientManager, () => new HttpClientManager(), { internal: true })
        container.singleton(
            StorageManager,
            () =>
                new StorageManager({
                    config: config.storage,
                    basePath: this.basePath,
                    clock: this.#clock,
                    appUrl: config.app.url,
                    drivers: this.#storageDrivers,
                }),
            { internal: true },
        )
        container.singleton(UploadedFileStore, (app) => new DiskUploadedFileStore(() => app.resolve(StorageManager)), { internal: true })
        container.singleton(
            DatabaseManager,
            () =>
                new DatabaseManager({
                    config: config.database,
                    basePath: this.basePath,
                    debug: config.app.debug,
                    drivers: this.#databaseDrivers,
                }),
            { internal: true },
        )
        container.singleton(
            RedisManager,
            (app) =>
                new RedisManager({
                    config: config.redis,
                    basePath: this.basePath,
                    log: (message, values) => app.resolve(LogManager).write('warning', message, values),
                }),
            { internal: true },
        )
        container.singleton(
            CacheManager,
            (app) =>
                new CacheManager({
                    config: config.cache,
                    basePath: this.basePath,
                    clock: this.#clock,
                    drivers: this.#cacheStores,
                    database: (name) => {
                        const manager = app.resolve(DatabaseManager)
                        return manager.connection(name ?? manager.defaultName)
                    },
                    redis: () => app.resolve(RedisManager),
                    report: (error) => this.report(error),
                }),
            { internal: true },
        )
        container.singleton(
            QueueManager,
            (app) =>
                new QueueManager({
                    config: config.queue,
                    app: this,
                    clock: this.#clock,
                    drivers: this.#queueDrivers,
                    database: (name) => {
                        const manager = app.resolve(DatabaseManager)
                        return manager.connection(name ?? manager.defaultName)
                    },
                    redis: (name) => app.resolve(RedisManager).connection(name, 'The redis queue driver'),
                    encrypter: () => app.resolve(Encrypter),
                    cache: () => this.#stateCache(),
                    version: this.#version(),
                }),
            { internal: true },
        )
        container.singleton(JobDispatcher, (app) => app.resolve(QueueManager), { internal: true })
        container.singleton(
            WorkflowManager,
            (app) =>
                new WorkflowManager({
                    config: config.workflow,
                    app: this,
                    clock: this.#clock,
                    drivers: this.#workflowStores,
                    database: (name) => {
                        const manager = app.resolve(DatabaseManager)
                        return manager.connection(name ?? manager.defaultName)
                    },
                    encrypter: () => app.resolve(Encrypter),
                    queue: () => app.resolve(QueueManager),
                }),
            { internal: true },
        )
        container.singleton(WorkflowStarter, (app) => app.resolve(WorkflowManager), { internal: true })
        container.singleton(
            EventManager,
            (app) =>
                new EventManager({
                    app: this,
                    jobs: () => app.resolve(JobDispatcher),
                    database: () => app.resolve(DatabaseManager).connection(),
                    broadcaster: () => app.resolve(EventBroadcaster),
                }),
            { internal: true },
        )
        container.singleton(EventDispatcher, (app) => app.resolve(EventManager), { internal: true })
        container.singleton(
            Scheduler,
            (app) =>
                new Scheduler({
                    app: this,
                    console: () => this.console,
                    cache: () => this.#stateCache(),
                    basePath: this.basePath,
                    jobRegistered: (job) => app.resolve(QueueManager).jobs().includes(job),
                }),
            { internal: true },
        )
        // The session guard: chosen by the application alone, before any provider registers, so the web group knows
        // whether to read the signed-in user.
        const authRegistry = new AuthRegistry()
        for (const callback of this.#setup.auth) {
            try {
                const result = callback(authRegistry.setup, config) as unknown
                if (result instanceof Promise) {
                    result.catch(() => {})
                    problem('E_ASYNC_SETUP', 'The withAuth() callback returned a promise. Setup is synchronous.')
                }
            } catch (error) {
                problem('E_SETUP_FAILED', `The withAuth() callback failed: ${(error as Error).message}`)
            }
        }
        for (const message of authRegistry.problems) problem('E_AUTH_SETUP', message)
        for (const [name, mailable] of Object.entries(authRegistry.mailables)) {
            if (mailable !== undefined && !isMail(mailable)) {
                problem('E_AUTH_SETUP', `auth.mail(): the ${name} mail is not a mailable. Make it with defineMail() from mimarjs/mail.`)
            }
        }
        container.instance(
            AuthManager,
            new AuthManager({
                guard: authRegistry.guard,
                pages: authRegistry.pages,
                config: config.auth,
                session: config.session,
                clock: this.#clock,
                cache: () => this.#stateCache(),
                appUrl: config.app.url,
                mail: (async (kind: 'reset' | 'verify', user: object, data: object) => {
                    const mailable = (
                        kind === 'reset'
                            ? (authRegistry.mailables.reset ?? ResetPasswordMail)
                            : (authRegistry.mailables.verify ?? VerifyEmailMail)
                    ) as Mail<unknown>
                    await this.resolve(MailManager).send(null, { to: [user as Recipients], cc: [], bcc: [] }, mailable.with(data))
                }) as AuthMailer,
            }),
            { internal: true },
        )
        // APP_URL's host and its subdomains (an address has none), as Laravel's TrustHosts; not in local development and
        // tests, which are reached as localhost, 127.0.0.1 or a test host.
        const checksHost = config.app.environment !== 'local' && config.app.environment !== 'testing'
        let hostCheck: Middleware[] = []
        if (checksHost) {
            const appHost = URL.parse(config.app.url)?.hostname ?? ''
            if (appHost === '')
                throw new MimarError(
                    'E_INVALID_APP_URL',
                    `APP_URL is ${JSON.stringify(config.app.url)}, which is not a URL with a host. Outside local and testing, only requests for APP_URL's host are served: give it a URL such as https://shop.example.`,
                )
            const appHosts = appHost.startsWith('[') || isIP(appHost) !== 0 ? [appHost] : [appHost, `*.${appHost}`]
            try {
                hostCheck = [trustHosts(appHosts)]
            } catch (error) {
                throw new MimarError(
                    'E_INVALID_APP_URL',
                    `APP_URL is ${JSON.stringify(config.app.url)}, and its host ${JSON.stringify(appHost)} cannot be matched against the requests' Host. Outside local and testing, only requests for APP_URL's host are served: give it a host name without a trailing dot (shop.example) or an IP address.`,
                    { cause: error },
                )
            }
        }
        this.#middleware = new MiddlewareConfig({
            global: [securityHeaders(), ...hostCheck, cors(), maintenance({ mode: this.resolve(MaintenanceMode) }), spoofMethod()],
            web: [encryptCookies(), startSession(), csrf(), ...(authRegistry.guard === null ? [] : [startAuth()])],
        })

        // 3. Providers register
        const names = new Map<string, number>()
        const definitions: { value: unknown; source: string }[] = []
        this.#validation = new ValidationRegistry(config.app.locale)
        container.instance(ValidationRegistry, this.#validation, { internal: true })
        const registrar = this.#registrar(definitions)
        container.registering = true
        for (const provider of this.#setup.providers) {
            names.set(provider.name, (names.get(provider.name) ?? 0) + 1)
            if (!provider.register) continue
            container.provider = provider.name
            this.#registeringProvider = provider.name
            try {
                const result = provider.register(registrar) as unknown
                if (result instanceof Promise) {
                    result.catch(() => {})
                    problem(
                        'E_ASYNC_REGISTER',
                        `The "${provider.name}" provider's register() returned a promise. register() is synchronous; do async work in boot().`,
                    )
                }
            } catch (error) {
                problem('E_PROVIDER_FAILED', `The "${provider.name}" provider failed in register(): ${(error as Error).message}`)
            }
        }
        container.provider = null
        this.#registeringProvider = null
        try {
            this.#overrides.register?.(registrar)
        } catch (error) {
            problem('E_PROVIDER_FAILED', `The overrides' register() failed: ${(error as Error).message}`)
        }
        container.registering = false
        for (const [name, count] of names) {
            if (count > 1) problem('E_DUPLICATE_PROVIDER', `${count} providers are named "${name}". Each provider needs a unique name.`)
        }

        // 4. Discovery
        const discovered: { value: unknown; source: string }[] = [...definitions]
        for (const key of [
            'commands',
            'jobs',
            'events',
            'listeners',
            'workflows',
            'features',
            'seeders',
            'factories',
            'schedule',
        ] as const) {
            const folder = this.#setup.discovery[key]
            if (folder === false) continue
            try {
                discovered.push(...(await this.#discover(folder)))
            } catch (error) {
                const where = folder.endsWith('.ts') ? folder : `A file in ${folder}/`
                problem('E_DISCOVERY_FAILED', `${where} could not be loaded: ${(error as Error).message}`)
            }
        }
        // Inputs: every input a handler can validate says who may send it. One without .authorize(...) cannot be validated,
        // and boot says so rather than the first request that reaches it.
        for (const key of ['handlers', 'inputs'] as const) {
            const folder = this.#setup.discovery[key]
            if (folder === false) continue
            try {
                for (const { value, source } of await this.#discover(folder)) {
                    if (!isUnauthorizedInput(value)) continue
                    problem(
                        'E_INPUT_NOT_AUTHORIZED',
                        `${source} is an input without .authorize(...), so no handler can validate it. Say who may send it: .authorize(anyone), .authorize(authenticated) or .authorize(() => can(PostPolicy.create)). To share fields between inputs, export the fields ({ title: v.string() … }) and call input() where each is used.`,
                    )
                }
            } catch (error) {
                problem('E_DISCOVERY_FAILED', `A file in ${folder}/ could not be loaded: ${(error as Error).message}`)
            }
        }
        // Mailables: named by their export for messages; a name given with defineMail({ name }) is unique.
        // Each gets the job that sends it when queued: `mail:<name>`, else `mail:<file>#<export>`. One added with
        // app.add() without a name has no file to name it by, so it is sent only at once.
        const mailNames = new Map<string, { mail: Mail<unknown>; source: string }>()
        const queueableMail: { mail: Mail<unknown>; identity: string; source: string }[] = []
        const addMail = (mail: Mail<unknown>, source: string, exportName: string | null, file: string | null) => {
            if (exportName !== null) this.resolve(MailManager).discovered(mail, exportName)
            if (mail.name === null) {
                if (file !== null && exportName !== null) queueableMail.push({ mail, identity: `${file}#${exportName}`, source })
                return
            }
            const earlier = mailNames.get(mail.name)
            if (earlier === undefined) {
                mailNames.set(mail.name, { mail, source })
                queueableMail.push({ mail, identity: mail.name, source })
            } else if (earlier.mail !== mail) {
                problem('E_DUPLICATE_MAIL', `Two mailables are named "${mail.name}":\n  ${earlier.source}\n  ${source}`)
            }
        }
        for (const { value, source } of definitions) {
            if (!isMail(value)) continue
            addMail(value, source, null, null)
            if (value.name !== null) this.#discovered.push({ kind: 'mail', name: value.name, source })
        }
        if (this.#setup.discovery.mail !== false) {
            const folder = this.#setup.discovery.mail
            try {
                for (const { file, exports } of await discoverModules(this.basePath, folder, this.#manifest)) {
                    for (const [name, value] of Object.entries(exports)) {
                        if (!isMail(value)) continue
                        addMail(value, `${file} ${name}`, name, file)
                        this.#discovered.push({ kind: 'mail', name: value.name ?? name, source: `${file} ${name}` })
                    }
                }
            } catch (error) {
                problem('E_DISCOVERY_FAILED', `A file in ${folder}/ could not be loaded: ${(error as Error).message}`)
            }
        }
        // Notifications: named by their export when they have no name; a name given with defineNotification({ name }) is
        // unique. A queued one gets the job that delivers it: `notification:<name>`, else `notification:<file>#<export>`.
        const notificationNames = new Map<string, { notification: AnyNotification; source: string }>()
        const queueableNotifications: { notification: AnyNotification; identity: string; source: string }[] = []
        const addNotification = (notification: AnyNotification, source: string, exportName: string | null, file: string | null) => {
            if (exportName !== null) this.resolve(NotificationManager).discovered(notification, exportName)
            if (notification.name === null) {
                if (file !== null && exportName !== null) {
                    queueableNotifications.push({ notification, identity: `${file}#${exportName}`, source })
                }
                return
            }
            const earlier = notificationNames.get(notification.name)
            if (earlier === undefined) {
                notificationNames.set(notification.name, { notification, source })
                queueableNotifications.push({ notification, identity: notification.name, source })
            } else if (earlier.notification !== notification) {
                problem('E_DUPLICATE_NOTIFICATION', `Two notifications are named "${notification.name}":\n  ${earlier.source}\n  ${source}`)
            }
        }
        for (const { value, source } of definitions) {
            if (!isNotification(value)) continue
            addNotification(value, source, null, null)
            if (value.name !== null) this.#discovered.push({ kind: 'notification', name: value.name, source })
        }
        if (this.#setup.discovery.notifications !== false) {
            const folder = this.#setup.discovery.notifications
            try {
                for (const { file, exports } of await discoverModules(this.basePath, folder, this.#manifest)) {
                    for (const [name, value] of Object.entries(exports)) {
                        if (!isNotification(value)) continue
                        addNotification(value, `${file} ${name}`, name, file)
                        this.#discovered.push({ kind: 'notification', name: value.name ?? name, source: `${file} ${name}` })
                    }
                }
            } catch (error) {
                problem('E_DISCOVERY_FAILED', `A file in ${folder}/ could not be loaded: ${(error as Error).message}`)
            }
        }
        // Features: their names are what values are stored under, so two features cannot share one.
        const featureNames = new Map<string, { feature: AnyFeature; source: string }>()
        const addFeature = (feature: AnyFeature, source: string) => {
            const earlier = featureNames.get(feature.name)
            if (earlier === undefined) {
                featureNames.set(feature.name, { feature, source })
                this.resolve(FeatureManager).define(feature)
            } else if (earlier.feature !== feature) {
                problem('E_DUPLICATE_FEATURE', `Two features are named "${feature.name}":\n  ${earlier.source}\n  ${source}`)
            }
        }
        for (const { value, source } of definitions) {
            if (!isFeature(value)) continue
            addFeature(value, source)
            this.#discovered.push({ kind: 'feature', name: value.name, source })
        }
        if (this.#setup.discovery.features !== false) {
            const folder = this.#setup.discovery.features
            try {
                for (const { file, exports } of await discoverModules(this.basePath, folder, this.#manifest)) {
                    for (const [name, value] of Object.entries(exports)) {
                        if (!isFeature(value)) continue
                        addFeature(value, `${file} ${name}`)
                        this.#discovered.push({ kind: 'feature', name: value.name, source: `${file} ${name}` })
                    }
                }
            } catch (error) {
                problem('E_DISCOVERY_FAILED', `A file in ${folder}/ could not be loaded: ${(error as Error).message}`)
            }
        }
        // Models: every file in the folder declares one, so that the checks see them all.
        const models: FoundModel[] = []
        const addModel = (model: RuntimeModel, source: string) => {
            if (models.some((entry) => entry.model === model)) return
            models.push({ model, source })
            this.#discovered.push({ kind: 'model', name: displayName(model), source })
        }
        for (const { value, source } of definitions) if (isModel(value)) addModel(value, source)
        if (this.#setup.discovery.models !== false) {
            const folder = this.#setup.discovery.models
            try {
                for (const { file, exports } of await discoverModules(this.basePath, folder, this.#manifest)) {
                    const found = Object.values(exports).filter(isModel)
                    if (found.length === 0) {
                        problem(
                            'E_INVALID_MODEL',
                            `${file} exports no model. Each file in ${folder}/ declares one: export class Post extends Model('posts', { … }) {}. Move other code out of ${folder}/.`,
                        )
                    }
                    for (const model of found) addModel(model, file)
                }
            } catch (error) {
                problem('E_DISCOVERY_FAILED', `A file in ${folder}/ could not be loaded: ${(error as Error).message}`)
            }
        }
        for (const message of checkModels(models)) problem('E_INVALID_MODEL', message)
        this.#models = Object.freeze(models.map((entry) => entry.model))
        this.#modelSources = new Map(models.map((entry) => [entry.model, entry.source]))
        // Migrations are only named at boot: a file is imported when it runs, so a broken one cannot stop every command.
        const migrationFolders: { directory: string; own: boolean }[] = []
        if (this.#setup.discovery.migrations !== false)
            migrationFolders.push({ directory: this.path(this.#setup.discovery.migrations), own: true })
        for (const directory of this.#migrationDirectories) migrationFolders.push({ directory, own: false })
        try {
            const found = collectMigrations(migrationFolders, this.basePath)
            this.#migrations = found.sources
            for (const message of found.problems) problem('E_INVALID_MIGRATION', message)
        } catch (error) {
            problem('E_DISCOVERY_FAILED', `The migrations could not be listed: ${(error as Error).message}`)
        }
        try {
            const loaded = await loadErrorPages(this.basePath)
            this.#errorPages = loaded.pages
            for (const message of loaded.problems) problem('E_INVALID_ERROR_PAGE', message)
        } catch (error) {
            problem('E_DISCOVERY_FAILED', `An error page in resources/views/errors/ could not be loaded: ${(error as Error).message}`)
        }
        const seeders: { value: Seeder; source: string }[] = []
        const factories = new FactoryRegistry()
        container.instance(FactoryRegistry, factories, { internal: true })
        const commands: AnyCommand[] = [...builtInCommands]
        const commandSources = new Map<string, string>()
        const jobSources = new Map<string, string>()
        const listeners: { value: AnyListener; source: string }[] = []
        const schedules: { value: ScheduleDefinition; source: string }[] = []
        const registerJob = (value: AnyJob, source: string) => {
            if (this.resolve(QueueManager).register(value) !== null) {
                problem('E_DUPLICATE_JOB', `Two jobs are named "${value.name}":\n  ${jobSources.get(value.name)}\n  ${source}`)
            } else if (!jobSources.has(value.name)) {
                jobSources.set(value.name, source)
                this.#discovered.push({ kind: 'job', name: value.name, source })
            }
        }
        for (const { mail, identity, source } of queueableMail) {
            const job = this.resolve(MailManager).queueable(mail, identity)
            if (job !== null) registerJob(job, source)
        }
        for (const { notification, identity, source } of queueableNotifications) {
            const job = this.resolve(NotificationManager).queueable(notification, identity)
            if (job !== null) registerJob(job, source)
        }
        // The job every broadcast goes through, when broadcasts are not dropped; not a discovery, so not listed with them.
        if (
            BroadcastManager.queues(this.config.broadcasting, this.#broadcastDrivers) &&
            this.resolve(QueueManager).register(broadcastJob) !== null
        ) {
            problem(
                'E_DUPLICATE_JOB',
                `Two jobs are named "${broadcastJob.name}":\n  mimarjs/broadcast\n  ${jobSources.get(broadcastJob.name)}`,
            )
        }
        // The job every workflow advance goes through; not a discovery, so not listed with them.
        if (this.resolve(QueueManager).register(advanceJob) !== null) {
            problem('E_DUPLICATE_JOB', `Two jobs are named "${advanceJob.name}":\n  mimarjs/workflow\n  ${jobSources.get(advanceJob.name)}`)
        }
        // The events runs dispatch when they end, so the application's listeners can listen to them.
        for (const event of runEvents) {
            const duplicate = this.resolve(EventManager).registerEvent(event, 'mimarjs/workflow')
            if (duplicate !== null) problem('E_DUPLICATE_EVENT', duplicate)
        }
        // Workflows: their names are what runs are stored under, so two workflows cannot share one.
        const workflowSources = new Map<string, string>()
        for (const { value, source } of discovered) {
            if (isCommand(value)) {
                const earlier = commandSources.get(value.name)
                if (earlier !== undefined && !earlier.startsWith('app.add')) {
                    problem('E_DUPLICATE_COMMAND', `Two commands are named "${value.name}":\n  ${earlier}\n  ${source}`)
                }
                commandSources.set(value.name, source)
                commands.push(value)
                this.#discovered.push({ kind: 'command', name: value.name, source })
            } else if (isSeeder(value)) {
                const earlier = seeders.find((seeder) => seeder.value.name === value.name)
                if (earlier !== undefined && earlier.value !== value) {
                    problem('E_DUPLICATE_SEEDER', `Two seeders are named "${value.name}":\n  ${earlier.source}\n  ${source}`)
                } else if (earlier === undefined) {
                    seeders.push({ value, source })
                    this.#discovered.push({ kind: 'seeder', name: value.name, source })
                }
            } else if (isRootFactory(value)) {
                const duplicate = factories.add(value, source)
                if (duplicate !== null) problem('E_DUPLICATE_FACTORY', duplicate)
                else this.#discovered.push({ kind: 'factory', name: displayName(value.model), source })
            } else if (isTick(value)) {
                if (this.#ticks.some((tick) => tick.name === value.name))
                    problem('E_DUPLICATE_TICK', `Two ticks are named "${value.name}".`)
                this.#ticks.push(value)
                this.#discovered.push({ kind: 'tick', name: value.name, source })
            } else if (isJob(value)) {
                registerJob(value, source)
            } else if (isWorkflow(value)) {
                if (this.resolve(WorkflowManager).register(value) !== null) {
                    problem(
                        'E_DUPLICATE_WORKFLOW',
                        `Two workflows are named "${value.name}":\n  ${workflowSources.get(value.name)}\n  ${source}`,
                    )
                } else if (!workflowSources.has(value.name)) {
                    workflowSources.set(value.name, source)
                    this.#discovered.push({ kind: 'workflow', name: value.name, source })
                }
            } else if (isEvent(value) && value.model === null) {
                const duplicate = this.resolve(EventManager).registerEvent(value, source)
                if (duplicate !== null) problem('E_DUPLICATE_EVENT', duplicate)
                else this.#discovered.push({ kind: 'event', name: value.name, source })
            } else if (isListener(value)) {
                listeners.push({ value, source })
            } else if (isSchedule(value)) {
                schedules.push({ value, source })
            }
        }
        // Listeners after every event, so that each finds its event whatever the order the files were found in.
        for (const { value, source } of listeners) {
            const result = this.resolve(EventManager).registerListener(value, source)
            if ('problem' in result) {
                problem(result.code, result.problem)
                continue
            }
            this.#discovered.push({ kind: 'listener', name: value.event.name, source })
            if (result.job !== null) registerJob(result.job, source)
        }
        this.#seeders = Object.freeze(seeders.map((seeder) => seeder.value))
        this.#console = new ConsoleKernel(this, commands, frameworkVersion())
        // The schedule after the commands and jobs it runs. Its callback runs in a scope, so it can read configuration.
        if (schedules.length > 0) {
            const scheduler = this.resolve(Scheduler)
            for (const found of this.scope(() => scheduler.load(schedules), 'boot')) problem(found.code, found.problem)
            for (const task of scheduler.tasks()) this.#discovered.push({ kind: 'schedule', name: task.name, source: task.source })
        }

        // 5. The application's setup callbacks: they run after every provider, so they have the last word
        const run = <T>(callbacks: readonly Callback<T>[], subject: T, method: string) => {
            for (const callback of callbacks) {
                try {
                    const result = callback(subject, config) as unknown
                    if (result instanceof Promise) {
                        result.catch(() => {})
                        problem(
                            'E_ASYNC_SETUP',
                            `The ${method}() callback returned a promise. Setup is synchronous; do async work in a provider's boot().`,
                        )
                    }
                } catch (error) {
                    problem('E_SETUP_FAILED', `The ${method}() callback failed: ${(error as Error).message}`)
                }
            }
        }
        run(this.#setup.routing, this.#routing, 'withRouting')
        run(this.#setup.middleware, this.#middleware, 'withMiddleware')
        run(this.#setup.exceptions, this.#exceptions, 'withExceptions')

        // Package assets: each provider's built files, under /vendor/<its name>/.
        const assetFolders = new Map<string, string[]>()
        for (const { provider, directory } of this.#routing.assetFolders) {
            if (provider === null) {
                problem(
                    'E_INVALID_ASSETS',
                    `routing.assets() was called outside a provider's register(). It serves a package's built files under /vendor/<provider name>/; the application's own files go in public/.`,
                )
                continue
            }
            if (!/^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(provider)) {
                problem(
                    'E_INVALID_ASSETS',
                    `The "${provider}" provider serves assets, so its name is part of their links (/vendor/<name>/…). Name it with letters, digits, ".", "-" and "_".`,
                )
                continue
            }
            const folder = isAbsolute(directory) ? directory : this.path(directory)
            if (!existsSync(folder) || !statSync(folder).isDirectory()) {
                problem(
                    'E_ASSETS_NOT_FOUND',
                    `The "${provider}" provider serves assets from ${folder}, which is not a folder. Build the package's assets, or check the folder given to app.routing().assets().`,
                )
                continue
            }
            assetFolders.set(provider, [...(assetFolders.get(provider) ?? []), folder])
        }
        const publicFolder = this.path('public')
        container.instance(
            VendorAssets,
            new VendorAssets({
                folders: assetFolders,
                publicDirectory: existsSync(publicFolder) ? publicFolder : null,
                assetUrl: config.app.assetUrl,
                watch: config.app.debug,
            }),
            { internal: true },
        )

        // Channel authorization: the channels files register their patterns, and POST /broadcasting/auth answers
        // subscriptions in the web group.
        if (this.#routing.channelFiles.length > 0) {
            const registry = this.resolve(BroadcastManager).channels
            for (const file of this.#routing.channelFiles) {
                try {
                    file(registry)
                } catch (error) {
                    problem('E_CHANNELS_FAILED', `A channels file failed: ${(error as Error).message}`)
                }
            }
            this.#routing.web((route) => {
                route.post('/broadcasting/auth', broadcastingAuth)
            })
        }
        // Signed resume and webhook URLs: outside the middleware groups, since emails and other services request them.
        if (this.resolve(WorkflowManager).workflows().length > 0) {
            this.#routing.routes((route) => {
                route.match(['GET', 'POST'], resumePath, resumeRequest)
            })
        }

        // 6. Startup checks: everything that can be verified without I/O, all problems together
        try {
            const { definitions: routes, fallback } = this.#routing.collect()
            this.#routes = new RouteTable(routes, fallback, config.app.url)
            container.instance(RouteTable, this.#routes, { internal: true })
            for (const item of this.#routes.problems()) problems.push(item)
            for (const [page, handler] of Object.entries(authRegistry.pages ?? {})) {
                if (handler === undefined) continue
                try {
                    this.#routes.routeOf(handler, 'auth.pages()')
                } catch {
                    problem(
                        'E_AUTH_SETUP',
                        `auth.pages(): the ${page} page (${handler.name || 'an anonymous handler'}) is not registered on any route. Add a GET route for it.`,
                    )
                }
            }
        } catch (error) {
            problem('E_ROUTES_FAILED', `A route file failed: ${(error as Error).message}`)
        }
        for (const message of this.resolve(LogManager).problems()) problem('E_LOG_CHANNEL', message)
        if (!SessionManager.knows(config.session.driver, this.#sessionDrivers)) {
            problem(
                'E_UNKNOWN_DRIVER',
                `SESSION_DRIVER is "${config.session.driver}", which is not a session driver. Use cookie, database, file, memory or redis, or register one with app.session().extend().`,
            )
        }
        if (!MailManager.knows(config.mail.mailer, config.mail, this.#mailTransports)) {
            problem(
                'E_UNKNOWN_MAILER',
                `MAIL_MAILER is "${config.mail.mailer}", which is not a mailer. Use one of: ${formatList(Object.keys(config.mail.mailers))}, or register a transport with app.mail().extend().`,
            )
        } else {
            for (const found of MailManager.problems(config.mail.mailer, config.mail, this.#mailTransports, this.basePath)) {
                problem('E_MAIL_CONFIG', found)
            }
        }
        for (const [variable, value] of [
            ['MAIL_FROM_ADDRESS', config.mail.from.address],
            ['MAIL_ALWAYS_TO', config.mail.alwaysTo],
        ] as const) {
            if (value === null) continue
            try {
                checkAddress(value, variable)
            } catch (error) {
                problem('E_MAIL_CONFIG', (error as Error).message)
            }
        }
        for (const message of this.resolve(DatabaseManager).problems()) problem('E_DATABASE_CONFIG', message)
        const sessionConnection = config.session.connection
        if (
            config.session.driver === 'database' &&
            sessionConnection !== null &&
            !this.resolve(DatabaseManager).names().includes(sessionConnection)
        ) {
            problem(
                'E_DATABASE_CONFIG',
                `SESSION_CONNECTION is "${sessionConnection}", which is not a database connection. Use one of: ${this.resolve(DatabaseManager).names().join(', ')}.`,
            )
        }
        if (config.session.driver === 'redis' && !this.#sessionDrivers.has('redis')) {
            if (!this.resolve(RedisManager).installed()) {
                problem(
                    'E_MISSING_DRIVER_PACKAGE',
                    'SESSION_DRIVER is "redis", which needs the "redis" package. Install it: npm install redis',
                    {
                        fix: 'npm install redis',
                    },
                )
            }
            const names = Object.keys(config.redis.connections).join(', ')
            if (config.redis.connections[sessionConnection ?? 'default'] === undefined) {
                problem(
                    'E_UNKNOWN_REDIS_CONNECTION',
                    sessionConnection === null
                        ? `The redis session driver uses the Redis connection "default", which is not configured. Set SESSION_CONNECTION to one of: ${names}.`
                        : `SESSION_CONNECTION is "${sessionConnection}", which is not a Redis connection. Use one of: ${names}.`,
                )
            }
        }
        const disks = Object.keys(config.storage.disks).sort()
        if (config.storage.disks[config.storage.default] === undefined) {
            problem(
                'E_UNKNOWN_DISK',
                `FILESYSTEM_DISK is "${config.storage.default}", which is not a disk. Use one of: ${disks.join(', ')}, or add one in config/storage.ts.`,
            )
        }
        for (const [name, disk] of Object.entries(config.storage.disks)) {
            if (!StorageManager.knows(disk.driver, this.#storageDrivers)) {
                problem(
                    'E_UNKNOWN_DRIVER',
                    `The ${name} disk uses the driver "${disk.driver}", which is not a storage driver. Use ${StorageManager.builtInDrivers.join(' or ')}, or register one with app.storage().extend().`,
                )
            } else if (disk.driver === 's3' && !this.#storageDrivers.has('s3') && name === config.storage.default) {
                const message = S3Disk.problem(name, disk)
                if (message !== null) problem('E_STORAGE_CONFIG', message)
            }
        }
        if (!BroadcastManager.knows(config.broadcasting.connection, config.broadcasting, this.#broadcastDrivers)) {
            const connection = config.broadcasting.connections[config.broadcasting.connection]
            problem(
                'E_UNKNOWN_DRIVER',
                connection === undefined
                    ? `BROADCAST_CONNECTION is "${config.broadcasting.connection}", which is not a broadcast connection. Use ${Object.keys(config.broadcasting.connections).join(', ')}.`
                    : `The broadcast connection "${config.broadcasting.connection}" uses the driver "${connection.driver}", which is not a broadcast driver. Use ${BroadcastManager.builtInDrivers.join(', ')}, or register one with app.broadcast().extend().`,
            )
        } else {
            for (const found of BroadcastManager.problems(config.broadcasting, this.#broadcastDrivers)) problem('E_BROADCAST_CONFIG', found)
        }
        if (!FeatureManager.knows(config.feature.store, this.#featureStores)) {
            problem(
                'E_UNKNOWN_DRIVER',
                `FEATURE_STORE is "${config.feature.store}", which is not a feature store. Use ${FeatureManager.builtInStores.join(' or ')}, or register one with app.feature().extend().`,
            )
        }
        if (!WorkflowManager.knows(config.workflow.store, this.#workflowStores)) {
            problem(
                'E_UNKNOWN_DRIVER',
                `WORKFLOW_STORE is "${config.workflow.store}", which is not a workflow store. Use ${WorkflowManager.builtInStores.join(' or ')}, or register one with app.workflow().extend().`,
            )
        }
        const workflowConnection = config.workflow.connection
        if (workflowConnection !== null && !this.resolve(DatabaseManager).names().includes(workflowConnection)) {
            problem(
                'E_DATABASE_CONFIG',
                `DB_WORKFLOW_CONNECTION is "${workflowConnection}", which is not a database connection. Use one of: ${this.resolve(DatabaseManager).names().join(', ')}.`,
            )
        }
        const featureConnection = config.feature.connection
        if (featureConnection !== null && !this.resolve(DatabaseManager).names().includes(featureConnection)) {
            problem(
                'E_DATABASE_CONFIG',
                `DB_FEATURE_CONNECTION is "${featureConnection}", which is not a database connection. Use one of: ${this.resolve(DatabaseManager).names().join(', ')}.`,
            )
        }
        if (!CacheManager.knows(config.cache.store, this.#cacheStores)) {
            problem(
                'E_UNKNOWN_DRIVER',
                `CACHE_STORE is "${config.cache.store}", which is not a cache store. Use ${CacheManager.builtInStores.join(', ')}, or register one with app.cache().extend().`,
            )
        }
        if (config.cache.store === 'redis' && !this.#cacheStores.has('redis') && !this.resolve(RedisManager).installed()) {
            problem('E_MISSING_DRIVER_PACKAGE', 'CACHE_STORE is "redis", which needs the "redis" package. Install it: npm install redis', {
                fix: 'npm install redis',
            })
        }
        const cacheConnection = config.cache.connection
        if (cacheConnection !== null && !this.resolve(DatabaseManager).names().includes(cacheConnection)) {
            problem(
                'E_DATABASE_CONFIG',
                `CACHE_CONNECTION is "${cacheConnection}", which is not a database connection. Use one of: ${this.resolve(DatabaseManager).names().join(', ')}.`,
            )
        }
        if (config.cache.store === 'redis' && config.redis.connections[config.cache.redisConnection] === undefined) {
            problem(
                'E_UNKNOWN_REDIS_CONNECTION',
                `The redis cache store uses the Redis connection "${config.cache.redisConnection}", which is not configured. Use one of: ${Object.keys(config.redis.connections).join(', ')}.`,
            )
        }
        for (const message of this.#queueProblems()) problem(message.code, message.message)
        if (!config.app.key)
            problem('E_MISSING_APP_KEY', 'APP_KEY is missing. Generate one with: npx mimar key:generate', { fix: 'npx mimar key:generate' })
        else {
            try {
                Encrypter.fromConfig(config.app)
            } catch (error) {
                problem('E_INVALID_APP_KEY', (error as Error).message)
            }
        }
        if (problems.length > 0) {
            if (!lenient) throw new StartupError(problems)
            this.#problems = problems
        }
        // A workflow run on a connection that runs jobs as they are sent cannot wait for a later time: it pauses at its
        // first sleep, wait timeout or step retry until something advances it. Tests advance runs themselves.
        if (this.environment !== 'testing') {
            const queueConfig = config.queue
            const paused = this.resolve(WorkflowManager)
                .workflows()
                .filter((workflow) => queueConfig.connections[workflow.connection ?? queueConfig.default]?.driver === 'sync')
                .map((workflow) => workflow.name)
            if (paused.length > 0) {
                this.resolve(LogManager).write(
                    'warning',
                    `The workflows ${paused.join(', ')} run their advances on a sync queue connection, which cannot delay a job: a run pauses at its first sleep, wait with a timeout or step retry until something advances it. Use a queue connection that delays jobs, such as database or redis.`,
                )
            }
        }

        // 7. Managers are built on first use. 8. Providers boot, in a boot scope.
        const failures: StartupProblem[] = []
        for (const provider of this.#setup.providers) {
            if (!provider.boot) continue
            const handle = openScope(this, 'boot')
            try {
                await handle.run(() => provider.boot!(this))
            } catch (error) {
                failures.push({
                    code: 'E_PROVIDER_FAILED',
                    message: `The "${provider.name}" provider failed in boot(): ${(error as Error).message}`,
                })
            } finally {
                await handle.finish()
            }
        }
        if (failures.length > 0) throw new StartupError(failures)

        // 9. Tracing starts: the work of every later unit of work is traced.
        this.#startTracing()
    }

    #registrar(definitions: { value: unknown; source: string }[]): Registrar {
        const container = this.#container
        return {
            singleton: (key, factory) => container.singleton(key, factory),
            bind: (key, factory) => container.bind(key, factory),
            instance: (key, value) => container.instance(key, value),
            config: this.config,
            routing: () => this.#routing,
            middleware: () => this.#middleware,
            exceptions: () => this.#exceptions,
            add: (...items) => {
                // Named after the provider, so that two packages adding the same name are told apart in the message.
                const provider = this.#registeringProvider
                const source = provider === null ? 'app.add()' : `app.add() in the "${provider}" provider`
                for (const value of items) definitions.push({ value, source })
            },
            log: () => ({ extend: (name, factory) => void this.#logChannels.set(name, factory) }),
            session: () => ({ extend: (name, factory) => void this.#sessionDrivers.set(name, factory) }),
            mail: () => ({ extend: (name, factory) => void this.#mailTransports.set(name, factory) }),
            notification: () => ({ extend: (name, factory) => void this.#notificationChannels.set(name, factory) }),
            feature: () => ({ extend: (name, factory) => void this.#featureStores.set(name, factory) }),
            workflow: () => ({ extend: (name, factory) => void this.#workflowStores.set(name, factory) }),
            broadcast: () => ({ extend: (name, factory) => void this.#broadcastDrivers.set(name, factory) }),
            cache: () => ({ extend: (name, factory) => void this.#cacheStores.set(name, factory) }),
            storage: () => ({ extend: (name, factory) => void this.#storageDrivers.set(name, factory) }),
            queue: () => ({ extend: (name, factory) => void this.#queueDrivers.set(name, factory) }),
            db: () => ({ extend: (name, factory) => void this.#databaseDrivers.set(name, factory) }),
            socialite: () => ({ extend: (name, factory) => void this.#socialiteProviders.set(name, factory) }),
            head: () => ({ defaults: (data) => void this.#headDefaults.push(data) }),
            validation: () => this.#validation,
            migrations: () => ({
                add: (directory) => {
                    const path = directory instanceof URL ? fileURLToPath(directory) : directory
                    this.#migrationDirectories.push(isAbsolute(path) ? path : this.path(path))
                },
            }),
            about: (section, values) => {
                if (typeof section !== 'string' || section.trim() === '' || aboutReservedKeys.includes(camel(section))) {
                    throw new MimarError(
                        'E_INVALID_ABOUT_SECTION',
                        `app.about() needs a section name of its own, not one of ${formatList(aboutReservedKeys.map((key) => `"${key}"`))}: app.about('Billing', { gateway: 'stripe' }).`,
                    )
                }
                this.#about.push({ section, values })
            },
            optimizes: (commands) => {
                const { optimize, clear, key } = commands ?? {}
                if (
                    (optimize === undefined && clear === undefined) ||
                    (key !== undefined && (typeof key !== 'string' || key.trim() === ''))
                ) {
                    throw new MimarError(
                        'E_INVALID_OPTIMIZE',
                        "app.optimizes() needs a command to run on optimize, on optimize:clear, or both: app.optimizes({ optimize: 'icons:cache', clear: 'icons:clear' }).",
                    )
                }
                const name = key ?? this.#registeringProvider ?? 'application'
                const task: OptimizeTask = { key: name, optimize: optimize ?? null, clear: clear ?? null }
                const index = this.#optimizes.findIndex((existing) => existing.key === name)
                if (index === -1) this.#optimizes.push(task)
                else this.#optimizes[index] = task
            },
            tracing: () => {
                const tracing: TracingRegistrar = {
                    processor: (processor) => {
                        this.#spanProcessors.push(processor)
                        return tracing
                    },
                    withoutExporter: () => {
                        this.#exporter = false
                        return tracing
                    },
                }
                return tracing
            },
        }
    }

    /**
     * The application's tracer, once every provider has booted: it exports to OTEL_EXPORTER_OTLP_ENDPOINT and hands
     * spans to the processors providers added. Without either, or with OTEL_SDK_DISABLED, nothing is traced.
     */
    #startTracing(): void {
        const config = this.config.tracing
        if (config.disabled) return
        const processors: SpanProcessor[] = []
        if (this.#exporter && config.endpoint !== null) {
            processors.push(
                new OtlpExporter({
                    endpoint: config.endpoint,
                    headers: config.headers,
                    resource: {
                        ...config.resource,
                        'service.name': config.serviceName,
                        'deployment.environment.name': config.resource['deployment.environment.name'] ?? this.environment,
                        'telemetry.sdk.name': 'mimarjs',
                        'telemetry.sdk.language': 'nodejs',
                        'telemetry.sdk.version': frameworkVersion(),
                    },
                    scope: { name: 'mimarjs', version: frameworkVersion() },
                    delay: config.delay,
                    maxQueue: config.maxQueue,
                    maxBatch: config.maxBatch,
                    timeout: config.timeout,
                    warn: (message, context) => this.resolve(LogManager).write('warning', message, context),
                }),
            )
        }
        processors.push(...this.#spanProcessors)
        if (processors.length === 0) return
        const tracer = new Tracer({
            app: this,
            processors,
            sampler: config.sampler,
            ratio: config.ratio,
            report: (error) => this.report(error, { during: 'tracing' }),
        })
        // Closed with the other services, which sends the spans that are waiting.
        this.#container.instance(Tracer, tracer.listen(), { internal: true })
    }

    /** The queue configuration's problems: unknown connections and drivers, and a retry-after too short for a job. */
    #queueProblems(): StartupProblem[] {
        const problems: StartupProblem[] = []
        const config = this.config.queue
        const connections = Object.keys(config.connections)
        const databases = this.resolve(DatabaseManager).names()
        if (config.connections[config.default] === undefined) {
            problems.push({
                code: 'E_UNKNOWN_QUEUE_CONNECTION',
                message: `QUEUE_CONNECTION is "${config.default}", which is not a queue connection. Use one of: ${connections.join(', ')}.`,
            })
        }
        for (const [name, connection] of Object.entries(config.connections)) {
            if (!QueueManager.knows(connection.driver, this.#queueDrivers)) {
                problems.push({
                    code: 'E_UNKNOWN_DRIVER',
                    message: `The queue connection "${name}" uses the driver "${connection.driver}", which is not a queue driver. Use ${QueueManager.builtInDrivers.join(', ')}, or register one with app.queue().extend().`,
                })
            }
            if (connection.driver === 'database' && connection.connection != null && !databases.includes(connection.connection)) {
                problems.push({
                    code: 'E_DATABASE_CONFIG',
                    message: `The queue connection "${name}" uses the database connection "${connection.connection}" (DB_QUEUE_CONNECTION), which is not configured. Use one of: ${databases.join(', ')}.`,
                })
            }
        }
        // The connections jobs go to: QUEUE_CONNECTION and those a job names. A configured one nobody uses is not checked.
        const used = new Set([
            config.default,
            ...this.resolve(QueueManager)
                .jobs()
                .map((job) => job.connection ?? config.default),
        ])
        for (const name of used) {
            const connection = config.connections[name]
            if (connection === undefined || this.#queueDrivers.has(connection.driver)) continue
            if (connection.driver === 'redis') {
                const redisName = connection.connection ?? 'default'
                if (!this.resolve(RedisManager).installed()) {
                    problems.push({
                        code: 'E_MISSING_DRIVER_PACKAGE',
                        message: `The queue connection "${name}" uses Redis, which needs the "redis" package. Install it: npm install redis`,
                        fix: 'npm install redis',
                    })
                } else if (this.config.redis.connections[redisName] === undefined) {
                    problems.push({
                        code: 'E_QUEUE_CONFIG',
                        message: `The queue connection "${name}" uses the Redis connection "${redisName}" (REDIS_QUEUE_CONNECTION), which is not configured. Use one of: ${Object.keys(this.config.redis.connections).join(', ')}.`,
                    })
                }
            } else if (connection.driver === 'sqs') {
                const problem = SqsQueueDriver.problem(name, connection)
                if (problem !== null) problems.push({ code: 'E_QUEUE_CONFIG', message: problem })
            }
        }
        if (config.failed.connection !== null && !databases.includes(config.failed.connection)) {
            problems.push({
                code: 'E_DATABASE_CONFIG',
                message: `Failed jobs are recorded on the database connection "${config.failed.connection}", which is not configured. Use one of: ${databases.join(', ')}.`,
            })
        }
        // A job that may run longer than QUEUE_RETRY_AFTER would be taken for lost and run twice.
        const retryAfter = milliseconds(config.retryAfter)
        const grace = milliseconds(config.timeoutGrace)
        for (const job of this.resolve(QueueManager).jobs()) {
            const connection = config.connections[job.connection ?? config.default]
            if (connection === undefined || connection.driver === 'sync' || connection.driver === 'null') continue
            // A workflow advance holds its run's lease while it runs, so a second delivery finds it taken and stops.
            if (job.name === advanceJob.name) continue
            if (job.timeout + grace < retryAfter) continue
            problems.push({
                code: 'E_QUEUE_RETRY_AFTER',
                message: `The job "${job.name}" may run for ${humanize(`${job.timeout}ms`, { exact: true })} (its timeout) plus ${humanize(`${grace}ms`, { exact: true })} (QUEUE_TIMEOUT_GRACE), but QUEUE_RETRY_AFTER is ${humanize(`${retryAfter}ms`, { exact: true })}: a worker would take it for lost while it runs and start it again. Set QUEUE_RETRY_AFTER above ${humanize(`${job.timeout + grace}ms`, { exact: true })}, or lower the job's timeout.`,
            })
        }
        return problems
    }

    async #discover(folder: string) {
        return discover(this.basePath, folder, this.#manifest)
    }

    /** The HTTP kernel, built on first use. */
    get http(): HttpKernel {
        if (this.#http !== null) return this.#http
        const config = this.config
        const publicDirectory = this.path('public')
        // The web stack's Inertia middleware, for an error on a URL that no route matched.
        const inertiaOptions =
            this.#middleware.web
                .list()
                .map(inertiaOptionsOf)
                .find((options) => options !== undefined) ?? null
        this.#http = new HttpKernel({
            app: this,
            matcher: this.routes,
            middleware: { global: this.#middleware.global.list(), web: this.#middleware.web.list(), api: this.#middleware.api.list() },
            errors: {
                // The application's renderers first; then an Inertia request's error page, or the 419 back with a message.
                render: async (error, request) =>
                    (await this.#exceptions.renderFor(error, request)) ??
                    (await this.resolve(Inertia).renderError(error, request, inertiaOptions)),
                report: (error, information) => this.report(error, information),
                debug: config.app.debug,
                page: async (status, message, error, request) => {
                    if (config.app.debug && status >= 500) {
                        let values: Record<string, unknown> = {}
                        try {
                            values = context.all()
                        } catch {}
                        return html(
                            await debugPage(error, request, status, {
                                basePath: this.basePath,
                                redact: config.log.redact,
                                context: values,
                            }),
                        )
                    }
                    const view = pageFor(this.#errorPages, status)
                    return view === undefined ? null : html(view({ status, title: statusText(status), message }))
                },
            },
            trustedProxies: config.server.trustedProxies,
            appUrl: config.app.url,
            health: this.#routing.healthRoute,
            publicDirectory: existsSync(publicDirectory) ? publicDirectory : null,
            files: async (request, path) =>
                this.resolve(VendorAssets).serve(request, path) ?? (await this.resolve(StorageManager).serve(request, path)),
            log: this.resolve(LogManager),
        })
        return this.#http
    }

    /** Handles a web-standard Request: to embed the application in another server or runtime, and for tests. */
    async fetch(request: Request): Promise<Response> {
        await this.boot()
        return this.http.fetch(request)
    }

    /** A Node request listener, for an existing node:http server. Boot the application first. */
    get listener(): (request: IncomingMessage, response: ServerResponse) => void {
        if (!this.#booted) this.#needsBoot('listener')
        return this.http.listener
    }

    /** Runs a console command in this application and captures its output. */
    async command(
        line: string | readonly string[] | AnyCommand,
        args: readonly string[] = [],
        options: Pick<RunOptions, 'answers'> = {},
    ): Promise<CommandResult> {
        await this.boot()
        const argv =
            typeof line === 'string'
                ? [...(line.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((part) => part.replace(/^(["'])(.*)\1$/, '$2')), ...args]
                : Array.isArray(line)
                  ? [...line]
                  : [(line as AnyCommand).name, ...args]
        let output = ''
        let errorOutput = ''
        const exitCode = await this.console.run(argv, {
            stdout: (text) => {
                output += text
            },
            stderr: (text) => {
                errorOutput += text
            },
            interactive: false,
            colors: false,
            environment: this.environment,
            ...(options.answers !== undefined ? { answers: options.answers } : {}),
        })
        return new CommandResult(argv.join(' '), exitCode, output, errorOutput)
    }

    /** Serves HTTP until `signal` aborts (a SIGTERM or SIGINT in `run()`), then stops gracefully. */
    async serve(options: { host?: string; port?: number; signal?: AbortSignal; onListening?: (url: string) => void } = {}): Promise<void> {
        await this.boot()
        await this.#checkSessionTable()
        this.#host = { kind: 'server' }
        const config = this.config
        const server = new HttpServer(this.http, {
            host: options.host ?? config.server.host,
            port: options.port ?? config.server.port,
            shutdownTimeoutMs: milliseconds(config.server.shutdownTimeout),
        })
        const address = await server.listen()
        this.#ticker = new TickRunner(this, this.#ticks, 'server')
        this.#ticker.start()
        options.onListening?.(`http://${address.address.includes(':') ? `[${address.address}]` : address.address}:${address.port}`)
        await new Promise<void>((resolve) => {
            if (options.signal?.aborted) resolve()
            else options.signal?.addEventListener('abort', () => resolve(), { once: true })
        })
        await server.stop()
        await this.#ticker.stop()
        this.#ticker = null
    }

    /** Whether a route runs startSession(): through the global or web middleware, or its own. */
    #routesUseSessions(): boolean {
        const global = this.#middleware.global.list()
        const web = this.#middleware.web.list()
        const runs = (route: ResolvedRoute) =>
            [...global, ...(route.group === 'web' ? web : []), ...route.middleware].some(
                (item) => isMiddleware(item, startSession) && !route.without.some((target) => isMiddleware(item, target)),
            )
        const fallback = this.routes.fallback()
        return this.routes.all().some(runs) || (fallback !== null && runs(fallback))
    }

    /**
     * Before the server listens: with SESSION_DRIVER=database and a route that uses the session, a sessions table the
     * database says does not exist stops it, rather than every such request failing. A database that cannot be reached
     * is left to the requests and the health route, as is one that does not answer within a few seconds.
     */
    async #checkSessionTable(): Promise<void> {
        const { session } = this.config
        if (session.driver !== 'database' || this.#sessionDrivers.has('database') || !this.#routesUseSessions()) return
        const store = this.resolve(SessionManager).store()
        if (!(store instanceof DatabaseSessionStore)) return
        let timer: ReturnType<typeof setTimeout> | undefined
        const exists = await Promise.race([
            this.scope(() => store.tableExists()),
            new Promise<null>((resolve) => {
                timer = setTimeout(() => resolve(null), sessionTableCheckTimeout)
            }),
        ])
        clearTimeout(timer)
        if (exists !== false) return
        const connection = session.connection ?? this.resolve(DatabaseManager).defaultName
        throw new StartupError([
            {
                code: 'E_NO_SESSION_TABLE',
                message: `SESSION_DRIVER is database, and the table "${session.table}" does not exist on the database connection "${connection}". Make it with a migration that calls await session.createTable() (session from mimarjs/session), then run npx mimar migrate; or keep sessions elsewhere: SESSION_DRIVER=file.`,
            },
        ])
    }

    /**
     * Runs the scheduled tasks due at `at` (default now), as `schedule:run` would at that minute, and gives the names
     * of those that ran or failed: `await app.runSchedule('2026-12-25T08:00:00+01:00')`. Tasks that repeat within the
     * minute run once, if `at` falls on their second. A failure is reported, not thrown.
     */
    async runSchedule(at?: string | Temporal.Instant | Temporal.ZonedDateTime): Promise<string[]> {
        await this.boot()
        let instant: Temporal.Instant
        if (at === undefined) instant = this.#clock.now()
        else if (at instanceof Temporal.ZonedDateTime) instant = at.toInstant()
        else if (at instanceof Temporal.Instant) instant = at
        else {
            try {
                instant = Temporal.Instant.from(at)
            } catch {
                throw new MimarError(
                    'E_INVALID_DATE',
                    `app.runSchedule() was given "${String(at)}", which is not an instant. Give one with its offset, such as '2026-12-25T08:00:00+01:00' or '2026-12-25T07:00:00Z'.`,
                )
            }
        }
        const outcomes = await this.resolve(Scheduler).runDue(instant)
        return outcomes.filter((outcome) => outcome.status !== 'skipped').map((outcome) => outcome.name)
    }

    /**
     * Works the queue until `signal` aborts (a SIGTERM or SIGINT in `run()`), `queue:restart`, or a limit in `options`,
     * running the worker ticks alongside. The worker of `queue:work`.
     */
    async work(options: WorkerOptions = {}): Promise<WorkerResult> {
        await this.boot()
        const worker = new QueueWorker(this.resolve(QueueManager), {
            ...options,
            shutdownTimeout: options.shutdownTimeout ?? milliseconds(this.config.server.shutdownTimeout),
        })
        this.#host = { kind: 'worker', connection: worker.connection, queues: worker.queues }
        const ticker = new TickRunner(this, this.#ticks, 'worker')
        this.#ticker = ticker
        ticker.start()
        try {
            return await worker.run()
        } finally {
            await ticker.stop()
            if (this.#ticker === ticker) this.#ticker = null
        }
    }

    /** Boots, then serves HTTP (no arguments, or `serve`) or runs the command in `argv`. Sets `process.exitCode`. */
    async run(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
        const args = [...argv]
        const envFlag = args.findIndex((arg) => arg === '--env' || arg.startsWith('--env='))
        let target: Application = this
        if (envFlag !== -1) {
            const value = args[envFlag]!.includes('=') ? args[envFlag]!.slice('--env='.length) : args[envFlag + 1]
            args.splice(envFlag, args[envFlag]!.includes('=') ? 1 : 2)
            target = this.fresh({ env: { APP_ENV: value } })
        }
        const commandLine = args.length === 0 ? ['serve'] : args
        const name = commandLine.find((arg) => !arg.startsWith('-')) ?? 'list'
        try {
            await target.boot({ lenient: lenientCommands.includes(name) || commandLine.includes('--help') || commandLine.includes('-h') })
        } catch (error) {
            process.stderr.write(`${error instanceof StartupError ? error.message : String((error as Error)?.stack ?? error)}\n`)
            process.exitCode = 1
            return
        }
        for (const item of target.startupProblems) process.stderr.write(`Warning: ${item.message}\n`)
        if (name === 'serve') target.#host = { kind: 'server' }
        else target.#host = { kind: 'command', name }
        const stop = new AbortController()
        const onSignal = () => stop.abort(new MimarError('E_INTERRUPTED', 'The process was asked to stop.'))
        process.once('SIGINT', onSignal)
        process.once('SIGTERM', onSignal)
        // `mimar dev` stops the processes it starts by closing their IPC channel, the same way on every platform, and a
        // process whose `mimar dev` has gone sees the channel close too.
        const supervised = processEnvironment().MIMAR_DEV === '1' && process.channel !== undefined && !cluster.isWorker
        if (supervised) {
            process.channel?.unref()
            if (process.connected) process.once('disconnect', onSignal)
            else onSignal()
        }
        // A worker of `serve --workers` stops when its primary asks, by message, which works on every platform.
        const onMessage = (message: unknown) => {
            if (message === stopMessage) onSignal()
        }
        if (cluster.isWorker) process.on('message', onMessage)
        try {
            process.exitCode = await target.console.run(commandLine, { environment: target.environment, signal: stop.signal })
        } finally {
            process.off('SIGINT', onSignal)
            process.off('SIGTERM', onSignal)
            process.off('disconnect', onSignal)
            process.off('message', onMessage)
            await target.close()
            // the cluster's channel would keep the worker running
            if (cluster.isWorker) cluster.worker?.disconnect()
        }
    }

    /** Stops ticks and closes every service (database pools, log files), newest first. */
    async close(): Promise<void> {
        await this.#ticker?.stop()
        this.#ticker = null
        await this.#container.close()
    }
}

export type { Env }
