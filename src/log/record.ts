// Log records and the two line formats.
import { styleText } from 'node:util'
import type { LogLevel } from '../config/index.ts'

export interface LogRecord {
    readonly time: Temporal.Instant
    readonly level: LogLevel
    readonly message: string
    /** The record's own context, already redacted. */
    readonly context: Readonly<Record<string, unknown>>
    /** Fields from the scope: the request, job or command, the context values, the trace id. */
    readonly scope: Readonly<Record<string, unknown>>
    readonly channel: string
}

/** A destination for records. Custom channels implement this and are registered by name in a provider. */
export interface LogChannel {
    write(record: LogRecord, formatted: string): void
    flush?(): Promise<void>
    close?(): Promise<void>
}

const levelColors: Record<LogLevel, Parameters<typeof styleText>[0]> = {
    debug: 'gray',
    info: 'cyan',
    notice: 'blue',
    warning: 'yellow',
    error: 'red',
    critical: ['red', 'bold'],
}

/** Turns errors into plain data, with their code, status, context and cause chain. */
export function serializeError(error: unknown, depth = 0): unknown {
    if (!(error instanceof Error)) return error
    const data: Record<string, unknown> = { name: error.name, message: error.message }
    const extra = error as Error & { code?: unknown; status?: unknown; context?: unknown }
    if (extra.code !== undefined) data.code = extra.code
    if (extra.status !== undefined) data.status = extra.status
    if (extra.context !== undefined) data.context = extra.context
    if (error.stack) data.stack = error.stack
    if (error.cause !== undefined && depth < 5) data.cause = serializeError(error.cause, depth + 1)
    if (error instanceof AggregateError) data.errors = error.errors.map((inner) => serializeError(inner, depth + 1))
    return data
}

/** Replaces the values of keys named like secrets with `[redacted]`, at any depth. */
export function redact(value: unknown, names: ReadonlySet<string>, depth = 0): unknown {
    if (depth > 8 || value === null || typeof value !== 'object') return value
    if (value instanceof Error) return redact(serializeError(value), names, depth)
    if (value instanceof Temporal.Instant || value instanceof Date) return value.toString()
    if (typeof (value as { toJSON?: unknown }).toJSON === 'function') return (value as { toJSON(): unknown }).toJSON()
    if (Array.isArray(value)) return value.map((item) => redact(item, names, depth + 1))
    const result: Record<string, unknown> = {}
    for (const [key, inner] of Object.entries(value)) {
        result[key] = names.has(key.toLowerCase()) ? '[redacted]' : redact(inner, names, depth + 1)
    }
    return result
}

function safeJson(value: unknown): string {
    return JSON.stringify(value, (_key, inner: unknown) => (typeof inner === 'bigint' ? inner.toString() : inner))
}

/** One JSON object per line: the format for machines and production. */
export function formatJson(record: LogRecord): string {
    return `${safeJson({
        time: record.time.toString(),
        level: record.level,
        message: record.message,
        ...(Object.keys(record.context).length > 0 ? { context: record.context } : {}),
        ...record.scope,
    })}\n`
}

function inline(value: unknown): string {
    if (typeof value === 'string') return /\s/.test(value) ? JSON.stringify(value) : value
    return safeJson(value)
}

/** Aligned lines for people. Colour only when `colors` is true (a terminal that wants it). */
export function formatText(record: LogRecord, colors: boolean): string {
    const paint = (format: Parameters<typeof styleText>[0], text: string) =>
        colors ? styleText(format, text, { validateStream: false }) : text
    const time = record.time.toString({ smallestUnit: 'millisecond' }).replace('T', ' ').replace('Z', '')
    const fields = Object.entries(record.context)
        .filter(([key]) => key !== 'error')
        .map(([key, value]) => `${key}=${inline(value)}`)
        .join(' ')
    const where = Object.entries(record.scope)
        .map(([key, value]) => `${key}=${inline(value)}`)
        .join(' ')
    const error = record.context.error as { stack?: string; message?: string } | undefined
    const lines = [
        `${paint('gray', time)} ${paint(levelColors[record.level], record.level.toUpperCase().padEnd(8))} ${record.message}${fields ? `  ${paint('gray', fields)}` : ''}${where ? `  ${paint('dim', `[${where}]`)}` : ''}`,
    ]
    if (error?.stack)
        lines.push(
            paint(
                'gray',
                error.stack
                    .split('\n')
                    .map((line) => `    ${line}`)
                    .join('\n'),
            ),
        )
    return `${lines.join('\n')}\n`
}
