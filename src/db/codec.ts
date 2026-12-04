// Values crossing the boundary between JavaScript and the database. Bound values are converted on the way in
// (Temporal values to text, booleans for databases without them, objects to JSON); result values are converted on the
// way out by the column's declared type (timestamps to `Temporal.Instant`, dates to `PlainDate`, JSON to values).
import { MimarError } from '../errors/index.ts'

/** The column type families the codecs know. */
export type ValueFamily = 'instant' | 'date' | 'time' | 'boolean' | 'json' | 'integer' | 'decimal' | 'binary' | 'text' | 'unknown'

/** Thrown when a value cannot be bound. */
export class UnbindableValueError extends MimarError {
    constructor(position: number, what: string, fix: string) {
        super('E_UNBINDABLE_VALUE', `The value bound at position ${position + 1} is ${what}, which cannot be sent to the database. ${fix}`)
    }
}

/** Thrown when a stored value cannot be read as its column's type (text that is not JSON in a JSON column). */
export class UnreadableValueError extends MimarError {
    constructor(column: string, family: ValueFamily, value: unknown, cause: unknown) {
        const shown = typeof value === 'string' ? JSON.stringify(value.length > 40 ? `${value.slice(0, 40)}…` : value) : String(value)
        super(
            'E_UNREADABLE_VALUE',
            `The column "${column}" holds ${shown}, which cannot be read as ${family === 'json' ? 'JSON' : `a ${family}`} (${(cause as Error)?.message ?? String(cause)}). Fix the stored value, or select the column cast to text.`,
            { cause },
        )
    }
}

/** Converts one result value, naming the column when it cannot be read. */
export function readColumn(column: string, value: unknown, family: ValueFamily): unknown {
    try {
        return readValue(value, family)
    } catch (error) {
        throw new UnreadableValueError(column, family, value, error)
    }
}

/** `2026-12-04 10:00:00.123456`: UTC, microseconds, the same width for every value so text comparison orders them. */
export function formatInstant(instant: Temporal.Instant): string {
    return instant.toString({ fractionalSecondDigits: 6, timeZone: 'UTC' }).slice(0, 26).replace('T', ' ')
}

/** Reads a timestamp written by any of the three databases: with or without `T`, a zone, or fractional seconds. */
export function parseInstant(text: string): Temporal.Instant {
    let value = text.trim().replace(' ', 'T')
    if (!/(Z|[+-]\d\d(:?\d\d)?)$/i.test(value)) value += 'Z'
    else value = value.replace(/([+-]\d\d)$/, '$1:00')
    return Temporal.Instant.from(value)
}

export type BindStyle = {
    /** How a boolean is sent: as itself, or as 1 and 0. */
    readonly booleans: 'native' | 'integer'
    /** How a bigint is sent: as itself, or as decimal text. */
    readonly bigints: 'native' | 'text'
    /** How an instant is sent: the shared text form, or ISO 8601 with `Z`. */
    readonly instants: 'text' | 'iso'
    /** How bytes are sent. */
    readonly binary: 'uint8array' | 'buffer'
}

/** Converts one bound value for a driver. */
export function bindValue(value: unknown, position: number, style: BindStyle): unknown {
    if (value === null) return null
    switch (typeof value) {
        case 'string':
        case 'number':
            if (typeof value === 'number' && !Number.isFinite(value)) {
                throw new UnbindableValueError(position, String(value), 'Databases store finite numbers only; check the calculation.')
            }
            return value
        case 'boolean':
            return style.booleans === 'native' ? value : value ? 1 : 0
        case 'bigint':
            return style.bigints === 'native' ? value : value.toString()
        case 'undefined':
            throw new UnbindableValueError(position, 'undefined', 'Pass null for SQL NULL, or leave the column out.')
        case 'function':
        case 'symbol':
            throw new UnbindableValueError(
                position,
                `a ${typeof value}`,
                'Bind strings, numbers, booleans, Temporal values, bytes or JSON values.',
            )
    }
    if (value instanceof Temporal.Instant) return style.instants === 'iso' ? value.toString() : formatInstant(value)
    if (value instanceof Temporal.ZonedDateTime) return bindValue(value.toInstant(), position, style)
    if (value instanceof Temporal.PlainDate || value instanceof Temporal.PlainTime) return value.toString()
    if (value instanceof Temporal.PlainDateTime) return value.toString({ fractionalSecondDigits: 6 }).replace('T', ' ')
    if (value instanceof Uint8Array) return style.binary === 'buffer' && !Buffer.isBuffer(value) ? Buffer.from(value) : value
    if (value instanceof Date) {
        throw new UnbindableValueError(
            position,
            'a Date',
            'Mimar uses Temporal for times: pass a Temporal.Instant (fromDate(date) converts one).',
        )
    }
    return JSON.stringify(value)
}

/** The family of a column from its declared type name (`timestamp(6)`, `TINYINT(1)`, `jsonb`, `INTEGER`). */
export function familyOf(declared: string | null | undefined): ValueFamily {
    if (!declared) return 'unknown'
    const type = declared.toLowerCase()
    if (type.startsWith('timestamp') || type.startsWith('datetime')) return 'instant'
    if (type === 'date') return 'date'
    if (type.startsWith('time')) return 'time'
    if (type === 'boolean' || type === 'bool' || type === 'tinyint(1)') return 'boolean'
    if (type === 'json' || type === 'jsonb') return 'json'
    if (type.includes('int')) return 'integer'
    if (type.startsWith('decimal') || type.startsWith('numeric')) return 'decimal'
    if (type === 'blob' || type === 'bytea' || type.includes('binary')) return 'binary'
    return 'text'
}

/** Converts one result value of a known family. Values of another shape (a NULL, an expression) pass through. */
export function readValue(value: unknown, family: ValueFamily): unknown {
    if (value === null || value === undefined) return null
    switch (family) {
        case 'instant':
            return typeof value === 'string' ? parseInstant(value) : value
        case 'date':
            return typeof value === 'string' ? Temporal.PlainDate.from(value.slice(0, 10)) : value
        case 'time':
            return typeof value === 'string' ? Temporal.PlainTime.from(value) : value
        case 'boolean':
            if (typeof value === 'number' || typeof value === 'bigint') return Number(value) !== 0
            return value
        case 'json':
            return typeof value === 'string' ? JSON.parse(value) : value
        case 'decimal':
            return typeof value === 'number' || typeof value === 'bigint' ? String(value) : value
        default:
            return safeInteger(value)
    }
}

/** A bigint that fits in a number becomes one; a larger one stays a bigint. */
export function safeInteger(value: unknown): unknown {
    if (typeof value === 'bigint' && value <= BigInt(Number.MAX_SAFE_INTEGER) && value >= BigInt(Number.MIN_SAFE_INTEGER)) {
        return Number(value)
    }
    return value
}
