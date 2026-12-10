// What each framework section holds, for `mimar config:show` and `mimar config:publish`: every setting, the variables it
// is read from and, where the default is not a fixed value, the default in words. Fixed defaults are read from
// frameworkConfig() with nothing set, so they cannot fall behind it, and a test checks the settings and variables here
// against what frameworkConfig() builds and reads.
import { createEnv } from '../env/index.ts'
import { type Config, frameworkConfig } from './sections.ts'

/** One setting: its path in the section, the variables it is read from, and its default in words when that is not a fixed value. */
export type SettingRow = readonly [key: string, variables?: string | null, defaultText?: string]

/** A framework section as `config:show` and `config:publish` describe it. */
export interface SectionDescription {
    readonly name: keyof Config
    /** What the section holds: one sentence, the first line of a published file. */
    readonly summary: string
    /** The guide, for `npx mimar docs <guide>`. */
    readonly guide: string
    /**
     * The settings, by their path in the section. An array's items are written `apps[0].id`. Several variables are
     * separated by commas, the first winning.
     */
    readonly settings: readonly SettingRow[]
    /** Variables the defaults are read with: the WebSocket server describes an application only once REVERB_APP_ID is set. */
    readonly defaultsEnv?: Readonly<Record<string, string>>
    /** The change a published file shows, commented out: what it does, and the lines of code. */
    readonly example: { readonly comment: string; readonly code: readonly string[] }
}

const app: SectionDescription = {
    name: 'app',
    summary: "The application's name, environment, key, URL, time zone and locale.",
    guide: 'configuration',
    settings: [
        ['name', 'APP_NAME'],
        ['environment', 'APP_ENV'],
        ['key', 'APP_KEY', 'unset: `npx mimar key:generate` writes one'],
        ['previousKeys', 'APP_PREVIOUS_KEYS'],
        ['debug', 'APP_DEBUG', 'false (refused in production unless APP_DEBUG_FORCE=true)'],
        ['url', 'APP_URL'],
        ['assetUrl', 'ASSET_URL'],
        ['timeZone', 'APP_TIMEZONE'],
        ['locale', 'APP_LOCALE'],
    ],
    example: {
        comment: "A default of this application's own, which APP_TIMEZONE still overrides:",
        code: ["app.timeZone = env.string('APP_TIMEZONE', 'Europe/Paris')"],
    },
}

const auth: SectionDescription = {
    name: 'auth',
    summary: 'How long "remember me", password reset links and email verification links last.',
    guide: 'authentication',
    settings: [
        ['rememberLifetime', 'AUTH_REMEMBER_LIFETIME'],
        ['resetExpires', 'AUTH_RESET_EXPIRES'],
        ['verifyExpires', 'AUTH_VERIFY_EXPIRES'],
    ],
    example: {
        comment: 'Remember users for 30 days unless AUTH_REMEMBER_LIFETIME says otherwise:',
        code: ["auth.rememberLifetime = env.duration('AUTH_REMEMBER_LIFETIME', '30 days')"],
    },
}

const cache: SectionDescription = {
    name: 'cache',
    summary: 'The cache store, the prefix of its keys, and where each store keeps its entries.',
    guide: 'cache',
    settings: [
        ['store', 'CACHE_STORE'],
        ['prefix', 'CACHE_PREFIX', 'APP_NAME in kebab case, then -cache-'],
        ['memoryLimit', 'CACHE_MEMORY_LIMIT'],
        ['files'],
        ['connection', 'CACHE_CONNECTION', 'unset: the default database connection'],
        ['table', 'CACHE_TABLE'],
        ['redisConnection'],
    ],
    example: {
        comment: 'Keep more entries in the memory store:',
        code: ["cache.memoryLimit = env.number('CACHE_MEMORY_LIMIT', 50_000)"],
    },
}

