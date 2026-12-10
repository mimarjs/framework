// The framework's configuration sections and how each is read from the environment. Every setting has a default and
// a variable, and the defaults boot with no infrastructure. Later subsystems add their sections here.
import { availableParallelism } from 'node:os'
import type { Env, EnvProblem } from '../env/index.ts'
import { slug } from '../str/index.ts'

export type Environment = 'local' | 'testing' | 'staging' | 'production' | (string & {})
export type LogLevel = 'debug' | 'info' | 'notice' | 'warning' | 'error' | 'critical'
export const logLevels: readonly LogLevel[] = ['debug', 'info', 'notice', 'warning', 'error', 'critical']
export type HashCost = 'low' | 'standard' | 'high'

export interface AppConfig {
    name: string
    environment: Environment
    /** `base64:` plus 32 random bytes, or '' when missing (a startup problem for anything that needs it). */
    key: string
    previousKeys: string[]
    debug: boolean
    url: string
    /** A prefix for the URLs of built assets, such as a CDN (ASSET_URL), or null. */
    assetUrl: string | null
    timeZone: string
    locale: string
}

export interface ServerConfig {
    host: string
    port: number
    shutdownTimeout: Temporal.Duration
    workers: number | 'auto'
    /** Addresses or CIDR ranges whose X-Forwarded-* headers are trusted; `*` trusts every peer. */
    trustedProxies: string[]
}

export interface LogConfig {
    /** Channel names, written to in order: `stderr`, `stdout`, `daily`, `null`, or a registered custom channel. */
    channels: string[]
    level: LogLevel
    /** Per-channel minimum levels (LOG_<CHANNEL>_LEVEL). */
    channelLevels: Record<string, LogLevel>
    format: 'json' | 'text'
    /** How many days of `daily` files are kept. */
    dailyDays: number
    slowQuery: Temporal.Duration
    /** Context keys whose values are replaced by `[redacted]` at any depth. */
    redact: string[]
}

export interface HashConfig {
    cost: HashCost
}

/** One mailer: a transport and its settings. */
export interface MailerConfig {
    /**
     * `log`, `array`, `smtp`, `resend`, `ses`, `failover`, or a transport registered with `app.mail().extend()`. The
     * other keys are the transport's settings.
     */
    transport: string
    [option: string]: unknown
}

export interface MailConfig {
    /**
     * The mailer messages go through (MAIL_MAILER): `log` (the default: nothing leaves the machine), `array` (kept in
     * memory; the default in tests), `smtp`, `resend`, `ses`, `failover`, another key of `mailers`, or a transport
     * registered with `app.mail().extend()`.
     */
    mailer: string
    /** The mailers, by name. */
    mailers: Record<string, MailerConfig>
    /** The sender of every message that does not name its own. */
    from: { address: string; name: string }
    /** Every message goes to this one address instead, without cc or bcc: a staging safeguard. */
    alwaysTo: string | null
    /** Where queued mail goes, unless its mailable says: a queue connection and a queue, or null for the defaults. */
    queue: { connection: string | null; name: string | null }
}

export interface SessionConfig {
    /**
     * `database` (the default: the table `session.createTable()` makes), `file`, `redis`, `cookie`, `memory`, or a driver
     * registered with `app.session().extend()`. With `cookie` the whole session is in the cookie, so signing out cannot
     * end a copy of it.
     */
    driver: string
    /** How long an idle session lives. */
    lifetime: Temporal.Duration
    /** End the session when the browser closes, whatever the lifetime. */
    expireOnClose: boolean
    /** The cookie's name. */
    cookie: string
    domain: string | null
    path: string
    secure: boolean
    sameSite: 'lax' | 'strict' | 'none'
    /** Where the `file` driver keeps sessions, relative to the application root. */
    files: string
    /** The connection the `database` driver (a database connection) or the `redis` driver (a Redis connection) keeps sessions on; null for the default one. */
    connection: string | null
    /** The table the `database` driver keeps sessions in, made by `session.createTable()` in a migration. */
    table: string
}

export interface CacheConfig {
    /**
     * The store `cache` uses: `memory` (the default), `file`, `database`, `redis`, `null`, or one registered with
     * `app.cache().extend()`.
     */
    store: string
    /** Put before every key and lock name, so applications sharing a store keep apart. */
    prefix: string
    /** How many entries the `memory` store keeps before it drops the least recently used. */
    memoryLimit: number
    /** Where the `file` store keeps its entries, from the application root. */
    files: string
    /** The database connection of the `database` store; null for the default connection. */
    connection: string | null
    /** The table of the `database` store, made by `cache.createTables()`. Its locks are in `<table>_locks`. */
    table: string
    /** The Redis connection of the `redis` store. */
    redisConnection: string
}

export interface FeatureConfig {
    /**
     * The store feature values are kept in: `database` once the application names a database (outside tests), else
     * `memory`; or one registered with `app.feature().extend()`.
     */
    store: string
    /** The database connection of the `database` store; null for the default connection. */
    connection: string | null
    /** The table of the `database` store, made by `feature.createTable()`. */
    table: string
}

export interface WorkflowConfig {
    /**
     * The store workflow runs are kept in: `database` once the application names a database (outside tests), else
     * `memory`; or one registered with `app.workflow().extend()`.
     */
    store: string
    /** The database connection of the `database` store; null for the default connection. */
    connection: string | null
}

/** How traces are sampled (OTEL_TRACES_SAMPLER): the OpenTelemetry samplers' names. */
export type TraceSampler =
    | 'always_on'
    | 'always_off'
    | 'traceidratio'
    | 'parentbased_always_on'
    | 'parentbased_always_off'
    | 'parentbased_traceidratio'
export const traceSamplers: readonly TraceSampler[] = [
    'always_on',
    'always_off',
    'traceidratio',
    'parentbased_always_on',
    'parentbased_always_off',
    'parentbased_traceidratio',
]

