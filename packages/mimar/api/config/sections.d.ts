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
export interface SessionConfig {
    /** `cookie` (the default: no storage needed), `file`, `memory`, or a driver registered with `app.session().extend()`. */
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
}
/** The framework's configuration. Each subsystem's section is specified with that subsystem. */
export interface Config {
    app: AppConfig;
    server: ServerConfig;
    log: LogConfig;
    hash: HashConfig;
    session: SessionConfig;
}
/** A problem with the configuration that is not a single variable's value. */
export type ConfigProblem = EnvProblem;
/** Builds every framework section from the environment. Problems are collected, never thrown. */
export declare function frameworkConfig(env: Env): {
    config: Config;
    problems: ConfigProblem[];
};
