// What each framework section holds, for `mimar config:show`: every setting, and the variables it is read from. A test
// checks the settings and variables here against what frameworkConfig() builds and reads, and the files in stubs/config,
// which `mimar config:publish` copies, against frameworkConfig() itself.
import type { Config } from './sections.ts'

/** One setting: its path in the section, and the variables it is read from. */
export type SettingRow = readonly [key: string, variables?: string]

/** A framework section as `config:show` describes it. */
export interface SectionDescription {
    readonly name: keyof Config
    /**
     * The settings, by their path in the section. An array's items are written `apps[0].id`. Several variables are
     * separated by commas, the first winning.
     */
    readonly settings: readonly SettingRow[]
}

const app: SectionDescription = {
    name: 'app',
    settings: [
        ['name', 'APP_NAME'],
        ['environment', 'APP_ENV'],
        ['key', 'APP_KEY'],
        ['previousKeys', 'APP_PREVIOUS_KEYS'],
        ['debug', 'APP_DEBUG'],
        ['url', 'APP_URL'],
        ['assetUrl', 'ASSET_URL'],
        ['timeZone', 'APP_TIMEZONE'],
        ['locale', 'APP_LOCALE'],
    ],
}

const auth: SectionDescription = {
    name: 'auth',
    settings: [
        ['rememberLifetime', 'AUTH_REMEMBER_LIFETIME'],
        ['resetExpires', 'AUTH_RESET_EXPIRES'],
        ['verifyExpires', 'AUTH_VERIFY_EXPIRES'],
        ['passwordTimeout', 'AUTH_PASSWORD_TIMEOUT'],
    ],
}

const cache: SectionDescription = {
    name: 'cache',
    settings: [
        ['store', 'CACHE_STORE'],
        ['prefix', 'CACHE_PREFIX'],
        ['memoryLimit', 'CACHE_MEMORY_LIMIT'],
        ['files'],
        ['connection', 'CACHE_CONNECTION'],
        ['table', 'CACHE_TABLE'],
        ['redisConnection'],
    ],
}

const database: SectionDescription = {
    name: 'database',
    settings: [
        ['default'],
        ['connections.default.driver', 'DB_CONNECTION'],
        ['connections.default.url', 'DATABASE_URL'],
        ['connections.default.host', 'DB_HOST'],
        ['connections.default.port', 'DB_PORT'],
        ['connections.default.database', 'DB_DATABASE'],
        ['connections.default.username', 'DB_USERNAME'],
        ['connections.default.password', 'DB_PASSWORD'],
        ['connections.default.poolMax', 'DB_POOL_MAX'],
        ['connections.default.poolTimeout', 'DB_POOL_TIMEOUT'],
        ['connections.default.statementTimeout', 'DB_STATEMENT_TIMEOUT'],
        ['connections.default.ssl', 'DB_SSL'],
    ],
}