const database: SectionDescription = {
    name: 'database',
    summary: 'The database connections, and the one used when none is named.',
    guide: 'database',
    settings: [
        ['default'],
        ['connections.default.driver', 'DB_CONNECTION', "sqlite, or DATABASE_URL's scheme"],
        ['connections.default.url', 'DATABASE_URL'],
        ['connections.default.host', 'DB_HOST', "unset: the driver's"],
        ['connections.default.port', 'DB_PORT', "unset: the driver's"],
        ['connections.default.database', 'DB_DATABASE', "unset: the driver's"],
        ['connections.default.username', 'DB_USERNAME', "unset: the driver's"],
        ['connections.default.password', 'DB_PASSWORD'],
        ['connections.default.poolMax', 'DB_POOL_MAX'],
        ['connections.default.poolTimeout', 'DB_POOL_TIMEOUT'],
        ['connections.default.statementTimeout', 'DB_STATEMENT_TIMEOUT'],
        ['connections.default.ssl', 'DB_SSL', 'prefer for a remote host, disable for this machine'],
    ],
    example: {
        comment: "A second connection, used with db.connection('analytics'):",
        code: ["database.connections.analytics = { url: env.required('ANALYTICS_DATABASE_URL') }"],
    },
}

const storage: SectionDescription = {
    name: 'storage',
    summary: 'The disks files are kept on, and the one `storage` uses.',
    guide: 'storage',
    settings: [
        ['default', 'FILESYSTEM_DISK'],
        ['disks.local.driver'],
        ['disks.local.root'],
        ['disks.local.serve'],
        ['disks.public.driver'],
        ['disks.public.root'],
        ['disks.public.url', null, 'APP_URL, then /storage'],
        ['disks.public.serve'],
        ['disks.s3.driver'],
        ['disks.s3.key', 'AWS_ACCESS_KEY_ID'],
        ['disks.s3.secret', 'AWS_SECRET_ACCESS_KEY'],
        ['disks.s3.token', 'AWS_SESSION_TOKEN'],
        ['disks.s3.region', 'AWS_DEFAULT_REGION'],
        ['disks.s3.bucket', 'AWS_BUCKET'],
        ['disks.s3.url', 'AWS_URL'],
        ['disks.s3.endpoint', 'AWS_ENDPOINT'],
        ['disks.s3.usePathStyleEndpoint', 'AWS_USE_PATH_STYLE_ENDPOINT'],
        ['disks.s3.serve'],
    ],
    example: {
        comment: "A disk of its own for uploads, used with storage.disk('uploads'):",
        code: ["storage.disks.uploads = { driver: 'local', root: 'storage/app/uploads', serve: 'signed' }"],
    },
}

const log: SectionDescription = {
    name: 'log',
    summary: 'Where log records go, from which level, and which values they hide.',
    guide: 'logging',
    settings: [
        ['channels', 'LOG_CHANNEL'],
        ['level', 'LOG_LEVEL', 'debug when APP_ENV is local, else info'],
        ['channelLevels', 'LOG_<CHANNEL>_LEVEL', 'none: each channel logs from LOG_LEVEL'],
        ['format', 'LOG_FORMAT', 'text when APP_ENV is local, else json'],
        ['dailyDays', 'LOG_DAILY_DAYS'],
        ['slowQuery', 'LOG_SLOW_QUERY'],
        ['redact', 'LOG_REDACT', 'password, passwordConfirmation, token, secret, authorization, cookie, and the keys in LOG_REDACT'],
    ],
    example: {
        comment: "Hide another key's value in every log record:",
        code: ["log.redact.push('cardNumber')"],
    },
}

const mail: SectionDescription = {
    name: 'mail',
    summary: 'The mailers messages go through, and who sends them.',
    guide: 'mail',
    settings: [
        ['mailer', 'MAIL_MAILER', 'log (array in tests)'],
        ['mailers.smtp.transport'],
        ['mailers.smtp.url', 'MAIL_URL'],
        ['mailers.smtp.scheme', 'MAIL_SCHEME'],
        ['mailers.smtp.host', 'MAIL_HOST'],
        ['mailers.smtp.port', 'MAIL_PORT'],
        ['mailers.smtp.username', 'MAIL_USERNAME'],
        ['mailers.smtp.password', 'MAIL_PASSWORD'],
        ['mailers.smtp.localDomain', 'MAIL_EHLO_DOMAIN'],
        ['mailers.smtp.timeout', 'MAIL_TIMEOUT'],
        ['mailers.resend.transport'],
        ['mailers.resend.key', 'RESEND_API_KEY'],
        ['mailers.ses.transport'],
        ['mailers.ses.key', 'AWS_ACCESS_KEY_ID'],
        ['mailers.ses.secret', 'AWS_SECRET_ACCESS_KEY'],
        ['mailers.ses.token', 'AWS_SESSION_TOKEN'],
        ['mailers.ses.region', 'AWS_DEFAULT_REGION'],
        ['mailers.ses.configurationSet', 'SES_CONFIGURATION_SET'],
        ['mailers.failover.transport'],
        ['mailers.failover.mailers', 'MAIL_FAILOVER'],
        ['mailers.log.transport'],
        ['mailers.array.transport'],
        ['from.address', 'MAIL_FROM_ADDRESS'],
        ['from.name', 'MAIL_FROM_NAME', 'APP_NAME'],
        ['alwaysTo', 'MAIL_ALWAYS_TO'],
        ['queue.connection', 'MAIL_QUEUE_CONNECTION', 'unset: the default queue connection'],
        ['queue.name', 'MAIL_QUEUE', "unset: the connection's queue"],
    ],
    example: {
        comment: "A second mailer, used with mail.mailer('marketing'):",
        code: [
            'mail.mailers.marketing = {',
            "    transport: 'smtp',",
            "    host: env.string('MARKETING_MAIL_HOST', '127.0.0.1'),",
            "    port: env.number('MARKETING_MAIL_PORT', 587),",
            '}',
        ],
    },
}

