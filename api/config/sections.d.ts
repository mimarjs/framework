import type { Env, EnvProblem } from '../env/index.ts';
export type Environment = 'local' | 'testing' | 'staging' | 'production' | (string & {});
export type LogLevel = 'debug' | 'info' | 'notice' | 'warning' | 'error' | 'critical';
export declare const logLevels: readonly LogLevel[];
export type HashCost = 'low' | 'standard' | 'high';
export interface AppConfig {
    name: string;
    environment: Environment;
    /** `base64:` plus 32 random bytes, or '' when missing (a startup problem for anything that needs it). */
    key: string;
    previousKeys: string[];
    debug: boolean;
    url: string;
    /** A prefix for the URLs of built assets, such as a CDN (ASSET_URL), or null. */
    assetUrl: string | null;
    timeZone: string;
    locale: string;
}
export interface ServerConfig {
    host: string;
    port: number;
    shutdownTimeout: Temporal.Duration;
    workers: number | 'auto';
    /** Addresses or CIDR ranges whose X-Forwarded-* headers are trusted; `*` trusts every peer. */
    trustedProxies: string[];
}
export interface LogConfig {
    /** Channel names, written to in order: `stderr`, `stdout`, `daily`, `null`, or a registered custom channel. */
    channels: string[];
    level: LogLevel;
    /** Per-channel minimum levels (LOG_<CHANNEL>_LEVEL). */
    channelLevels: Record<string, LogLevel>;
    format: 'json' | 'text';
    /** How many days of `daily` files are kept. */
    dailyDays: number;
    slowQuery: Temporal.Duration;
    /** Context keys whose values are replaced by `[redacted]` at any depth. */
    redact: string[];
}
export interface HashConfig {
    cost: HashCost;
}
/** One mailer: a transport and its settings. */
export interface MailerConfig {
    /**
     * `log`, `array`, `smtp`, `resend`, `ses`, `failover`, or a transport registered with `app.mail().extend()`. The
     * other keys are the transport's settings.
     */
    transport: string;
    [option: string]: unknown;
}
export interface MailConfig {
    /**
     * The mailer messages go through (MAIL_MAILER): `log` (the default: nothing leaves the machine), `array` (kept in
     * memory; the default in tests), `smtp`, `resend`, `ses`, `failover`, another key of `mailers`, or a transport
     * registered with `app.mail().extend()`.
     */
    mailer: string;
    /** The mailers, by name. */
    mailers: Record<string, MailerConfig>;
    /** The sender of every message that does not name its own. */
    from: {
        address: string;
        name: string;
    };
    /** Every message goes to this one address instead, without cc or bcc: a staging safeguard. */
    alwaysTo: string | null;
    /** Where queued mail goes, unless its mailable says: a queue connection and a queue, or null for the defaults. */
    queue: {
        connection: string | null;
        name: string | null;
    };
}
export interface SessionConfig {
    /**
     * `database` (the default: the table `session.createTable()` makes), `file`, `redis`, `cookie`, `memory`, or a driver
     * registered with `app.session().extend()`. With `cookie` the whole session is in the cookie, so signing out cannot
     * end a copy of it.
     */
    driver: string;
    /** How long an idle session lives. */
    lifetime: Temporal.Duration;
    /** End the session when the browser closes, whatever the lifetime. */
    expireOnClose: boolean;
    /** The cookie's name. */
    cookie: string;
    domain: string | null;
    path: string;
    secure: boolean;
    sameSite: 'lax' | 'strict' | 'none';
    /** Where the `file` driver keeps sessions, relative to the application root. */
    files: string;
    /** The connection the `database` driver (a database connection) or the `redis` driver (a Redis connection) keeps sessions on; null for the default one. */
    connection: string | null;
    /** The table the `database` driver keeps sessions in, made by `session.createTable()` in a migration. */
    table: string;
}
export interface CacheConfig {
    /**
     * The store `cache` uses: `memory` (the default), `file`, `database`, `redis`, `null`, or one registered with
     * `app.cache().extend()`.
     */
    store: string;
    /** Put before every key and lock name, so applications sharing a store keep apart. */
    prefix: string;
    /** How many entries the `memory` store keeps before it drops the least recently used. */
    memoryLimit: number;
    /** Where the `file` store keeps its entries, from the application root. */
    files: string;
    /** The database connection of the `database` store; null for the default connection. */
    connection: string | null;
    /** The table of the `database` store, made by `cache.createTables()`. Its locks are in `<table>_locks`. */
    table: string;
    /** The Redis connection of the `redis` store. */
    redisConnection: string;
}
export interface FeatureConfig {
    /**
     * The store feature values are kept in: `database` once the application names a database (outside tests), else
     * `memory`; or one registered with `app.feature().extend()`.
     */
    store: string;
    /** The database connection of the `database` store; null for the default connection. */
    connection: string | null;
    /** The table of the `database` store, made by `feature.createTable()`. */
    table: string;
}
export interface WorkflowConfig {
    /**
     * The store workflow runs are kept in: `database` once the application names a database (outside tests), else
     * `memory`; or one registered with `app.workflow().extend()`.
     */
    store: string;
    /** The database connection of the `database` store; null for the default connection. */
    connection: string | null;
}
/** How traces are sampled (OTEL_TRACES_SAMPLER): the OpenTelemetry samplers' names. */
export type TraceSampler = 'always_on' | 'always_off' | 'traceidratio' | 'parentbased_always_on' | 'parentbased_always_off' | 'parentbased_traceidratio';
export declare const traceSamplers: readonly TraceSampler[];
/** Tracing, read from OpenTelemetry's standard variables. Spans are exported once an endpoint is set. */
export interface TracingConfig {
    /**
     * Where spans are sent as OTLP over HTTP: OTEL_EXPORTER_OTLP_TRACES_ENDPOINT as it is, or OTEL_EXPORTER_OTLP_ENDPOINT
     * with `/v1/traces` added; null sends none.
     */
    endpoint: string | null;
    /** Headers sent with each export (OTEL_EXPORTER_OTLP_HEADERS, then OTEL_EXPORTER_OTLP_TRACES_HEADERS). */
    headers: Record<string, string>;
    /** OTEL_SDK_DISABLED: no spans, whatever else is set. */
    disabled: boolean;
    /** OTEL_SERVICE_NAME, else the `service.name` of OTEL_RESOURCE_ATTRIBUTES, else APP_NAME. */
    serviceName: string;
    /** OTEL_RESOURCE_ATTRIBUTES: more attributes of the service, such as `deployment.environment.name`. */
    resource: Record<string, string>;
    sampler: TraceSampler;
    /** The share of traces the ratio samplers keep, from 0 to 1 (OTEL_TRACES_SAMPLER_ARG). */
    ratio: number;
    /** Milliseconds between exports (OTEL_BSP_SCHEDULE_DELAY). */
    delay: number;
    /** Spans kept while they wait for an export; past it the oldest are dropped (OTEL_BSP_MAX_QUEUE_SIZE). */
    maxQueue: number;
    /** Spans per export (OTEL_BSP_MAX_EXPORT_BATCH_SIZE). */
    maxBatch: number;
    /** Milliseconds an export may take (OTEL_EXPORTER_OTLP_TRACES_TIMEOUT, OTEL_EXPORTER_OTLP_TIMEOUT). */
    timeout: number;
}
/** A broadcast connection: `driver`, and the driver's own settings. */
export interface BroadcastConnectionConfig {
    /** `reverb`, `pusher`, `log`, `null`, or a driver registered with `app.broadcast().extend()`. */
    driver: string;
    [option: string]: unknown;
}
export interface BroadcastConfig {
    /** The connection broadcasts go through (BROADCAST_CONNECTION): `null` (the default: they go nowhere), `log`, `reverb` or `pusher`. */
    connection: string;
    /** The connections, by name. */
    connections: Record<string, BroadcastConnectionConfig>;
    /** Where broadcasts are queued: a queue connection and a queue; null for the queue's own defaults. */
    queue: {
        connection: string | null;
        name: string | null;
    };
}
/** One application the WebSocket server serves: the credentials it publishes and signs with, and its limits. */
export interface ReverbAppConfig {
    /** The id the application publishes with (REVERB_APP_ID). */
    id: string;
    /** The key browsers connect with (REVERB_APP_KEY). */
    key: string;
    /** The secret that signs published events and subscriptions (REVERB_APP_SECRET). */
    secret: string;
    /**
     * The hosts browsers may connect from (REVERB_APP_ALLOWED_ORIGINS, separated by commas), matched against the host of
     * a connection's Origin header. `*` matches any part of a host, as in `*.example.com`; a lone `*` allows any origin.
     * Default: the host of APP_URL.
     */
    allowedOrigins: string[];
    /** How long a connection may stay silent before the server pings it; it is closed if it stays silent as long again. */
    pingInterval: Temporal.Duration;
    /** How long browsers wait without hearing from the server before they ping it, which the server tells them. */
    activityTimeout: Temporal.Duration;
    /** The largest message a browser may send, in bytes (REVERB_APP_MAX_MESSAGE_SIZE). */
    maxMessageSize: number;
    /** How many connections the application may hold open at once (REVERB_APP_MAX_CONNECTIONS); null for no limit. */
    maxConnections: number | null;
    /** How many channels one connection may subscribe to at once (REVERB_APP_MAX_SUBSCRIPTIONS). Default 100. */
    maxSubscriptions?: number;
    /**
     * Who may send client events, such as Echo's whispers, on private and presence channels
     * (REVERB_APP_ACCEPT_CLIENT_EVENTS_FROM): `members`, the connections subscribed to the channel; `all`, any
     * connection; `none`, nobody. Default: `members`.
     */
    acceptClientEventsFrom: 'members' | 'all' | 'none';
    /** How many messages a connection may send in a window, and what happens to one that sends more. */
    rateLimiting: {
        enabled: boolean;
        maxAttempts: number;
        decay: Temporal.Duration;
        terminate: boolean;
    };
}
/** The WebSocket server of `mimar reverb:start`. */
export interface ReverbConfig {
    server: {
        /** The address it listens on (REVERB_SERVER_HOST). */
        host: string;
        /** The port it listens on (REVERB_SERVER_PORT). */
        port: number;
        /** A prefix for every route, such as `/reverb` behind a proxy (REVERB_SERVER_PATH). */
        path: string;
        /** The largest body an HTTP API request may have, in bytes (REVERB_MAX_REQUEST_SIZE). */
        maxRequestSize: number;
        /**
         * Several server processes serving as one, through Redis: events, client events, presence members and channel
         * counts reach every process (REVERB_SCALING_ENABLED, default false).
         */
        scaling: {
            enabled: boolean;
            /** The Redis pub/sub channel the processes share, and the prefix of their keys (REVERB_SCALING_CHANNEL). */
            channel: string;
            /** The Redis connection of config/redis.ts they use. Default: `default`. */
            connection: string;
        };
    };
    /** The applications it serves: the one in REVERB_APP_* when REVERB_APP_ID is set. */
    apps: ReverbAppConfig[];
}
/** A disk: where files are kept. The driver reads its own settings from the rest. */
export interface StorageDiskConfig {
    /** `local`, `s3`, or one registered with `app.storage().extend()`. */
    driver: string;
    /** The folder (local, from the application root unless absolute) or the prefix in the bucket (s3). */
    root?: string;
    /** Where the disk's files can be read publicly, or null. */
    url?: string | null;
    /**
     * A local disk's files over HTTP: `'public'` serves them to anyone at the path of `url`, `'signed'` only through
     * temporary URLs, false never.
     */
    serve?: 'public' | 'signed' | false;
    [option: string]: unknown;
}
export interface StorageConfig {
    /** The disk `storage` uses (FILESYSTEM_DISK). */
    default: string;
    /** The disks by name: `local`, `public` and `s3` to start with. */
    disks: Record<string, StorageDiskConfig>;
}
/** A queue connection: the driver that keeps its jobs, and where. */
export interface QueueConnectionConfig {
    /** `sync`, `database`, `redis`, `sqs`, `null`, or one registered with `app.queue().extend()`. */
    driver: string;
    /** The queue a job goes on when neither its definition nor its dispatch names one. */
    queue: string;
    /** The `database` driver's database connection (null for the default one), or the `redis` driver's Redis connection. */
    connection?: string | null;
    /** The `database` driver's table, made by `queue.createTables()`. */
    table?: string;
    /**
     * Put before a queue's name: the `redis` driver's key prefix (`myapp-queues:` gives `myapp-queues:default`), or
     * the `sqs` driver's queue URL prefix (`https://sqs.us-east-1.amazonaws.com/123456789012`).
     */
    prefix?: string;
    /** Put after a queue's name by the `sqs` driver: `-production` gives `default-production`. */
    suffix?: string;
    /** How long the `redis` driver's worker waits on Redis for a job when there is none; null to poll instead. */
    blockFor?: Temporal.Duration | null;
    /** How long the `sqs` driver's worker waits on SQS for a job when it works one queue (long polling): at most 20 seconds. */
    wait?: Temporal.Duration;
    /** The `sqs` driver's AWS region, such as `us-east-1`. */
    region?: string;
    /** The `sqs` driver's AWS credentials. */
    key?: string | null;
    secret?: string | null;
    token?: string | null;
}
export interface QueueConfig {
    /** The connection jobs go to unless their definition or dispatch names another (QUEUE_CONNECTION). */
    default: string;
    connections: Record<string, QueueConnectionConfig>;
    /** How long a reserved job may run before it is taken to be lost and reserved again. More than any job's timeout plus the grace. */
    retryAfter: Temporal.Duration;
    /** How long after its timeout a job may still run before its worker stops. */
    timeoutGrace: Temporal.Duration;
    /** Where failed jobs are recorded: a table on a database connection (null for the default). */
    failed: {
        connection: string | null;
        table: string;
    };
    /** Where batches keep their progress: a table on a database connection (null for the default). */
    batches: {
        connection: string | null;
        table: string;
    };
}
export interface RedisConnectionConfig {
    /** A `redis://`, `rediss://` or `unix://` URL; when set, it gives the address and the credentials. */
    url: string | null;
    host: string;
    port: number;
    username: string | null;
    password: string | null;
    /** The database number, from 0. */
    database: number;
    /** How long a command may wait to be sent, while the connection is down, before it fails (REDIS_TIMEOUT). */
    timeout: Temporal.Duration;
}
export interface RedisConfig {
    /** `default` for `redis.connection()`; `cache` for the cache, on its own database. */
    connections: Record<string, RedisConnectionConfig>;
}
export interface ViteConfig {
    /** Where the development server writes its URL, from the project root (VITE_HOT_FILE). */
    hotFile: string;
    /** The build output inside public/ (VITE_BUILD_DIRECTORY). */
    buildDirectory: string;
}
export interface InertiaConfig {
    /** Encrypt every page's entry in the browser history (INERTIA_ENCRYPT_HISTORY). */
    encryptHistory: boolean;
    /** Render a first visit's page on the server (INERTIA_SSR). */
    ssr: boolean;
    /** How many worker threads render pages (INERTIA_SSR_WORKERS). Default: one less than the cores, from 1 to 4. */
    ssrWorkers: number;
    /** How long a render may take before the page goes out for the browser to render (INERTIA_SSR_TIMEOUT). */
    ssrTimeout: Temporal.Duration;
    /** The server bundle, from the project root (INERTIA_SSR_BUNDLE). Null: the first of bootstrap/ssr/ssr.js and the like. */
    ssrBundle: string | null;
}
export interface AuthConfig {
    /** How long a "remember me" cookie keeps a user signed in. */
    rememberLifetime: Temporal.Duration;
    /** How long a password reset link works. */
    resetExpires: Temporal.Duration;
    /** How long an email verification link works. */
    verifyExpires: Temporal.Duration;
    /** How long a password confirmation lasts: `confirmPassword()` asks again after it. */
    passwordTimeout: Temporal.Duration;
}
/** An OAuth client: what a social login provider's developer console gives an application. */
export interface OAuthClientConfig {
    /** The client ID (GITHUB_CLIENT_ID). Null: the provider is not set up, and its sign-in routes answer 404. */
    clientId: string | null;
    /** The client secret (GITHUB_CLIENT_SECRET). */
    clientSecret: string | null;
    /**
     * The callback URL registered with the provider (GITHUB_REDIRECT_URI): a path, or a full URL on this site. Null:
     * `/auth/<provider>/callback`.
     */
    redirect: string | null;
}
/** Credentials for third-party services: the OAuth clients social login signs users in with. */
export interface ServicesConfig {
    github: OAuthClientConfig;
    google: OAuthClientConfig;
    /** `tenant` says who may sign in (MICROSOFT_TENANT): `common` (the default), `organizations`, `consumers` or a tenant ID. */
    microsoft: OAuthClientConfig & {
        tenant: string;
    };
    facebook: OAuthClientConfig;
    x: OAuthClientConfig;
    'linkedin-openid': OAuthClientConfig;
    /** `host` is gitlab.com or a self-managed instance (GITLAB_HOST): `https://gitlab.example.com`. */
    gitlab: OAuthClientConfig & {
        host: string;
    };
    bitbucket: OAuthClientConfig;
    'slack-openid': OAuthClientConfig;
    /** The providers added with `app.socialite().extend()`, by name. */
    [provider: string]: OAuthClientConfig;
}
/** How a database connection uses TLS. `prefer` tries TLS and falls back; `verify-full` also checks the certificate. */
export type SslMode = 'prefer' | 'require' | 'verify-full' | 'disable';
export declare const sslModes: readonly SslMode[];
/** One database connection. Unset fields take the driver's defaults. */
export interface DatabaseConnectionConfig {
    /** `sqlite`, `pgsql`, `mysql` or `mariadb`. Taken from the URL's scheme when there is a URL. */
    driver?: string | undefined;
    /** A full URL (`postgres://user:secret@db.internal:5432/shop`, `sqlite:database/database.sqlite`); wins over the parts below. */
    url?: string | undefined;
    host?: string | undefined;
    port?: number | undefined;
    /** The database name; for SQLite a file path relative to the application root, or `:memory:`. */
    database?: string | undefined;
    username?: string | undefined;
    password?: string | undefined;
    /** Connections per process. */
    poolMax?: number | undefined;
    /** How long a caller waits for a free connection. */
    poolTimeout?: Temporal.Duration | undefined;
    /** How long one statement may run, where the server enforces it (PostgreSQL, MySQL). */
    statementTimeout?: Temporal.Duration | undefined;
    /** Unset: `prefer` for a remote host, `disable` for this machine. */
    ssl?: SslMode | undefined;
    /** Options passed to the driver as they are (`application_name`, `charset`). */
    options?: Record<string, string> | undefined;
}
export interface DatabaseConfig {
    /** The connection used when none is named. */
    default: string;
    /** The connections by name. `default` is built from DATABASE_URL or DB_CONNECTION and the DB_* variables. */
    connections: Record<string, DatabaseConnectionConfig>;
}
/** The framework's configuration. Each subsystem's section is specified with that subsystem. */
export interface Config {
    app: AppConfig;
    server: ServerConfig;
    log: LogConfig;
    hash: HashConfig;
    session: SessionConfig;
    auth: AuthConfig;
    mail: MailConfig;
    broadcasting: BroadcastConfig;
    reverb: ReverbConfig;
    database: DatabaseConfig;
    cache: CacheConfig;
    feature: FeatureConfig;
    workflow: WorkflowConfig;
    tracing: TracingConfig;
    storage: StorageConfig;
    redis: RedisConfig;
    queue: QueueConfig;
    vite: ViteConfig;
    inertia: InertiaConfig;
    services: ServicesConfig;
}
/** A problem with the configuration that is not a single variable's value. */
export type ConfigProblem = EnvProblem;
/** Builds every framework section from the environment. Problems are collected, never thrown. */
export declare function frameworkConfig(env: Env): {
    config: Config;
    problems: ConfigProblem[];
};