/** Tracing, read from OpenTelemetry's standard variables. Spans are exported once an endpoint is set. */
export interface TracingConfig {
    /**
     * Where spans are sent as OTLP over HTTP: OTEL_EXPORTER_OTLP_TRACES_ENDPOINT as it is, or OTEL_EXPORTER_OTLP_ENDPOINT
     * with `/v1/traces` added; null sends none.
     */
    endpoint: string | null
    /** Headers sent with each export (OTEL_EXPORTER_OTLP_HEADERS, then OTEL_EXPORTER_OTLP_TRACES_HEADERS). */
    headers: Record<string, string>
    /** OTEL_SDK_DISABLED: no spans, whatever else is set. */
    disabled: boolean
    /** OTEL_SERVICE_NAME, else the `service.name` of OTEL_RESOURCE_ATTRIBUTES, else APP_NAME. */
    serviceName: string
    /** OTEL_RESOURCE_ATTRIBUTES: more attributes of the service, such as `deployment.environment.name`. */
    resource: Record<string, string>
    sampler: TraceSampler
    /** The share of traces the ratio samplers keep, from 0 to 1 (OTEL_TRACES_SAMPLER_ARG). */
    ratio: number
    /** Milliseconds between exports (OTEL_BSP_SCHEDULE_DELAY). */
    delay: number
    /** Spans kept while they wait for an export; past it the oldest are dropped (OTEL_BSP_MAX_QUEUE_SIZE). */
    maxQueue: number
    /** Spans per export (OTEL_BSP_MAX_EXPORT_BATCH_SIZE). */
    maxBatch: number
    /** Milliseconds an export may take (OTEL_EXPORTER_OTLP_TRACES_TIMEOUT, OTEL_EXPORTER_OTLP_TIMEOUT). */
    timeout: number
}

/** A broadcast connection: `driver`, and the driver's own settings. */
export interface BroadcastConnectionConfig {
    /** `reverb`, `pusher`, `log`, `null`, or a driver registered with `app.broadcast().extend()`. */
    driver: string
    [option: string]: unknown
}

export interface BroadcastConfig {
    /** The connection broadcasts go through (BROADCAST_CONNECTION): `null` (the default: they go nowhere), `log`, `reverb` or `pusher`. */
    connection: string
    /** The connections, by name. */
    connections: Record<string, BroadcastConnectionConfig>
    /** Where broadcasts are queued: a queue connection and a queue; null for the queue's own defaults. */
    queue: { connection: string | null; name: string | null }
}

/** One application the WebSocket server serves: the credentials it publishes and signs with, and its limits. */
export interface ReverbAppConfig {
    /** The id the application publishes with (REVERB_APP_ID). */
    id: string
    /** The key browsers connect with (REVERB_APP_KEY). */
    key: string
    /** The secret that signs published events and subscriptions (REVERB_APP_SECRET). */
    secret: string
    /**
     * The hosts browsers may connect from (REVERB_APP_ALLOWED_ORIGINS, separated by commas), matched against the host of
     * a connection's Origin header. `*` matches any part of a host, as in `*.example.com`; a lone `*` allows any origin.
     * Default: the host of APP_URL.
     */
    allowedOrigins: string[]
    /** How long a connection may stay silent before the server pings it; it is closed if it stays silent as long again. */
    pingInterval: Temporal.Duration
    /** How long browsers wait without hearing from the server before they ping it, which the server tells them. */
    activityTimeout: Temporal.Duration
    /** The largest message a browser may send, in bytes (REVERB_APP_MAX_MESSAGE_SIZE). */
    maxMessageSize: number
    /** How many connections the application may hold open at once (REVERB_APP_MAX_CONNECTIONS); null for no limit. */
    maxConnections: number | null
    /** How many channels one connection may subscribe to at once (REVERB_APP_MAX_SUBSCRIPTIONS). Default 100. */
    maxSubscriptions?: number
    /**
     * Who may send client events, such as Echo's whispers, on private and presence channels
     * (REVERB_APP_ACCEPT_CLIENT_EVENTS_FROM): `members`, the connections subscribed to the channel; `all`, any
     * connection; `none`, nobody. Default: `members`.
     */
    acceptClientEventsFrom: 'members' | 'all' | 'none'
    /** How many messages a connection may send in a window, and what happens to one that sends more. */
    rateLimiting: { enabled: boolean; maxAttempts: number; decay: Temporal.Duration; terminate: boolean }
}

/** The WebSocket server of `mimar reverb:start`. */
export interface ReverbConfig {
    server: {
        /** The address it listens on (REVERB_SERVER_HOST). */
        host: string
        /** The port it listens on (REVERB_SERVER_PORT). */
        port: number
        /** A prefix for every route, such as `/reverb` behind a proxy (REVERB_SERVER_PATH). */
        path: string
        /** The largest body an HTTP API request may have, in bytes (REVERB_MAX_REQUEST_SIZE). */
        maxRequestSize: number
        /**
         * Several server processes serving as one, through Redis: events, client events, presence members and channel
         * counts reach every process (REVERB_SCALING_ENABLED, default false).
         */
        scaling: {
            enabled: boolean
            /** The Redis pub/sub channel the processes share, and the prefix of their keys (REVERB_SCALING_CHANNEL). */
            channel: string
            /** The Redis connection of config/redis.ts they use. Default: `default`. */
            connection: string
        }
    }
    /** The applications it serves: the one in REVERB_APP_* when REVERB_APP_ID is set. */
    apps: ReverbAppConfig[]
}

/** A disk: where files are kept. The driver reads its own settings from the rest. */
export interface StorageDiskConfig {
    /** `local`, `s3`, or one registered with `app.storage().extend()`. */
    driver: string
    /** The folder (local, from the application root unless absolute) or the prefix in the bucket (s3). */
    root?: string
    /** Where the disk's files can be read publicly, or null. */
    url?: string | null
    /**
     * A local disk's files over HTTP: `'public'` serves them to anyone at the path of `url`, `'signed'` only through
     * temporary URLs, false never.
     */
    serve?: 'public' | 'signed' | false
    [option: string]: unknown
}

