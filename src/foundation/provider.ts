// Service providers: what an application, a package or a framework subsystem registers.
import type { BroadcastDriverFactory } from '../broadcast/index.ts'
import type { CacheStoreFactory } from '../cache/index.ts'
import type { Config, ConfigSection } from '../config/index.ts'
import type { Container } from '../container/index.ts'
import type { DriverFactory as DatabaseDriverFactory } from '../db/index.ts'
import type { Env } from '../env/index.ts'
import type { FeatureStoreFactory } from '../feature/index.ts'
import { MimarError } from '../errors/index.ts'
import type { MiddlewareConfig } from '../http/index.ts'
import type { LogChannelFactory } from '../log/index.ts'
import type { MailTransportFactory } from '../mail/index.ts'
import type { NotificationChannelFactory } from '../notification/index.ts'
import type { QueueDriverFactory } from '../queue/index.ts'
import type { Routing } from '../routing/index.ts'
import type { SessionStoreFactory } from '../session/index.ts'
import type { SocialiteProviderFactory } from '../socialite/index.ts'
import type { DiskDriverFactory } from '../storage/index.ts'
import type { SpanProcessor } from '../tracing/index.ts'
import type { ValidationRegistrar } from '../validation/index.ts'
import type { HeadData } from '../view/index.ts'
import type { WorkflowStoreFactory } from '../workflow/index.ts'
import type { Draft, Frozen, Key } from '../support/index.ts'
import type { Exceptions } from './exceptions.ts'

const providerBrand = Symbol.for('mimar.provider')

/** What a factory and a provider's `boot` receive: resolve services, read configuration. */
export interface Services {
    resolve<T>(key: Key<T>): T
    has(key: Key<unknown>): boolean
    readonly config: Frozen<Config>
}

/** Registers drivers by name: `app.log().extend('papertrail', factory)`. */
export interface Drivers<Factory> {
    extend(name: string, factory: Factory): void
}

/** What a provider's `register` receives: bindings, plus the builders the application's `with…` callbacks get. */
export interface Registrar {
    /** Built the first time it is resolved, then shared for the life of the application. */
    singleton<T>(key: Key<T>, factory: (app: Services) => NoInfer<T>): void
    /** Built again on every resolve. */
    bind<T>(key: Key<T>, factory: (app: Services) => NoInfer<T>): void
    /** A value that already exists. */
    instance<T>(key: Key<T>, value: NoInfer<T>): void
    /** The configuration, final at this point. */
    readonly config: Frozen<Config>
    routing(): Routing
    middleware(): MiddlewareConfig
    exceptions(): Exceptions
    /**
     * Adds definitions a package or an unusual location holds: commands, jobs, events, listeners, workflows, features,
     * seeders, factories, ticks and schedules (`defineSchedule`). Two of a kind with one name stop startup, naming both
     * providers; a command replaces an earlier one of its name instead.
     */
    add(...definitions: unknown[]): void
    /** Log channels by name. */
    log(): Drivers<LogChannelFactory>
    /** Session drivers by name. */
    session(): Drivers<SessionStoreFactory>
    /** Mail transports by name: `app.mail().extend('postmark', (context) => new PostmarkTransport(…))`. */
    mail(): Drivers<MailTransportFactory>
    /** Notification channels by name: `app.notification().extend('sms', () => smsChannel)`. */
    notification(): Drivers<NotificationChannelFactory>
    /** Feature stores by name: `app.feature().extend('redis', (context) => new RedisFeatureStore(…))`. */
    feature(): Drivers<FeatureStoreFactory>
    /** Workflow stores by name: `app.workflow().extend('dynamo', (context) => new DynamoWorkflowStore(…))`. */
    workflow(): Drivers<WorkflowStoreFactory>
    /** Broadcast drivers by name: `app.broadcast().extend('ably', (context) => new AblyBroadcastDriver(…))`. */
    broadcast(): Drivers<BroadcastDriverFactory>
    /** Cache stores by name: `app.cache().extend('dynamo', (context) => new DynamoCacheStore(…))`. */
    cache(): Drivers<CacheStoreFactory>
    /** Queue drivers by name: `app.queue().extend('rabbitmq', (context) => new RabbitQueueDriver(…))`. */
    queue(): Drivers<QueueDriverFactory>
    /** Storage drivers by name: `app.storage().extend('dropbox', (context) => new DropboxDisk(context.config))`. */
    storage(): Drivers<DiskDriverFactory>
    /** Database drivers by name, for a connection's `driver`: `app.db().extend('libsql', () => libsqlDriver())`. */
    db(): Drivers<DatabaseDriverFactory>
    /**
     * Social login providers by name, beside the built-in ones (GitHub, Google, Microsoft, Facebook, X, LinkedIn, GitLab, Bitbucket, Slack):
     * `app.socialite().extend('gitlab', () => socialite.oidc({ issuer: 'https://gitlab.com' }))`. Their OAuth clients
     * are `config().services[name]`.
     */
    socialite(): Drivers<SocialiteProviderFactory>
    /** The head metadata every page starts from: `app.head().defaults({ titleTemplate: '%s · Acme' })`. */
    head(): { defaults(data: HeadData): void }
    /**
     * Validation rules by name, messages in other languages and the password defaults:
     * `app.validation().rule('vatNumber', { message, passes }).messages('fr', fr).passwords(() => v.password().min(12))`.
     */
    validation(): ValidationRegistrar
    /**
     * Migrations a package ships: `app.migrations().add(new URL('../database/migrations', import.meta.url))`. They run
     * with the application's, ordered by name.
     */
    migrations(): { add(directory: string | URL): void }
    /** The application's tracing: span processors that receive its spans, beside or instead of the OTLP exporter. */
    tracing(): TracingRegistrar
    /**
     * Adds a section to `mimar about`: `app.about('Billing', () => ({ gateway: 'stripe', version: '1.2.0' }))`. A
     * function runs when the command does.
     */
    about(section: string, values: AboutValues | (() => AboutValues | Promise<AboutValues>)): void
    /**
     * Runs a command of the package on `mimar optimize` and another on `mimar optimize:clear`:
     * `app.optimizes({ optimize: 'icons:cache', clear: 'icons:clear' })`. `key` names the task in their output and in
     * `--except`; it is the provider's name unless given. A later call with the same key replaces the earlier one.
     */
    optimizes(commands: { optimize?: string; clear?: string; key?: string }): void
}