const queue: SectionDescription = {
    name: 'queue',
    summary: 'The queue connections jobs go to, how long they may run, and where failed jobs and batches are recorded.',
    guide: 'queues',
    settings: [
        ['default', 'QUEUE_CONNECTION', 'database once DATABASE_URL, DB_CONNECTION or DB_DATABASE is set (outside tests), else sync'],
        ['connections.sync.driver'],
        ['connections.sync.queue'],
        ['connections.database.driver'],
        ['connections.database.queue'],
        ['connections.database.connection', 'DB_QUEUE_CONNECTION', 'unset: the default database connection'],
        ['connections.database.table', 'DB_QUEUE_TABLE'],
        ['connections.redis.driver'],
        ['connections.redis.queue', 'REDIS_QUEUE'],
        ['connections.redis.connection', 'REDIS_QUEUE_CONNECTION'],
        ['connections.redis.prefix', null, 'APP_NAME in kebab case, then -queues:'],
        ['connections.redis.blockFor', 'REDIS_QUEUE_BLOCK_FOR', 'unset: the worker polls'],
        ['connections.sqs.driver'],
        ['connections.sqs.queue', 'SQS_QUEUE'],
        ['connections.sqs.prefix', 'SQS_PREFIX'],
        ['connections.sqs.suffix', 'SQS_SUFFIX'],
        ['connections.sqs.wait', 'SQS_WAIT'],
        ['connections.sqs.region', 'AWS_DEFAULT_REGION'],
        ['connections.sqs.key', 'AWS_ACCESS_KEY_ID'],
        ['connections.sqs.secret', 'AWS_SECRET_ACCESS_KEY'],
        ['connections.sqs.token', 'AWS_SESSION_TOKEN'],
        ['connections.null.driver'],
        ['connections.null.queue'],
        ['retryAfter', 'QUEUE_RETRY_AFTER'],
        ['timeoutGrace', 'QUEUE_TIMEOUT_GRACE'],
        ['failed.connection', 'DB_QUEUE_CONNECTION', 'unset: the default database connection'],
        ['failed.table', 'QUEUE_FAILED_TABLE'],
        ['batches.connection', 'DB_QUEUE_CONNECTION', 'unset: the default database connection'],
        ['batches.table'],
    ],
    example: {
        comment: 'For jobs that run up to ten minutes: wait longer before a job is taken to be lost, unless QUEUE_RETRY_AFTER is set:',
        code: ["queue.retryAfter = env.duration('QUEUE_RETRY_AFTER', '11 minutes')"],
    },
}

/** A social login provider's three settings, read from `<PREFIX>_CLIENT_ID`, `<PREFIX>_CLIENT_SECRET` and `<PREFIX>_REDIRECT_URI`. */
function oauthRows(provider: string, prefix: string): SettingRow[] {
    return [
        [`${provider}.clientId`, `${prefix}_CLIENT_ID`, 'unset: the provider is off'],
        [`${provider}.clientSecret`, `${prefix}_CLIENT_SECRET`],
        [`${provider}.redirect`, `${prefix}_REDIRECT_URI`, `unset: /auth/${provider}/callback`],
    ]
}

