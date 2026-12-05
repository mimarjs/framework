// The environment: where configuration comes from. This module is the only place in the framework that reads
// `process.env` or `.env` files.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseEnv } from 'node:util'
import {
    type DurationInput,
    formatList,
    millisecondsToDuration,
    parseDurationMilliseconds,
    parseSizeBytes,
    type SizeInput,
    truncate,
} from '../support/index.ts'

/** A variable that was set to something its reader could not use. Boot reports all of them together. */
export interface EnvProblem {
    readonly key: string
    readonly message: string
}

/** Typed access to environment variables. An empty value counts as unset. */
export interface Env {
    string(key: string): string | undefined
    string(key: string, fallback: string): string
    number(key: string): number | undefined
    number(key: string, fallback: number): number
    /** Accepts true/false, 1/0, yes/no and on/off, in any case. */
    boolean(key: string, fallback: boolean): boolean
    enum<const V extends readonly string[]>(key: string, values: V, fallback: V[number]): V[number]
    duration(key: string, fallback: DurationInput): Temporal.Duration
    bytes(key: string, fallback: SizeInput): number
    /** A comma-separated list; items are trimmed and empty ones dropped. */
    list(key: string, fallback?: readonly string[]): readonly string[]
    url(key: string): URL | undefined
    url(key: string, fallback: string): URL
    /** A variable the application cannot start without. Missing is a startup problem; until then it reads as ''. */
    required(key: string): string
    has(key: string): boolean
}

export type EnvValues = Readonly<Record<string, string | undefined>>

const secretName = /KEY|SECRET|PASSWORD|TOKEN|CREDENTIAL|PRIVATE|DSN|URL$/i

function shown(key: string, value: string): string {
    return secretName.test(key) ? 'set to a value that' : `"${truncate(value, 60)}", which`
}

/** An `Env` over a fixed set of values, collecting problems instead of throwing. */
export function createEnv(values: EnvValues): Env & { problems(): readonly EnvProblem[] } {
    const problems = new Map<string, EnvProblem>()
    const problem = (key: string, message: string) => {
        if (!problems.has(key)) problems.set(key, { key, message })
    }
    const read = (key: string): string | undefined => {
        const value = values[key]
        return value === undefined || value === '' ? undefined : value
    }

    function toDuration(input: DurationInput): Temporal.Duration {
        if (typeof input !== 'string') return input
        const milliseconds = parseDurationMilliseconds(input)
        if (milliseconds === null) throw new TypeError(`"${input}" is not a duration.`)
        return millisecondsToDuration(milliseconds)
    }

    function toBytes(input: SizeInput): number {
        if (typeof input === 'number') return input
        const bytes = parseSizeBytes(input)
        if (bytes === null) throw new TypeError(`"${input}" is not a size.`)
        return bytes
    }

    const env = {
        string(key: string, fallback?: string) {
            return read(key) ?? fallback
        },
        number(key: string, fallback?: number) {
            const value = read(key)
            if (value === undefined) return fallback
            const number = Number(value)
            if (Number.isFinite(number)) return number
            problem(key, `${key} is ${shown(key, value)} is not a number.`)
            return fallback
        },
        boolean(key: string, fallback: boolean) {
            const value = read(key)
            if (value === undefined) return fallback
            const normalized = value.toLowerCase()
            if (['true', '1', 'yes', 'on'].includes(normalized)) return true
            if (['false', '0', 'no', 'off'].includes(normalized)) return false
            problem(key, `${key} is ${shown(key, value)} is not true or false. Use true or false (1/0, yes/no and on/off also work).`)
            return fallback
        },
        enum<const V extends readonly string[]>(key: string, allowed: V, fallback: V[number]): V[number] {
            const value = read(key)
            if (value === undefined) return fallback
            if ((allowed as readonly string[]).includes(value)) return value
            problem(key, `${key} is ${shown(key, value)} is not allowed. It must be one of: ${formatList(allowed.map(String))}.`)
            return fallback
        },
        duration(key: string, fallback: DurationInput) {
            const value = read(key)
            if (value !== undefined) {
                const milliseconds = parseDurationMilliseconds(value)
                if (milliseconds !== null) return millisecondsToDuration(milliseconds)
                problem(key, `${key} is ${shown(key, value)} is not a duration. Write it like 30s, 5m, 2h, 500ms or "5 minutes".`)
            }
            return toDuration(fallback)
        },
        bytes(key: string, fallback: SizeInput) {
            const value = read(key)
            if (value !== undefined) {
                const bytes = parseSizeBytes(value)
                if (bytes !== null) return bytes
                problem(key, `${key} is ${shown(key, value)} is not a size. Write it like 512kb, 2mb or 1gb, or as a number of bytes.`)
            }
            return toBytes(fallback)
        },
        list(key: string, fallback: readonly string[] = []) {
            const value = read(key)
            if (value === undefined) return fallback
            return Object.freeze(
                value
                    .split(',')
                    .map((item) => item.trim())
                    .filter(Boolean),
            )
        },
        url(key: string, fallback?: string) {
            const value = read(key) ?? fallback
            if (value === undefined) return undefined
            if (URL.canParse(value)) return new URL(value)
            problem(key, `${key} is ${shown(key, value)} is not a URL. Include the scheme, for example http://localhost:8000.`)
            return fallback !== undefined && URL.canParse(fallback) ? new URL(fallback) : undefined
        },
        required(key: string) {
            const value = read(key)
            if (value !== undefined) return value
            problem(key, `${key} is missing. Set it in .env or in the environment.`)
            return ''
        },
        has(key: string) {
            return read(key) !== undefined
        },
        problems() {
            return [...problems.values()]
        },
    }
    return env as Env & { problems(): readonly EnvProblem[] }
}

