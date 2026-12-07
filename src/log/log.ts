// The logger: structured records, scope fields on every line, redaction, channels, and a fake for tests.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import type { LogConfig, LogLevel } from '../config/index.ts'
import { MimarError } from '../errors/index.ts'
import { activeSpan, context, currentScope, scope, scopeSlot } from '../scope/index.ts'
import { type Clock, type Frozen, formatList } from '../support/index.ts'
import { DailyChannel, NullChannel, StreamChannel } from './channels.ts'
import { formatJson, formatText, type LogChannel, type LogRecord, redact, serializeError } from './record.ts'

const rank: Record<LogLevel, number> = { debug: 0, info: 1, notice: 2, warning: 3, error: 4, critical: 5 }

/**
 * Fields a kernel attaches to every line written in its scope: `{ request: { id, method, path } }`,
 * `{ job: { name, id, attempt } }`, `{ command: { name } }`.
 */
export const logFields = scopeSlot<Readonly<Record<string, unknown>>>('log fields')

export interface Logger {
    debug(message: string, context?: Record<string, unknown>): void
    info(message: string, context?: Record<string, unknown>): void
    notice(message: string, context?: Record<string, unknown>): void
    warning(message: string, context?: Record<string, unknown>): void
    error(message: string, context?: Record<string, unknown>): void
    critical(message: string, context?: Record<string, unknown>): void
}

export type LogChannelFactory = (options: { name: string; basePath: string; clock: Clock }) => LogChannel

export interface LogManagerOptions {
    config: LogConfig | Frozen<LogConfig>
    basePath: string
    clock: Clock
    /** Channels registered by name in providers (`app.log().extend(name, factory)`). */
    custom?: ReadonlyMap<string, LogChannelFactory>
    /** Colour the text format. Defaults to whether standard error is a terminal. */
    colors?: boolean
}

/** One per application. Built at boot from the `log` section; channels open on first use. */
export class LogManager {
    readonly #config: LogConfig | Frozen<LogConfig>
    readonly #options: LogManagerOptions
    readonly #channels = new Map<string, LogChannel>()
    readonly #redact: ReadonlySet<string>
    readonly #colors: boolean
    #fake: LogFake | null = null

    constructor(options: LogManagerOptions) {
        this.#options = options
        this.#config = options.config
        this.#redact = new Set(options.config.redact.map((name) => name.toLowerCase()))
        this.#colors = options.colors ?? process.stderr.isTTY === true
    }