const services: SectionDescription = {
    name: 'services',
    summary: 'The OAuth clients social login signs users in with.',
    guide: 'socialite',
    settings: [
        ...oauthRows('github', 'GITHUB'),
        ...oauthRows('google', 'GOOGLE'),
        ...oauthRows('microsoft', 'MICROSOFT'),
        ['microsoft.tenant', 'MICROSOFT_TENANT'],
        ...oauthRows('facebook', 'FACEBOOK'),
        ...oauthRows('x', 'X'),
        ...oauthRows('linkedin-openid', 'LINKEDIN_OPENID'),
        ...oauthRows('gitlab', 'GITLAB'),
        ['gitlab.host', 'GITLAB_HOST'],
        ...oauthRows('bitbucket', 'BITBUCKET'),
        ...oauthRows('slack-openid', 'SLACK_OPENID'),
    ],
    example: {
        comment: "The client of a provider added with app.socialite().extend('discord', …):",
        code: [
            'services.discord = {',
            "    clientId: env.string('DISCORD_CLIENT_ID') ?? null,",
            "    clientSecret: env.string('DISCORD_CLIENT_SECRET') ?? null,",
            '    redirect: null,',
            '}',
        ],
    },
}

const session: SectionDescription = {
    name: 'session',
    summary: 'Where sessions are kept, how long they last, and their cookie.',
    guide: 'session',
    settings: [
        ['driver', 'SESSION_DRIVER'],
        ['lifetime', 'SESSION_LIFETIME'],
        ['expireOnClose', 'SESSION_EXPIRE_ON_CLOSE'],
        ['cookie', 'SESSION_COOKIE', 'APP_NAME in kebab case, then -session'],
        ['domain', 'SESSION_DOMAIN'],
        ['path', 'SESSION_PATH'],
        ['secure', 'SESSION_SECURE_COOKIE', 'true when APP_URL starts with https:'],
        ['sameSite', 'SESSION_SAME_SITE'],
        ['files'],
        ['connection', 'SESSION_CONNECTION', 'unset: the default database or Redis connection'],
        ['table', 'SESSION_TABLE'],
    ],
    example: {
        comment: 'Keep idle sessions for 8 hours unless SESSION_LIFETIME says otherwise:',
        code: ["session.lifetime = env.duration('SESSION_LIFETIME', '8 hours')"],
    },
}

const broadcasting: SectionDescription = {
    name: 'broadcasting',
    summary: 'The connections events are broadcast through, and where broadcasts are queued.',
    guide: 'broadcasting',
    settings: [
        ['connection', 'BROADCAST_CONNECTION'],
        ['connections.reverb.driver'],
        ['connections.reverb.appId', 'REVERB_APP_ID'],
        ['connections.reverb.key', 'REVERB_APP_KEY'],
        ['connections.reverb.secret', 'REVERB_APP_SECRET'],
        ['connections.reverb.host', 'REVERB_HOST'],
        ['connections.reverb.port', 'REVERB_PORT'],
        ['connections.reverb.scheme', 'REVERB_SCHEME'],
        ['connections.pusher.driver'],
        ['connections.pusher.appId', 'PUSHER_APP_ID'],
        ['connections.pusher.key', 'PUSHER_APP_KEY'],
        ['connections.pusher.secret', 'PUSHER_APP_SECRET'],
        ['connections.pusher.cluster', 'PUSHER_APP_CLUSTER'],
        ['connections.pusher.host', 'PUSHER_HOST'],
        ['connections.pusher.port', 'PUSHER_PORT'],
        ['connections.pusher.scheme', 'PUSHER_SCHEME'],
        ['connections.log.driver'],
        ['connections.null.driver'],
        ['queue.connection', 'BROADCAST_QUEUE_CONNECTION', 'unset: the default queue connection'],
        ['queue.name', 'BROADCAST_QUEUE', "unset: the connection's queue"],
    ],
    example: {
        comment: 'Queue broadcasts on a queue of their own:',
        code: ["broadcasting.queue.name = env.string('BROADCAST_QUEUE', 'broadcasts')"],
    },
}

const feature: SectionDescription = {
    name: 'feature',
    summary: 'Where feature flag values are kept.',
    guide: 'feature-flags',
    settings: [
        ['store', 'FEATURE_STORE', 'database once DATABASE_URL, DB_CONNECTION or DB_DATABASE is set (outside tests), else memory'],
        ['connection', 'DB_FEATURE_CONNECTION', 'unset: the default database connection'],
        ['table', 'DB_FEATURE_TABLE'],
    ],
    example: {
        comment: 'Keep the values in a table of another name:',
        code: ["feature.table = env.string('DB_FEATURE_TABLE', 'feature_flags')"],
    },
}