const storage: SectionDescription = {
    name: 'storage',
    settings: [
        ['default', 'FILESYSTEM_DISK'],
        ['disks.local.driver'],
        ['disks.local.root'],
        ['disks.local.serve'],
        ['disks.public.driver'],
        ['disks.public.root'],
        ['disks.public.url'],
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
}

const log: SectionDescription = {
    name: 'log',
    settings: [
        ['channels', 'LOG_CHANNEL'],
        ['level', 'LOG_LEVEL'],
        ['channelLevels', 'LOG_<CHANNEL>_LEVEL'],
        ['format', 'LOG_FORMAT'],
        ['dailyDays', 'LOG_DAILY_DAYS'],
        ['slowQuery', 'LOG_SLOW_QUERY'],
        ['redact', 'LOG_REDACT'],
    ],
}

const mail: SectionDescription = {
    name: 'mail',
    settings: [
        ['mailer', 'MAIL_MAILER'],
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
        ['from.name', 'MAIL_FROM_NAME'],
        ['alwaysTo', 'MAIL_ALWAYS_TO'],
        ['queue.connection', 'MAIL_QUEUE_CONNECTION'],
        ['queue.name', 'MAIL_QUEUE'],
    ],
}

const queue: SectionDescription = {
    name: 'queue',
    settings: [
        ['default', 'QUEUE_CONNECTION'],
        ['connections.sync.driver'],
        ['connections.sync.queue'],
        ['connections.database.driver'],
        ['connections.database.queue'],
        ['connections.database.connection', 'DB_QUEUE_CONNECTION'],
        ['connections.database.table', 'DB_QUEUE_TABLE'],
        ['connections.redis.driver'],
        ['connections.redis.queue', 'REDIS_QUEUE'],
        ['connections.redis.connection', 'REDIS_QUEUE_CONNECTION'],
        ['connections.redis.prefix'],
        ['connections.redis.blockFor', 'REDIS_QUEUE_BLOCK_FOR'],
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
        ['failed.connection', 'DB_QUEUE_CONNECTION'],
        ['failed.table', 'QUEUE_FAILED_TABLE'],
        ['batches.connection', 'DB_QUEUE_CONNECTION'],
        ['batches.table'],
    ],
}

/** A social login provider's three settings, read from `<PREFIX>_CLIENT_ID`, `<PREFIX>_CLIENT_SECRET` and `<PREFIX>_REDIRECT_URI`. */
function oauthRows(provider: string, prefix: string): SettingRow[] {
    return [
        [`${provider}.clientId`, `${prefix}_CLIENT_ID`],
        [`${provider}.clientSecret`, `${prefix}_CLIENT_SECRET`],
        [`${provider}.redirect`, `${prefix}_REDIRECT_URI`],
    ]
}

const services: SectionDescription = {
    name: 'services',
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
}

const session: SectionDescription = {
    name: 'session',
    settings: [
        ['driver', 'SESSION_DRIVER'],
        ['lifetime', 'SESSION_LIFETIME'],
        ['expireOnClose', 'SESSION_EXPIRE_ON_CLOSE'],
        ['cookie', 'SESSION_COOKIE'],
        ['domain', 'SESSION_DOMAIN'],
        ['path', 'SESSION_PATH'],
        ['secure', 'SESSION_SECURE_COOKIE'],
        ['sameSite', 'SESSION_SAME_SITE'],
        ['files'],
        ['connection', 'SESSION_CONNECTION'],
        ['table', 'SESSION_TABLE'],
    ],
}

const broadcasting: SectionDescription = {
    name: 'broadcasting',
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
        ['queue.connection', 'BROADCAST_QUEUE_CONNECTION'],
        ['queue.name', 'BROADCAST_QUEUE'],
    ],
}

const feature: SectionDescription = {
    name: 'feature',
    settings: [
        ['store', 'FEATURE_STORE'],
        ['connection', 'DB_FEATURE_CONNECTION'],
        ['table', 'DB_FEATURE_TABLE'],
    ],
}

const hash: SectionDescription = {
    name: 'hash',
    settings: [['cost', 'HASH_COST']],
}

const inertia: SectionDescription = {
    name: 'inertia',
    settings: [
        ['encryptHistory', 'INERTIA_ENCRYPT_HISTORY'],
        ['ssr', 'INERTIA_SSR'],
        ['ssrWorkers', 'INERTIA_SSR_WORKERS'],
        ['ssrTimeout', 'INERTIA_SSR_TIMEOUT'],
        ['ssrBundle', 'INERTIA_SSR_BUNDLE'],
    ],
}

/** A Redis connection's settings, read from the REDIS_ variables, on the database in `variable`. */
function redisRows(connection: string, variable: string): SettingRow[] {
    const prefix = `connections.${connection}`
    return [
        [`${prefix}.url`, 'REDIS_URL'],
        [`${prefix}.host`, 'REDIS_HOST'],
        [`${prefix}.port`, 'REDIS_PORT'],
        [`${prefix}.username`, 'REDIS_USERNAME'],
        [`${prefix}.password`, 'REDIS_PASSWORD'],
        [`${prefix}.database`, variable],
        [`${prefix}.timeout`, 'REDIS_TIMEOUT'],
    ]
}

const redis: SectionDescription = {
    name: 'redis',
    settings: [...redisRows('default', 'REDIS_DB'), ...redisRows('cache', 'REDIS_CACHE_DB')],
}