    /** The channel names this manager can write to: built-in and registered. */
    knownChannels(): string[] {
        return ['stderr', 'stdout', 'daily', 'null', ...(this.#options.custom?.keys() ?? [])]
    }

    /** Problems with the configured channels, for the startup checks. */
    problems(): string[] {
        const known = this.knownChannels()
        return this.#config.channels
            .filter((name) => !known.includes(name))
            .map((name) => `LOG_CHANNEL names the channel "${name}", which is not registered. The channels are: ${formatList(known)}.`)
    }

    write(
        level: LogLevel,
        message: string,
        values: Record<string, unknown> = {},
        channels: readonly string[] = this.#config.channels,
    ): void {
        // Nothing is built for a line no channel will write.
        if (
            this.#fake === null &&
            !channels.some((name) => name !== 'null' && rank[level] >= rank[this.#config.channelLevels[name] ?? this.#config.level])
        )
            return
        const record = {
            time: this.#options.clock.now(),
            level,
            message,
            context: redact(values, this.#redact) as Record<string, unknown>,
            scope: this.#scopeFields(),
        }
        if (this.#fake !== null) {
            for (const channel of channels) this.#fake.records.push({ ...record, channel })
            return
        }
        for (const name of channels) {
            const threshold = this.#config.channelLevels[name] ?? this.#config.level
            if (rank[level] < rank[threshold]) continue
            const full: LogRecord = { ...record, channel: name }
            const line =
                this.#config.format === 'json'
                    ? formatJson(full)
                    : formatText(full, this.#colors && (name === 'stderr' || name === 'stdout'))
            this.#channel(name).write(full, line)
        }
    }

    /** A logger that writes only to `name`. */
    channel(name: string): Logger {
        return makeLogger((level, message, values) => this.write(level, message, values, [name]))
    }

    /** Captures records instead of writing them, for this application only. */
    fake(): LogFake {
        this.#fake = new LogFake()
        return this.#fake
    }

    async flush(): Promise<void> {
        for (const channel of this.#channels.values()) await channel.flush?.()
    }

    async close(): Promise<void> {
        for (const channel of this.#channels.values()) await (channel.close ?? channel.flush)?.call(channel)
        this.#channels.clear()
    }

    #channel(name: string): LogChannel {
        let channel = this.#channels.get(name)
        if (channel !== undefined) return channel
        const { basePath, clock, custom } = this.#options
        if (name === 'stderr') channel = new StreamChannel(2)
        else if (name === 'stdout') channel = new StreamChannel(1)
        else if (name === 'null') channel = new NullChannel()
        else if (name === 'daily') channel = new DailyChannel(join(basePath, 'storage', 'logs'), this.#config.dailyDays, clock)
        else {
            const factory = custom?.get(name)
            if (factory === undefined) {
                throw new MimarError(
                    'E_UNKNOWN_LOG_CHANNEL',
                    `There is no log channel named "${name}". The channels are: ${formatList(this.knownChannels())}.`,
                )
            }
            channel = factory({ name, basePath, clock })
        }
        this.#channels.set(name, channel)
        return channel
    }

    #scopeFields(): Record<string, unknown> {
        const current = currentScope()
        // The trace's ids, under the names log tools look for to join a line to its trace.
        const span = activeSpan()
        const trace = span === undefined ? {} : { trace_id: span.traceId, span_id: span.spanId }
        if (current === undefined) return trace
        const fields: Record<string, unknown> = { ...logFields.get(), ...trace }
        const extra = current.values.size > 0 ? context.all() : {}
        if (Object.keys(extra).length > 0) fields.extra = redact(extra, this.#redact)
        return fields
    }
}

function makeLogger(write: (level: LogLevel, message: string, values?: Record<string, unknown>) => void): Logger {
    return Object.freeze({
        debug: (message: string, values?: Record<string, unknown>) => write('debug', message, values),
        info: (message: string, values?: Record<string, unknown>) => write('info', message, values),
        notice: (message: string, values?: Record<string, unknown>) => write('notice', message, values),
        warning: (message: string, values?: Record<string, unknown>) => write('warning', message, values),
        error: (message: string, values?: Record<string, unknown>) => write('error', message, values),
        critical: (message: string, values?: Record<string, unknown>) => write('critical', message, values),
    })
}

type RecordMatch = string | RegExp | ((record: LogRecord) => boolean)

function matches(record: LogRecord, match: RecordMatch): boolean {
    if (typeof match === 'string') return record.message.includes(match)
    if (match instanceof RegExp) return match.test(record.message)
    return match(record)
}

/** What `log.fake()` returns: the captured records and assertions about them. */
export class LogFake {
    readonly records: LogRecord[] = []

    assertLogged(level: LogLevel, match: RecordMatch): void {
        if (this.records.some((record) => record.level === level && matches(record, match))) return
        const seen = this.records.map((record) => `${record.level}: ${record.message}`)
        assert.fail(`Expected a ${level} record matching ${String(match)}. Logged: ${seen.length === 0 ? 'nothing' : seen.join('; ')}.`)
    }

    assertNotLogged(level: LogLevel, match: RecordMatch): void {
        const found = this.records.find((record) => record.level === level && matches(record, match))
        if (found) assert.fail(`Expected no ${level} record matching ${String(match)}, but "${found.message}" was logged.`)
    }

    assertNothingLogged(): void {
        if (this.records.length > 0)
            assert.fail(
                `Expected nothing to be logged, but ${this.records.length} record(s) were: ${this.records.map((record) => record.message).join('; ')}.`,
            )
    }
}

function manager(helper: string): LogManager {
    return scope(helper).app.resolve(LogManager)
}

/** The logger of the current application: `log.info('Order placed', { orderId })`. */
export const log = Object.freeze({
    debug: (message: string, values?: Record<string, unknown>) => manager('log.debug()').write('debug', message, values),
    info: (message: string, values?: Record<string, unknown>) => manager('log.info()').write('info', message, values),
    notice: (message: string, values?: Record<string, unknown>) => manager('log.notice()').write('notice', message, values),
    warning: (message: string, values?: Record<string, unknown>) => manager('log.warning()').write('warning', message, values),
    error: (message: string, values?: Record<string, unknown>) => manager('log.error()').write('error', message, values),
    critical: (message: string, values?: Record<string, unknown>) => manager('log.critical()').write('critical', message, values),
    /** Writes only to the named channel: `log.channel('audit').info(…)`. */
    channel: (name: string): Logger => manager('log.channel()').channel(name),
    /** In tests: capture records instead of writing them. */
    fake: (): LogFake => manager('log.fake()').fake(),
})

export { serializeError }