const hash: SectionDescription = {
    name: 'hash',
    summary: 'How much work hashing a password takes.',
    guide: 'hashing',
    settings: [['cost', 'HASH_COST']],
    example: {
        comment: 'Hash passwords with the high preset unless HASH_COST says otherwise:',
        code: ["hash.cost = env.enum('HASH_COST', ['low', 'standard', 'high'], 'high')"],
    },
}

const inertia: SectionDescription = {
    name: 'inertia',
    summary: "Inertia's history encryption and server-side rendering.",
    guide: 'inertia',
    settings: [
        ['encryptHistory', 'INERTIA_ENCRYPT_HISTORY'],
        ['ssr', 'INERTIA_SSR'],
        ['ssrWorkers', 'INERTIA_SSR_WORKERS', 'one less than the CPU cores, from 1 to 4'],
        ['ssrTimeout', 'INERTIA_SSR_TIMEOUT'],
        ['ssrBundle', 'INERTIA_SSR_BUNDLE', 'unset: the first of ssr.js, ssr.mjs, app.js and app.mjs in bootstrap/ssr/'],
    ],
    example: {
        comment: 'Give each server render up to 5 seconds:',
        code: ["inertia.ssrTimeout = env.duration('INERTIA_SSR_TIMEOUT', '5s')"],
    },
}

/** A Redis connection's settings, read from the REDIS_ variables, on the database in `variable`. */
function redisRows(connection: string, variable: string, databaseDefault?: string): SettingRow[] {
    const prefix = `connections.${connection}`
    return [
        [`${prefix}.url`, 'REDIS_URL'],
        [`${prefix}.host`, 'REDIS_HOST'],
        [`${prefix}.port`, 'REDIS_PORT'],
        [`${prefix}.username`, 'REDIS_USERNAME'],
        [`${prefix}.password`, 'REDIS_PASSWORD'],
        databaseDefault === undefined ? [`${prefix}.database`, variable] : [`${prefix}.database`, variable, databaseDefault],
        [`${prefix}.timeout`, 'REDIS_TIMEOUT'],
    ]
}

const redis: SectionDescription = {
    name: 'redis',
    summary: 'The Redis connections: `default`, and `cache` for the cache on a database of its own.',
    guide: 'redis',
    settings: [...redisRows('default', 'REDIS_DB', "0, or the database in REDIS_URL's path"), ...redisRows('cache', 'REDIS_CACHE_DB')],
    example: {
        comment: "A connection of its own for counters, on database 2, used with redis.connection('counters'):",
        code: ['redis.connections.counters = { ...redis.connections.default!, database: 2 }'],
    },
}

const reverb: SectionDescription = {
    name: 'reverb',
    summary: 'The WebSocket server of `mimar reverb:start`, and the application it serves.',
    guide: 'websockets',
    defaultsEnv: { REVERB_APP_ID: 'app' },
    settings: [
        ['server.host', 'REVERB_SERVER_HOST'],
        ['server.port', 'REVERB_SERVER_PORT'],
        ['server.path', 'REVERB_SERVER_PATH'],
        ['server.maxRequestSize', 'REVERB_MAX_REQUEST_SIZE'],
        ['server.scaling.enabled', 'REVERB_SCALING_ENABLED'],
        ['server.scaling.channel', 'REVERB_SCALING_CHANNEL'],
        ['server.scaling.connection'],
        ['apps[0].id', 'REVERB_APP_ID', 'unset: no application is served'],
        ['apps[0].key', 'REVERB_APP_KEY'],
        ['apps[0].secret', 'REVERB_APP_SECRET'],
        ['apps[0].allowedOrigins', 'REVERB_APP_ALLOWED_ORIGINS', 'the host of APP_URL'],
        ['apps[0].pingInterval', 'REVERB_APP_PING_INTERVAL'],
        ['apps[0].activityTimeout', 'REVERB_APP_ACTIVITY_TIMEOUT'],
        ['apps[0].maxMessageSize', 'REVERB_APP_MAX_MESSAGE_SIZE'],
        ['apps[0].maxConnections', 'REVERB_APP_MAX_CONNECTIONS', 'unset: no limit'],
        ['apps[0].maxSubscriptions', 'REVERB_APP_MAX_SUBSCRIPTIONS'],
        ['apps[0].acceptClientEventsFrom', 'REVERB_APP_ACCEPT_CLIENT_EVENTS_FROM'],
        ['apps[0].rateLimiting.enabled', 'REVERB_APP_RATE_LIMITING_ENABLED'],
        ['apps[0].rateLimiting.maxAttempts', 'REVERB_APP_RATE_LIMIT_MAX_ATTEMPTS'],
        ['apps[0].rateLimiting.decay', 'REVERB_APP_RATE_LIMIT_DECAY_SECONDS'],
        ['apps[0].rateLimiting.terminate', 'REVERB_APP_RATE_LIMIT_TERMINATE'],
    ],
    example: {
        comment: 'Serve every route under /reverb, behind a proxy:',
        code: ["reverb.server.path = env.string('REVERB_SERVER_PATH', '/reverb')"],
    },
}