export interface StorageConfig {
    /** The disk `storage` uses (FILESYSTEM_DISK). */
    default: string
    /** The disks by name: `local`, `public` and `s3` to start with. */
    disks: Record<string, StorageDiskConfig>
}

/** A queue connection: the driver that keeps its jobs, and where. */
export interface QueueConnectionConfig {
    /** `sync`, `database`, `redis`, `sqs`, `null`, or one registered with `app.queue().extend()`. */
    driver: string
    /** The queue a job goes on when neither its definition nor its dispatch names one. */
    queue: string
    /** The `database` driver's database connection (null for the default one), or the `redis` driver's Redis connection. */
    connection?: string | null
    /** The `database` driver's table, made by `queue.createTables()`. */
    table?: string
    /**
     * Put before a queue's name: the `redis` driver's key prefix (`myapp-queues:` gives `myapp-queues:default`), or
     * the `sqs` driver's queue URL prefix (`https://sqs.us-east-1.amazonaws.com/123456789012`).
     */
    prefix?: string
    /** Put after a queue's name by the `sqs` driver: `-production` gives `default-production`. */
    suffix?: string
    /** How long the `redis` driver's worker waits on Redis for a job when there is none; null to poll instead. */
    blockFor?: Temporal.Duration | null
    /** How long the `sqs` driver's worker waits on SQS for a job when it works one queue (long polling): at most 20 seconds. */
    wait?: Temporal.Duration
    /** The `sqs` driver's AWS region, such as `us-east-1`. */
    region?: string
    /** The `sqs` driver's AWS credentials. */
    key?: string | null
    secret?: string | null
    token?: string | null
}

export interface QueueConfig {
    /** The connection jobs go to unless their definition or dispatch names another (QUEUE_CONNECTION). */
    default: string
    connections: Record<string, QueueConnectionConfig>
    /** How long a reserved job may run before it is taken to be lost and reserved again. More than any job's timeout plus the grace. */
    retryAfter: Temporal.Duration
    /** How long after its timeout a job may still run before its worker stops. */
    timeoutGrace: Temporal.Duration
    /** Where failed jobs are recorded: a table on a database connection (null for the default). */
    failed: { connection: string | null; table: string }
    /** Where batches keep their progress: a table on a database connection (null for the default). */
    batches: { connection: string | null; table: string }
}

export interface RedisConnectionConfig {
    /** A `redis://`, `rediss://` or `unix://` URL; when set, it gives the address and the credentials. */
    url: string | null
    host: string
    port: number
    username: string | null
    password: string | null
    /** The database number, from 0. */
    database: number
    /** How long a command may wait to be sent, while the connection is down, before it fails (REDIS_TIMEOUT). */
    timeout: Temporal.Duration
}

export interface RedisConfig {
    /** `default` for `redis.connection()`; `cache` for the cache, on its own database. */
    connections: Record<string, RedisConnectionConfig>
}

export interface ViteConfig {
    /** Where the development server writes its URL, from the project root (VITE_HOT_FILE). */
    hotFile: string
    /** The build output inside public/ (VITE_BUILD_DIRECTORY). */
    buildDirectory: string
}

export interface InertiaConfig {
    /** Encrypt every page's entry in the browser history (INERTIA_ENCRYPT_HISTORY). */
    encryptHistory: boolean
    /** Render a first visit's page on the server (INERTIA_SSR). */
    ssr: boolean
    /** How many worker threads render pages (INERTIA_SSR_WORKERS). Default: one less than the cores, from 1 to 4. */
    ssrWorkers: number
    /** How long a render may take before the page goes out for the browser to render (INERTIA_SSR_TIMEOUT). */
    ssrTimeout: Temporal.Duration
    /** The server bundle, from the project root (INERTIA_SSR_BUNDLE). Null: the first of bootstrap/ssr/ssr.js and the like. */
    ssrBundle: string | null
}

export interface AuthConfig {
    /** How long a "remember me" cookie keeps a user signed in. */
    rememberLifetime: Temporal.Duration
    /** How long a password reset link works. */
    resetExpires: Temporal.Duration
    /** How long an email verification link works. */
    verifyExpires: Temporal.Duration
    /** How long a password confirmation lasts: `confirmPassword()` asks again after it. */
    passwordTimeout: Temporal.Duration
}

/** An OAuth client: what a social login provider's developer console gives an application. */
export interface OAuthClientConfig {
    /** The client ID (GITHUB_CLIENT_ID). Null: the provider is not set up, and its sign-in routes answer 404. */
    clientId: string | null
    /** The client secret (GITHUB_CLIENT_SECRET). */
    clientSecret: string | null
    /**
     * The callback URL registered with the provider (GITHUB_REDIRECT_URI): a path, or a full URL on this site. Null:
     * `/auth/<provider>/callback`.
     */
    redirect: string | null
}

/** Credentials for third-party services: the OAuth clients social login signs users in with. */
export interface ServicesConfig {
    github: OAuthClientConfig
    google: OAuthClientConfig
    /** `tenant` says who may sign in (MICROSOFT_TENANT): `common` (the default), `organizations`, `consumers` or a tenant ID. */
    microsoft: OAuthClientConfig & { tenant: string }
    facebook: OAuthClientConfig
    x: OAuthClientConfig
    'linkedin-openid': OAuthClientConfig
    /** `host` is gitlab.com or a self-managed instance (GITLAB_HOST): `https://gitlab.example.com`. */
    gitlab: OAuthClientConfig & { host: string }
    bitbucket: OAuthClientConfig
    'slack-openid': OAuthClientConfig
    /** The providers added with `app.socialite().extend()`, by name. */
    [provider: string]: OAuthClientConfig
}

/** How a database connection uses TLS. `prefer` tries TLS and falls back; `verify-full` also checks the certificate. */
export type SslMode = 'prefer' | 'require' | 'verify-full' | 'disable'
export const sslModes: readonly SslMode[] = ['prefer', 'require', 'verify-full', 'disable']