/** A task `mimar optimize` and `mimar optimize:clear` run for a provider: a command for each, or for one of them. */
export interface OptimizeTask {
    readonly key: string
    readonly optimize: string | null
    readonly clear: string | null
}

/** What a section a provider adds to `mimar about` lists: labels and their values. */
export type AboutValues = Readonly<Record<string, string | number | boolean | null>>

/** The sections of `mimar about` that are not labelled values: their keys, which a provider's section may not take. */
export const aboutReservedKeys: readonly string[] = ['providers', 'services', 'config', 'discovered', 'routes', 'commands', 'problems']

/** What `app.tracing()` gives a provider. */
export interface TracingRegistrar {
    /** Hands every sampled span to `processor` as well: `app.tracing().processor(openTelemetry(otel))`. */
    processor(processor: SpanProcessor): TracingRegistrar
    /**
     * Turns the built-in OTLP exporter off, whatever OTEL_EXPORTER_OTLP_ENDPOINT says: for a team whose OpenTelemetry SDK
     * exports, through the bridge, the spans of the framework with its own.
     */
    withoutExporter(): TracingRegistrar
}

/** What a provider's `config` hook receives: the configuration while it can still change, and a way to add sections. */
export type ConfigDraft = Draft<Config> & { add(section: ConfigSection<unknown>): void }

export interface ProviderDefinition {
    /** A unique name, shown in messages and `mimar about`. */
    name: string
    /** Package defaults for configuration. The application's config/ files run afterwards and win. */
    config?(config: ConfigDraft, env: Env): void
    /** Bind services; add routes, middleware, commands and drivers. Nothing can be resolved yet. */
    register?(app: Registrar): void
    /** After every provider has registered: resolve services, run startup checks. May be async. */
    boot?(app: Services): void | Promise<void>
}

export interface Provider extends Readonly<ProviderDefinition> {
    readonly [providerBrand]: true
}

/** Defines a service provider. It has no side effect; list it in `.withProviders([...])`. */
export function defineProvider(definition: ProviderDefinition): Provider {
    if (typeof definition?.name !== 'string' || definition.name.trim() === '') {
        throw new MimarError(
            'E_INVALID_PROVIDER',
            'defineProvider() needs a name: defineProvider({ name: "billing", register(app) { … } }).',
        )
    }
    return Object.freeze({ ...definition, [providerBrand]: true as const })
}

export function isProvider(value: unknown): value is Provider {
    return typeof value === 'object' && value !== null && providerBrand in value
}

export type { Container }