const server: SectionDescription = {
    name: 'server',
    summary: 'Where `mimar serve` listens, how many processes it runs, and which proxies it trusts.',
    guide: 'deployment',
    settings: [
        ['host', 'SERVER_HOST'],
        ['port', 'SERVER_PORT'],
        ['shutdownTimeout', 'SERVER_SHUTDOWN_TIMEOUT'],
        ['workers', 'SERVER_WORKERS'],
        ['trustedProxies', 'TRUSTED_PROXIES'],
    ],
    example: {
        comment: 'Trust the load balancers listed in a variable of your own as well:',
        code: ["server.trustedProxies.push(...env.list('LOAD_BALANCERS'))"],
    },
}

const tracing: SectionDescription = {
    name: 'tracing',
    summary: "Where spans are exported, and how they are sampled, from OpenTelemetry's standard variables.",
    guide: 'tracing',
    settings: [
        ['endpoint', 'OTEL_EXPORTER_OTLP_TRACES_ENDPOINT, OTEL_EXPORTER_OTLP_ENDPOINT', 'unset: no spans are exported'],
        ['headers', 'OTEL_EXPORTER_OTLP_TRACES_HEADERS, OTEL_EXPORTER_OTLP_HEADERS'],
        ['disabled', 'OTEL_SDK_DISABLED'],
        ['serviceName', 'OTEL_SERVICE_NAME', 'the service.name in OTEL_RESOURCE_ATTRIBUTES, else APP_NAME'],
        ['resource', 'OTEL_RESOURCE_ATTRIBUTES'],
        ['sampler', 'OTEL_TRACES_SAMPLER'],
        ['ratio', 'OTEL_TRACES_SAMPLER_ARG'],
        ['delay', 'OTEL_BSP_SCHEDULE_DELAY'],
        ['maxQueue', 'OTEL_BSP_MAX_QUEUE_SIZE'],
        ['maxBatch', 'OTEL_BSP_MAX_EXPORT_BATCH_SIZE'],
        ['timeout', 'OTEL_EXPORTER_OTLP_TRACES_TIMEOUT, OTEL_EXPORTER_OTLP_TIMEOUT'],
    ],
    example: {
        comment: 'Name the deployment in every span:',
        code: ["tracing.resource['deployment.environment.name'] = env.string('APP_ENV', 'production')"],
    },
}

const vite: SectionDescription = {
    name: 'vite',
    summary: "Where Vite's development server writes its URL, and where the build goes.",
    guide: 'vite',
    settings: [
        ['hotFile', 'VITE_HOT_FILE'],
        ['buildDirectory', 'VITE_BUILD_DIRECTORY'],
    ],
    example: {
        comment: 'Build into public/assets instead:',
        code: ["vite.buildDirectory = env.string('VITE_BUILD_DIRECTORY', 'assets')"],
    },
}

const workflow: SectionDescription = {
    name: 'workflow',
    summary: 'Where durable workflow runs are kept.',
    guide: 'workflows',
    settings: [
        ['store', 'WORKFLOW_STORE', 'database once DATABASE_URL, DB_CONNECTION or DB_DATABASE is set (outside tests), else memory'],
        ['connection', 'DB_WORKFLOW_CONNECTION', 'unset: the default database connection'],
    ],
    example: {
        comment: "Keep runs on a database connection of their own, named 'workflows' in config/database.ts:",
        code: ["workflow.connection = env.string('DB_WORKFLOW_CONNECTION', 'workflows')"],
    },
}