/**
 * Expands `${NAME}` in the values of an .env file, once, left to right. A reference resolves to the variable from a
 * higher-priority source (the process environment, test overrides) when it is set there, else to an earlier value of
 * the same file, else to ''. `\${` is kept as a literal `${`.
 */
export function interpolate(file: Readonly<Record<string, string>>, higher: EnvValues): Record<string, string> {
    const expanded: Record<string, string> = {}
    for (const [key, raw] of Object.entries(file)) {
        expanded[key] = raw.replace(/(\\?)\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (match, escaped: string, name: string) => {
            if (escaped) return match.slice(1)
            return higher[name] ?? expanded[name] ?? ''
        })
    }
    return expanded
}

/**
 * The environment of this process, for starting another program with it (`schema:dump` runs `pg_dump`, `mimar dev` the
 * server), or to see what started this one (`mimar dev` sets MIMAR_DEV). Configuration never reads it directly: it
 * goes through `resolveEnvironment()`.
 */
export function processEnvironment(): EnvValues {
    return process.env
}

export interface EnvironmentSources {
    /** The application's root folder, where `.env` lives. */
    basePath: string
    /** Values that win over everything: a test's or a fresh application's overrides. */
    overrides?: EnvValues
    /** The process environment. Defaults to `process.env`. */
    processEnv?: EnvValues
}

export interface ResolvedEnvironment {
    readonly values: EnvValues
    /** The .env file that was read, if any. */
    readonly file: string | null
}

/**
 * Merges the sources, lowest priority first: `.env` (or `.env.testing` when APP_ENV is `testing` and that file exists),
 * then the process environment, then the overrides.
 */
export function resolveEnvironment({ basePath, overrides = {}, processEnv = process.env }: EnvironmentSources): ResolvedEnvironment {
    const higher: Record<string, string | undefined> = { ...processEnv }
    for (const [key, value] of Object.entries(overrides)) {
        if (value === undefined) delete higher[key]
        else higher[key] = value
    }

    let fileName: string | null = null
    const defaultFile = join(basePath, '.env')
    const contents = existsSync(defaultFile) ? parseEnv(readFileSync(defaultFile, 'utf8')) : {}
    const appEnv = higher.APP_ENV ?? contents.APP_ENV
    const testingFile = join(basePath, '.env.testing')
    let fileValues: Record<string, string> = {}
    if (appEnv === 'testing' && existsSync(testingFile)) {
        fileName = '.env.testing'
        fileValues = parseEnv(readFileSync(testingFile, 'utf8')) as Record<string, string>
    } else if (existsSync(defaultFile)) {
        fileName = '.env'
        fileValues = contents as Record<string, string>
    }

    const values: Record<string, string | undefined> = { ...interpolate(fileValues, higher), ...higher }
    for (const [key, value] of Object.entries(overrides)) {
        if (value === undefined) delete values[key]
    }
    return { values: Object.freeze(values), file: fileName }
}