/** One database connection. Unset fields take the driver's defaults. */
export interface DatabaseConnectionConfig {
    /** `sqlite`, `pgsql`, `mysql` or `mariadb`. Taken from the URL's scheme when there is a URL. */
    driver?: string | undefined
    /** A full URL (`postgres://user:secret@db.internal:5432/shop`, `sqlite:database/database.sqlite`); wins over the parts below. */
    url?: string | undefined
    host?: string | undefined
    port?: number | undefined
    /** The database name; for SQLite a file path relative to the application root, or `:memory:`. */
    database?: string | undefined
    username?: string | undefined
    password?: string | undefined
    /** Connections per process. */
    poolMax?: number | undefined
    /** How long a caller waits for a free connection. */
    poolTimeout?: Temporal.Duration | undefined
    /** How long one statement may run, where the server enforces it (PostgreSQL, MySQL). */
    statementTimeout?: Temporal.Duration | undefined
    /** Unset: `prefer` for a remote host, `disable` for this machine. */
    ssl?: SslMode | undefined
    /** Options passed to the driver as they are (`application_name`, `charset`). */
    options?: Record<string, string> | undefined
}

export interface DatabaseConfig {
    /** The connection used when none is named. */
    default: string
    /** The connections by name. `default` is built from DATABASE_URL or DB_CONNECTION and the DB_* variables. */
    connections: Record<string, DatabaseConnectionConfig>
}

/** The framework's configuration. Each subsystem's section is specified with that subsystem. */
export interface Config {
    app: AppConfig
    server: ServerConfig
    log: LogConfig
    hash: HashConfig
    session: SessionConfig
    auth: AuthConfig
    mail: MailConfig
    broadcasting: BroadcastConfig
    reverb: ReverbConfig
    database: DatabaseConfig
    cache: CacheConfig
    feature: FeatureConfig
    workflow: WorkflowConfig
    tracing: TracingConfig
    storage: StorageConfig
    redis: RedisConfig
    queue: QueueConfig
    vite: ViteConfig
    inertia: InertiaConfig
    services: ServicesConfig
}

/** The host of a URL, for the WebSocket server's allowed origins; `*` when it is not one. */
function originHost(url: string): string {
    try {
        return new URL(url).hostname || '*'
    } catch {
        return '*'
    }
}

/** A provider's OAuth client from its variables: `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` and `GITHUB_REDIRECT_URI`. */
function oauthClient(env: Env, prefix: string): OAuthClientConfig {
    return {
        clientId: env.string(`${prefix}_CLIENT_ID`) || null,
        clientSecret: env.string(`${prefix}_CLIENT_SECRET`) || null,
        redirect: env.string(`${prefix}_REDIRECT_URI`) || null,
    }
}

/** A problem with the configuration that is not a single variable's value. */
export type ConfigProblem = EnvProblem

/** `key=value` pairs separated by commas, their values percent-decoded, as OpenTelemetry's variables write them. */
function pairs(env: Env, variable: string, problems: ConfigProblem[]): Record<string, string> {
    const result: Record<string, string> = {}
    const text = env.string(variable)?.trim() ?? ''
    if (text === '') return result
    for (const item of text.split(',')) {
        const at = item.indexOf('=')
        const key = item.slice(0, at).trim()
        if (at < 1 || key === '') {
            problems.push({
                key: variable,
                message: `${variable} has "${item.trim()}", which is not a key=value pair. Write pairs separated by commas: key=value,other=value.`,
            })
            continue
        }
        try {
            result[key] = decodeURIComponent(item.slice(at + 1).trim())
        } catch {
            result[key] = item.slice(at + 1).trim()
        }
    }
    return result
}

/** The tracing section, from OpenTelemetry's standard variables. */
function tracingConfig(env: Env, name: string, problems: ConfigProblem[]): TracingConfig {
    const traces = env.string('OTEL_EXPORTER_OTLP_TRACES_ENDPOINT')?.trim()
    const base = env.string('OTEL_EXPORTER_OTLP_ENDPOINT')?.trim()
    const endpoint = traces ? traces : base ? `${base.replace(/\/+$/, '')}/v1/traces` : null
    if (endpoint !== null && !URL.canParse(endpoint)) {
        problems.push({
            key: traces ? 'OTEL_EXPORTER_OTLP_TRACES_ENDPOINT' : 'OTEL_EXPORTER_OTLP_ENDPOINT',
            message: `The tracing endpoint "${endpoint}" is not a URL. Use the collector's address, such as http://localhost:4318.`,
        })
    }
    const protocol = env.string('OTEL_EXPORTER_OTLP_TRACES_PROTOCOL') ?? env.string('OTEL_EXPORTER_OTLP_PROTOCOL') ?? 'http/json'
    if (protocol !== 'http/json' && protocol !== 'http/protobuf') {
        problems.push({
            key: 'OTEL_EXPORTER_OTLP_PROTOCOL',
            message: `OTEL_EXPORTER_OTLP_PROTOCOL is "${protocol}", but Mimar exports spans as OTLP over HTTP with JSON. Remove the variable, or set it to http/json, and point the endpoint at the collector's HTTP port (4318).`,
        })
    }
    const ratio = env.number('OTEL_TRACES_SAMPLER_ARG', 1)
    if (!(ratio >= 0 && ratio <= 1)) {
        problems.push({
            key: 'OTEL_TRACES_SAMPLER_ARG',
            message: `OTEL_TRACES_SAMPLER_ARG is ${ratio}. It is the share of traces to keep: a number from 0 to 1, such as 0.1.`,
        })
    }
    const whole = (variable: string, fallback: number) => {
        const value = env.number(variable, fallback)
        if (Number.isInteger(value) && value > 0) return value
        problems.push({ key: variable, message: `${variable} is ${value}. Use a whole number above 0.` })
        return fallback
    }
    const timeout = whole('OTEL_EXPORTER_OTLP_TIMEOUT', 10_000)
    const resource = pairs(env, 'OTEL_RESOURCE_ATTRIBUTES', problems)
    return {
        endpoint,
        headers: { ...pairs(env, 'OTEL_EXPORTER_OTLP_HEADERS', problems), ...pairs(env, 'OTEL_EXPORTER_OTLP_TRACES_HEADERS', problems) },
        disabled: env.boolean('OTEL_SDK_DISABLED', false),
        serviceName: env.string('OTEL_SERVICE_NAME')?.trim() || resource['service.name'] || name,
        resource,
        sampler: env.enum('OTEL_TRACES_SAMPLER', traceSamplers, 'parentbased_traceidratio'),
        ratio: ratio >= 0 && ratio <= 1 ? ratio : 1,
        delay: whole('OTEL_BSP_SCHEDULE_DELAY', 5000),
        maxQueue: whole('OTEL_BSP_MAX_QUEUE_SIZE', 2048),
        maxBatch: whole('OTEL_BSP_MAX_EXPORT_BATCH_SIZE', 512),
        timeout: whole('OTEL_EXPORTER_OTLP_TRACES_TIMEOUT', timeout),
    }
}