/**
 * Every framework section: first the ten a new application ships, in the order of Laravel's config files (storage is
 * Laravel's filesystems, log its logging), then the rest.
 */
export const sectionDescriptions: readonly SectionDescription[] = Object.freeze([
    app,
    auth,
    cache,
    database,
    storage,
    log,
    mail,
    queue,
    services,
    session,
    broadcasting,
    feature,
    hash,
    inertia,
    redis,
    reverb,
    server,
    tracing,
    vite,
    workflow,
])

/** Variables read only to check others: APP_DEBUG_FORCE lets APP_DEBUG be true in production. */
export const checkingVariables: readonly string[] = Object.freeze([
    'APP_DEBUG_FORCE',
    'OTEL_EXPORTER_OTLP_PROTOCOL',
    'OTEL_EXPORTER_OTLP_TRACES_PROTOCOL',
])

export function sectionDescription(name: string): SectionDescription | undefined {
    return sectionDescriptions.find((section) => section.name === name)
}

/** The variables a setting is read from, in the order they are tried. */
export function settingVariables(row: SettingRow): string[] {
    const variables = row[1]
    return variables ? variables.split(',').map((variable) => variable.trim()) : []
}

/** `connections.default.url`, `apps[0].id`: a path into a section, written as `config:show` writes it. */
export function settingPath(parent: string, key: string | number): string {
    if (typeof key === 'number') return `${parent}[${key}]`
    return parent === '' ? key : `${parent}.${key}`
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    if (value === null || typeof value !== 'object') return false
    const prototype = Object.getPrototypeOf(value)
    return prototype === Object.prototype || prototype === null
}

/**
 * A section's values as `[path, value]` pairs, in order. A setting the table describes is one pair whatever its value
 * holds (`log.channelLevels`); objects elsewhere are walked, and so are arrays of objects (`apps[0].id`). Other
 * arrays, durations and empty objects are values.
 */
export function settingEntries(value: unknown, settings: readonly SettingRow[] = []): [path: string, value: unknown][] {
    const described = new Set(settings.map((row) => row[0]))
    const entries: [string, unknown][] = []
    const walk = (path: string, inner: unknown) => {
        if (path !== '' && described.has(path)) entries.push([path, inner])
        else if (Array.isArray(inner) && inner.length > 0 && inner.every(isPlainObject)) {
            for (const [index, item] of inner.entries()) walk(settingPath(path, index), item)
        } else if (isPlainObject(inner) && Object.keys(inner).length > 0) {
            for (const [key, item] of Object.entries(inner)) walk(settingPath(path, key), item)
        } else entries.push([path, inner])
    }
    walk('', value)
    return entries
}

/** `20 seconds`, `2 hours`, `400 days`: a duration in its largest whole unit. */
export function formatDuration(duration: Temporal.Duration): string {
    const total = duration.total({ unit: 'milliseconds' })
    if (total === 0) return '0 seconds'
    for (const [unit, size] of [
        ['day', 86_400_000],
        ['hour', 3_600_000],
        ['minute', 60_000],
        ['second', 1000],
    ] as const) {
        if (total % size === 0) {
            const count = total / size
            return `${count} ${unit}${count === 1 ? '' : 's'}`
        }
    }
    return `${total} milliseconds`
}

/** A default as a published file writes it: `unset`, `none`, `20 seconds`, `stderr`. */
function defaultText(value: unknown): string {
    if (value === undefined || value === null || value === '') return 'unset'
    if (value instanceof Temporal.Duration) return formatDuration(value)
    if (Array.isArray(value)) return value.length === 0 ? 'none' : value.join(', ')
    if (isPlainObject(value)) return Object.keys(value).length === 0 ? 'none' : JSON.stringify(value)
    return String(value)
}

/** A section's settings with their variables and defaults, as a published file lists them. */
export function sectionDefaults(section: SectionDescription): { key: string; variables: string[]; default: string }[] {
    const built = frameworkConfig(createEnv({ ...section.defaultsEnv })).config[section.name]
    const values = new Map(settingEntries(built, section.settings))
    return section.settings.map((row) => ({
        key: row[0],
        variables: settingVariables(row),
        default: row[2] ?? defaultText(values.get(row[0])),
    }))
}
