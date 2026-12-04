// The framework's configuration sections and how each is read from the environment. Every setting has a default and
// a variable, and the defaults boot with no infrastructure. Later subsystems add their sections here.
import type { Env, EnvProblem } from '../env/index.ts'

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

/** The framework's configuration. Each subsystem's section is specified with that subsystem. */
export interface Config {
    app: AppConfig
    server: ServerConfig
    log: LogConfig
    hash: HashConfig
}

/** A problem with the configuration that is not a single variable's value. */
export type ConfigProblem = EnvProblem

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

    const config: Config = {
        app: {
            name: env.string('APP_NAME', 'Mimar'),
            environment,
            key: env.string('APP_KEY', ''),
            previousKeys: [...env.list('APP_PREVIOUS_KEYS')],
            debug,
            url: env.string('APP_URL', 'http://localhost:8000'),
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
    }
    if (config.hash.cost === 'low' && environment === 'production') {
        problems.push({
            key: 'HASH_COST',
            message: 'HASH_COST is low while APP_ENV is production. The low preset is for tests only; use standard or high.',
        })
    }
    return { config, problems }
}