/** Builds every framework section from the environment. Problems are collected, never thrown. */
export function frameworkConfig(env: Env): { config: Config; problems: ConfigProblem[] } {
    const problems: ConfigProblem[] = []
    const environment = env.string('APP_ENV', 'production')
    const local = environment === 'local'
    const debug = env.boolean('APP_DEBUG', false)
    if (debug && environment === 'production' && !env.boolean('APP_DEBUG_FORCE', false)) {
        problems.push({
            key: 'APP_DEBUG',
            message:
                'APP_DEBUG is true while APP_ENV is production, which would show stack traces and configuration to visitors. Set APP_DEBUG=false, or APP_DEBUG_FORCE=true if you really mean it.',
        })
    }
    const timeZone = env.string('APP_TIMEZONE', 'UTC')
    try {
        Temporal.Now.zonedDateTimeISO(timeZone)
    } catch {
        problems.push({
            key: 'APP_TIMEZONE',
            message: `APP_TIMEZONE is "${timeZone}", which is not a time zone. Use an IANA name such as UTC or Europe/Paris.`,
        })
    }
    const port = env.number('SERVER_PORT', 8000)
    if (!Number.isInteger(port) || port < 0 || port > 65_535) {
        problems.push({ key: 'SERVER_PORT', message: `SERVER_PORT is ${port}, which is not a port. Use a whole number from 0 to 65535.` })
    }
    const workers = env.string('SERVER_WORKERS', '1')
    const workerCount = workers === 'auto' ? 'auto' : Number(workers)
    if (workerCount !== 'auto' && (!Number.isInteger(workerCount) || workerCount < 1)) {
        problems.push({ key: 'SERVER_WORKERS', message: `SERVER_WORKERS is "${workers}". Use a whole number of at least 1, or auto.` })
    }

    const level = env.enum('LOG_LEVEL', logLevels, local ? 'debug' : 'info')
    const channels = [...env.list('LOG_CHANNEL', ['stderr'])]
    const channelLevels: Record<string, LogLevel> = {}
    for (const channel of channels) {
        const variable = `LOG_${channel.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_LEVEL`
        if (env.has(variable)) channelLevels[channel] = env.enum(variable, logLevels, level)
    }

    const name = env.string('APP_NAME', 'Mimar')
    const url = env.string('APP_URL', 'http://localhost:8000')
    const microsoft: ServicesConfig['microsoft'] = { ...oauthClient(env, 'MICROSOFT'), tenant: env.string('MICROSOFT_TENANT') || 'common' }
    const gitlab: ServicesConfig['gitlab'] = { ...oauthClient(env, 'GITLAB'), host: env.string('GITLAB_HOST') || 'https://gitlab.com' }
    const config: Config = {
        app: {
            name,
            environment,
            key: env.string('APP_KEY', ''),
            previousKeys: [...env.list('APP_PREVIOUS_KEYS')],
            debug,
            url,
            assetUrl: env.string('ASSET_URL') ?? null,
            timeZone,
            locale: env.string('APP_LOCALE', 'en'),
        },
        server: {
            host: env.string('SERVER_HOST', '127.0.0.1'),
            port,
            shutdownTimeout: env.duration('SERVER_SHUTDOWN_TIMEOUT', '20s'),
            workers: workerCount === 'auto' || Number.isInteger(workerCount) ? workerCount : 1,
            trustedProxies: [...env.list('TRUSTED_PROXIES')],
        },
        log: {
            channels,
            level,
            channelLevels,
            format: env.enum('LOG_FORMAT', ['json', 'text'], local ? 'text' : 'json'),
            dailyDays: env.number('LOG_DAILY_DAYS', 14),
            slowQuery: env.duration('LOG_SLOW_QUERY', '1s'),
            redact: ['password', 'passwordConfirmation', 'token', 'secret', 'authorization', 'cookie', ...env.list('LOG_REDACT')],
        },
        hash: {
            cost: env.enum('HASH_COST', ['low', 'standard', 'high'], 'standard'),
        },
        session: {
            driver: env.string('SESSION_DRIVER', 'database'),
            lifetime: env.duration('SESSION_LIFETIME', '120 minutes'),
            expireOnClose: env.boolean('SESSION_EXPIRE_ON_CLOSE', false),
            cookie: env.string('SESSION_COOKIE', `${slug(name) || 'mimar'}-session`),
            domain: env.string('SESSION_DOMAIN') ?? null,
            path: env.string('SESSION_PATH', '/'),
            secure: env.boolean('SESSION_SECURE_COOKIE', url.startsWith('https:')),
            sameSite: env.enum('SESSION_SAME_SITE', ['lax', 'strict', 'none'], 'lax'),
            files: 'storage/framework/sessions',
            connection: env.string('SESSION_CONNECTION') ?? null,
            table: env.string('SESSION_TABLE', 'sessions'),
        },
        auth: {
            rememberLifetime: env.duration('AUTH_REMEMBER_LIFETIME', '400 days'),
            resetExpires: env.duration('AUTH_RESET_EXPIRES', '60 minutes'),
            verifyExpires: env.duration('AUTH_VERIFY_EXPIRES', '60 minutes'),
            passwordTimeout: env.duration('AUTH_PASSWORD_TIMEOUT', '3 hours'),
        },
        mail: {
            mailer: env.string('MAIL_MAILER', environment === 'testing' ? 'array' : 'log'),
            mailers: {
                smtp: {
                    transport: 'smtp',
                    url: env.string('MAIL_URL') || null,
                    scheme: env.string('MAIL_SCHEME') || null,
                    host: env.string('MAIL_HOST', '127.0.0.1'),
                    port: env.number('MAIL_PORT', 2525),
                    username: env.string('MAIL_USERNAME') || null,
                    password: env.string('MAIL_PASSWORD') || null,
                    localDomain: env.string('MAIL_EHLO_DOMAIN') || null,
                    timeout: env.duration('MAIL_TIMEOUT', '30 seconds'),
                },
                resend: { transport: 'resend', key: env.string('RESEND_API_KEY') || null },
                ses: {
                    transport: 'ses',
                    key: env.string('AWS_ACCESS_KEY_ID') || null,
                    secret: env.string('AWS_SECRET_ACCESS_KEY') || null,
                    token: env.string('AWS_SESSION_TOKEN') || null,
                    region: env.string('AWS_DEFAULT_REGION', 'us-east-1'),
                    configurationSet: env.string('SES_CONFIGURATION_SET') || null,
                },
                failover: { transport: 'failover', mailers: [...env.list('MAIL_FAILOVER', ['smtp', 'log'])] },
                log: { transport: 'log' },
                array: { transport: 'array' },
            },
            from: { address: env.string('MAIL_FROM_ADDRESS', 'hello@example.com'), name: env.string('MAIL_FROM_NAME', name) },
            alwaysTo: env.string('MAIL_ALWAYS_TO') ?? null,
            queue: { connection: env.string('MAIL_QUEUE_CONNECTION') || null, name: env.string('MAIL_QUEUE') || null },
        },
        database: {
            default: 'default',
            connections: {
                default: {
                    driver: env.string('DB_CONNECTION', 'sqlite'),
                    url: env.string('DATABASE_URL'),
                    host: env.string('DB_HOST'),
                    port: env.number('DB_PORT'),
                    database: env.string('DB_DATABASE'),
                    username: env.string('DB_USERNAME'),
                    password: env.string('DB_PASSWORD'),
                    poolMax: env.number('DB_POOL_MAX', 10),
                    poolTimeout: env.duration('DB_POOL_TIMEOUT', '10s'),
                    statementTimeout: env.duration('DB_STATEMENT_TIMEOUT', '30s'),
                    ssl: env.has('DB_SSL') ? env.enum('DB_SSL', sslModes, 'prefer') : undefined,
                },
            },
        },
        cache: {
            store: env.string('CACHE_STORE', 'memory'),
            prefix: env.string('CACHE_PREFIX', `${slug(name) || 'mimar'}-cache-`),
            memoryLimit: env.number('CACHE_MEMORY_LIMIT', 10_000),
            files: 'storage/framework/cache',
            connection: env.string('CACHE_CONNECTION') ?? null,
            table: env.string('CACHE_TABLE', 'cache'),
            redisConnection: 'cache',
        },
        broadcasting: {
            connection: env.string('BROADCAST_CONNECTION', 'null'),
            connections: {
                reverb: {
                    driver: 'reverb',
                    appId: env.string('REVERB_APP_ID') || null,
                    key: env.string('REVERB_APP_KEY') || null,
                    secret: env.string('REVERB_APP_SECRET') || null,
                    host: env.string('REVERB_HOST', 'localhost'),
                    port: env.number('REVERB_PORT', 8080),
                    scheme: env.string('REVERB_SCHEME', 'http'),
                },
                pusher: {
                    driver: 'pusher',
                    appId: env.string('PUSHER_APP_ID') || null,
                    key: env.string('PUSHER_APP_KEY') || null,
                    secret: env.string('PUSHER_APP_SECRET') || null,
                    cluster: env.string('PUSHER_APP_CLUSTER', 'mt1'),
                    host: env.string('PUSHER_HOST') || null,
                    port: env.number('PUSHER_PORT', 443),
                    scheme: env.string('PUSHER_SCHEME', 'https'),
                },
                log: { driver: 'log' },
                null: { driver: 'null' },
            },
            queue: { connection: env.string('BROADCAST_QUEUE_CONNECTION') || null, name: env.string('BROADCAST_QUEUE') || null },
        },
        reverb: {
            server: {
                host: env.string('REVERB_SERVER_HOST', '0.0.0.0'),
                port: env.number('REVERB_SERVER_PORT', 8080),
                path: env.string('REVERB_SERVER_PATH', ''),
                // Room for the largest broadcast the application sends: 10 KB of data, escaped, on 100 channels.
                maxRequestSize: env.bytes('REVERB_MAX_REQUEST_SIZE', '64kb'),
                scaling: {
                    enabled: env.boolean('REVERB_SCALING_ENABLED', false),
                    channel: env.string('REVERB_SCALING_CHANNEL', 'reverb'),
                    connection: 'default',
                },
            },
            apps: env.has('REVERB_APP_ID')
                ? [
                      {
                          id: env.string('REVERB_APP_ID', ''),
                          key: env.string('REVERB_APP_KEY', ''),
                          secret: env.string('REVERB_APP_SECRET', ''),
                          allowedOrigins: [...env.list('REVERB_APP_ALLOWED_ORIGINS', [originHost(url)])],
                          pingInterval: env.duration('REVERB_APP_PING_INTERVAL', '60s'),
                          activityTimeout: env.duration('REVERB_APP_ACTIVITY_TIMEOUT', '30s'),
                          maxMessageSize: env.bytes('REVERB_APP_MAX_MESSAGE_SIZE', 10_000),
                          maxConnections: env.has('REVERB_APP_MAX_CONNECTIONS') ? env.number('REVERB_APP_MAX_CONNECTIONS', 0) : null,
                          maxSubscriptions: env.number('REVERB_APP_MAX_SUBSCRIPTIONS', 100),
                          acceptClientEventsFrom: env.enum('REVERB_APP_ACCEPT_CLIENT_EVENTS_FROM', ['members', 'all', 'none'], 'members'),
                          rateLimiting: {
                              enabled: env.boolean('REVERB_APP_RATE_LIMITING_ENABLED', false),
                              maxAttempts: env.number('REVERB_APP_RATE_LIMIT_MAX_ATTEMPTS', 60),
                              decay: Temporal.Duration.from({ seconds: env.number('REVERB_APP_RATE_LIMIT_DECAY_SECONDS', 1) }),
                              terminate: env.boolean('REVERB_APP_RATE_LIMIT_TERMINATE', false),
                          },
                      },
                  ]
                : [],
        },
        feature: {
            // Values go to the database once the application names one, and stay in memory before that and in tests.
            store: env.string(
                'FEATURE_STORE',
                environment !== 'testing' && (env.has('DATABASE_URL') || env.has('DB_CONNECTION') || env.has('DB_DATABASE'))
                    ? 'database'
                    : 'memory',
            ),
            connection: env.string('DB_FEATURE_CONNECTION') ?? null,
            table: env.string('DB_FEATURE_TABLE', 'features'),
        },
        workflow: {
            // Runs go to the database once the application names one, and stay in memory before that and in tests.
            store: env.string(
                'WORKFLOW_STORE',
                environment !== 'testing' && (env.has('DATABASE_URL') || env.has('DB_CONNECTION') || env.has('DB_DATABASE'))
                    ? 'database'
                    : 'memory',
            ),
            connection: env.string('DB_WORKFLOW_CONNECTION') ?? null,
        },
        tracing: tracingConfig(env, name, problems),
        storage: {
            default: env.string('FILESYSTEM_DISK', 'local'),
            disks: {
                local: { driver: 'local', root: 'storage/app/private', serve: 'signed' },
                public: { driver: 'local', root: 'storage/app/public', url: `${url.replace(/\/+$/, '')}/storage`, serve: 'public' },
                s3: {
                    driver: 's3',
                    key: env.string('AWS_ACCESS_KEY_ID') || null,
                    secret: env.string('AWS_SECRET_ACCESS_KEY') || null,
                    token: env.string('AWS_SESSION_TOKEN') || null,
                    region: env.string('AWS_DEFAULT_REGION', 'us-east-1'),
                    bucket: env.string('AWS_BUCKET') || null,
                    url: env.string('AWS_URL') || null,
                    endpoint: env.string('AWS_ENDPOINT') || null,
                    usePathStyleEndpoint: env.boolean('AWS_USE_PATH_STYLE_ENDPOINT', false),
                    serve: false,
                },
            },
        },
        queue: {
            // Jobs go to the database once the application names one, and run inline before that and in tests.
            default: env.string(
                'QUEUE_CONNECTION',
                environment !== 'testing' && (env.has('DATABASE_URL') || env.has('DB_CONNECTION') || env.has('DB_DATABASE'))
                    ? 'database'
                    : 'sync',
            ),
            connections: {
                sync: { driver: 'sync', queue: 'default' },
                database: {
                    driver: 'database',
                    queue: 'default',
                    connection: env.string('DB_QUEUE_CONNECTION') ?? null,
                    table: env.string('DB_QUEUE_TABLE', 'jobs'),
                },
                redis: {
                    driver: 'redis',
                    queue: env.string('REDIS_QUEUE', 'default'),
                    connection: env.string('REDIS_QUEUE_CONNECTION', 'default'),
                    prefix: `${slug(name) || 'mimar'}-queues:`,
                    blockFor: env.has('REDIS_QUEUE_BLOCK_FOR') ? env.duration('REDIS_QUEUE_BLOCK_FOR', '0s') : null,
                },
                sqs: {
                    driver: 'sqs',
                    queue: env.string('SQS_QUEUE', 'default'),
                    prefix: env.string('SQS_PREFIX', ''),
                    suffix: env.string('SQS_SUFFIX', ''),
                    wait: env.duration('SQS_WAIT', '20s'),
                    region: env.string('AWS_DEFAULT_REGION', 'us-east-1'),
                    key: env.string('AWS_ACCESS_KEY_ID') || null,
                    secret: env.string('AWS_SECRET_ACCESS_KEY') || null,
                    token: env.string('AWS_SESSION_TOKEN') || null,
                },
                null: { driver: 'null', queue: 'default' },
            },
            retryAfter: env.duration('QUEUE_RETRY_AFTER', '90s'),
            timeoutGrace: env.duration('QUEUE_TIMEOUT_GRACE', '10s'),
            failed: { connection: env.string('DB_QUEUE_CONNECTION') ?? null, table: env.string('QUEUE_FAILED_TABLE', 'failed_jobs') },
            batches: { connection: env.string('DB_QUEUE_CONNECTION') ?? null, table: 'job_batches' },
        },
        redis: {
            connections: {
                default: redisConnection(env, env.number('REDIS_DB', redisUrlDatabase(env) ?? 0)),
                cache: redisConnection(env, env.number('REDIS_CACHE_DB', 1)),
            },
        },
        vite: {
            hotFile: env.string('VITE_HOT_FILE', 'public/hot'),
            buildDirectory: env.string('VITE_BUILD_DIRECTORY', 'build'),
        },
        inertia: {
            encryptHistory: env.boolean('INERTIA_ENCRYPT_HISTORY', false),
            ssr: env.boolean('INERTIA_SSR', false),
            ssrWorkers: env.number('INERTIA_SSR_WORKERS', Math.max(1, Math.min(4, availableParallelism() - 1))),
            ssrTimeout: env.duration('INERTIA_SSR_TIMEOUT', '2s'),
            ssrBundle: env.string('INERTIA_SSR_BUNDLE') || null,
        },
        services: {
            github: oauthClient(env, 'GITHUB'),
            google: oauthClient(env, 'GOOGLE'),
            microsoft,
            facebook: oauthClient(env, 'FACEBOOK'),
            x: oauthClient(env, 'X'),
            'linkedin-openid': oauthClient(env, 'LINKEDIN_OPENID'),
            gitlab,
            bitbucket: oauthClient(env, 'BITBUCKET'),
            'slack-openid': oauthClient(env, 'SLACK_OPENID'),
        },
    }
    const ssrWorkers = config.inertia.ssrWorkers
    if (!Number.isInteger(ssrWorkers) || ssrWorkers < 1) {
        problems.push({ key: 'INERTIA_SSR_WORKERS', message: `INERTIA_SSR_WORKERS is ${ssrWorkers}. Use a whole number of at least 1.` })
    }
    if (config.session.sameSite === 'none' && !config.session.secure) {
        problems.push({
            key: 'SESSION_SAME_SITE',
            message:
                'SESSION_SAME_SITE is none, which browsers accept only on secure cookies. Set SESSION_SECURE_COOKIE=true (and serve the site over https), or use lax.',
        })
    }
    problems.push(...sessionCookieProblems(config.session))
    const memoryLimit = config.cache.memoryLimit
    if (!Number.isInteger(memoryLimit) || memoryLimit < 1) {
        problems.push({ key: 'CACHE_MEMORY_LIMIT', message: `CACHE_MEMORY_LIMIT is ${memoryLimit}. Use a whole number of at least 1.` })
    }
    for (const [variable, database] of [
        ['REDIS_DB', config.redis.connections.default!.database],
        ['REDIS_CACHE_DB', config.redis.connections.cache!.database],
    ] as const) {
        if (!Number.isInteger(database) || database < 0) {
            problems.push({
                key: variable,
                message: `${variable} is ${database}, which is not a Redis database. Use a whole number from 0.`,
            })
        }
    }
    const redisPort = config.redis.connections.default!.port
    if (!Number.isInteger(redisPort) || redisPort < 1 || redisPort > 65_535) {
        problems.push({
            key: 'REDIS_PORT',
            message: `REDIS_PORT is ${redisPort}, which is not a port. Use a whole number from 1 to 65535.`,
        })
    }
    if (config.hash.cost === 'low' && environment === 'production') {
        problems.push({
            key: 'HASH_COST',
            message: 'HASH_COST is low while APP_ENV is production. The low preset is for tests only; use standard or high.',
        })
    }
    return { config, problems }
}