const reverb: SectionDescription = {
    name: 'reverb',
    settings: [
        ['server.host', 'REVERB_SERVER_HOST'],
        ['server.port', 'REVERB_SERVER_PORT'],
        ['server.path', 'REVERB_SERVER_PATH'],
        ['server.maxRequestSize', 'REVERB_MAX_REQUEST_SIZE'],
        ['server.scaling.enabled', 'REVERB_SCALING_ENABLED'],
        ['server.scaling.channel', 'REVERB_SCALING_CHANNEL'],
        ['server.scaling.connection'],
        ['apps[0].id', 'REVERB_APP_ID'],
        ['apps[0].key', 'REVERB_APP_KEY'],
        ['apps[0].secret', 'REVERB_APP_SECRET'],
        ['apps[0].allowedOrigins', 'REVERB_APP_ALLOWED_ORIGINS'],
        ['apps[0].pingInterval', 'REVERB_APP_PING_INTERVAL'],
        ['apps[0].activityTimeout', 'REVERB_APP_ACTIVITY_TIMEOUT'],
        ['apps[0].maxMessageSize', 'REVERB_APP_MAX_MESSAGE_SIZE'],
        ['apps[0].maxConnections', 'REVERB_APP_MAX_CONNECTIONS'],
        ['apps[0].maxSubscriptions', 'REVERB_APP_MAX_SUBSCRIPTIONS'],
        ['apps[0].acceptClientEventsFrom', 'REVERB_APP_ACCEPT_CLIENT_EVENTS_FROM'],
        ['apps[0].rateLimiting.enabled', 'REVERB_APP_RATE_LIMITING_ENABLED'],
        ['apps[0].rateLimiting.maxAttempts', 'REVERB_APP_RATE_LIMIT_MAX_ATTEMPTS'],
        ['apps[0].rateLimiting.decay', 'REVERB_APP_RATE_LIMIT_DECAY_SECONDS'],
        ['apps[0].rateLimiting.terminate', 'REVERB_APP_RATE_LIMIT_TERMINATE'],
    ],
}

const server: SectionDescription = {
    name: 'server',
    settings: [
        ['host', 'SERVER_HOST'],
        ['port', 'SERVER_PORT'],
        ['shutdownTimeout', 'SERVER_SHUTDOWN_TIMEOUT'],
        ['workers', 'SERVER_WORKERS'],
        ['trustedProxies', 'TRUSTED_PROXIES'],
    ],
}

const tracing: SectionDescription = {
    name: 'tracing',
    settings: [
        ['endpoint', 'OTEL_EXPORTER_OTLP_TRACES_ENDPOINT, OTEL_EXPORTER_OTLP_ENDPOINT'],
        ['headers', 'OTEL_EXPORTER_OTLP_TRACES_HEADERS, OTEL_EXPORTER_OTLP_HEADERS'],
        ['disabled', 'OTEL_SDK_DISABLED'],
        ['serviceName', 'OTEL_SERVICE_NAME'],
        ['resource', 'OTEL_RESOURCE_ATTRIBUTES'],
        ['sampler', 'OTEL_TRACES_SAMPLER'],
        ['ratio', 'OTEL_TRACES_SAMPLER_ARG'],
        ['delay', 'OTEL_BSP_SCHEDULE_DELAY'],
        ['maxQueue', 'OTEL_BSP_MAX_QUEUE_SIZE'],
        ['maxBatch', 'OTEL_BSP_MAX_EXPORT_BATCH_SIZE'],
        ['timeout', 'OTEL_EXPORTER_OTLP_TRACES_TIMEOUT, OTEL_EXPORTER_OTLP_TIMEOUT'],
    ],
}

const vite: SectionDescription = {
    name: 'vite',
    settings: [
        ['hotFile', 'VITE_HOT_FILE'],
        ['buildDirectory', 'VITE_BUILD_DIRECTORY'],
    ],
}

const workflow: SectionDescription = {
    name: 'workflow',
    settings: [
        ['store', 'WORKFLOW_STORE'],
        ['connection', 'DB_WORKFLOW_CONNECTION'],
    ],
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