/** What RFC 6265 allows in a cookie's name: a token. */
const cookieName = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
/** What RFC 6265 allows in a cookie's Path and Domain: printable ASCII other than ";". */
const cookieAttribute = /^[\x20-\x3a\x3c-\x7e]*$/

/** The session cookie's settings that a browser would misread or refuse, as the http module would refuse them later. */
function sessionCookieProblems(session: SessionConfig): ConfigProblem[] {
    const problems: ConfigProblem[] = []
    const { cookie, path, domain, secure } = session
    if (!cookieName.test(cookie)) {
        problems.push({
            key: 'SESSION_COOKIE',
            message: `SESSION_COOKIE is ${JSON.stringify(cookie)}, which is not a cookie name. Use letters, digits and "-", such as my-shop-session.`,
        })
    }
    if (!path.startsWith('/') || !cookieAttribute.test(path)) {
        problems.push({
            key: 'SESSION_PATH',
            message: `SESSION_PATH is ${JSON.stringify(path)}, which is not a cookie path. Use one that starts with "/" and holds printable ASCII characters other than ";", such as /.`,
        })
    }
    if (domain !== null && !cookieAttribute.test(domain)) {
        problems.push({
            key: 'SESSION_DOMAIN',
            message: `SESSION_DOMAIN is ${JSON.stringify(domain)}, which is not a cookie domain. Use printable ASCII characters other than ";", and write an internationalized domain in punycode (xn--…).`,
        })
    }
    // Cookie name prefixes (RFC 6265bis), which browsers match without regard to case.
    const prefix = /^__host-/i.test(cookie) ? '__Host-' : /^__secure-/i.test(cookie) ? '__Secure-' : null
    if (prefix !== null && !secure) {
        problems.push({
            key: 'SESSION_COOKIE',
            message: `SESSION_COOKIE has the ${prefix} prefix, which browsers accept only on secure cookies. Set SESSION_SECURE_COOKIE=true (and serve the site over https), or rename the cookie.`,
        })
    }
    if (prefix === '__Host-' && domain) {
        problems.push({
            key: 'SESSION_COOKIE',
            message:
                'SESSION_COOKIE has the __Host- prefix, which browsers accept only without a domain. Remove SESSION_DOMAIN, or rename the cookie.',
        })
    }
    if (prefix === '__Host-' && path !== '/') {
        problems.push({
            key: 'SESSION_COOKIE',
            message:
                'SESSION_COOKIE has the __Host- prefix, which browsers accept only with the path "/". Set SESSION_PATH=/, or rename the cookie.',
        })
    }
    return problems
}

/** One Redis connection from the REDIS_ variables, on `database`. */
function redisConnection(env: Env, database: number): RedisConnectionConfig {
    return {
        url: env.string('REDIS_URL') || null,
        host: env.string('REDIS_HOST', '127.0.0.1'),
        port: env.number('REDIS_PORT', 6379),
        username: env.string('REDIS_USERNAME') || null,
        password: env.string('REDIS_PASSWORD') || null,
        database,
        timeout: env.duration('REDIS_TIMEOUT', '5s'),
    }
}

/** The database a REDIS_URL names in its path (`redis://host:6379/2`), if any. */
function redisUrlDatabase(env: Env): number | undefined {
    const url = env.string('REDIS_URL')
    if (!url) return undefined
    try {
        const path = new URL(url).pathname.slice(1)
        return /^\d+$/.test(path) ? Number(path) : undefined
    } catch {
        return undefined
    }
}
