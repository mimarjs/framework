// Values crossing the boundary between JavaScript and the database. Bound values are converted on the way in
// (Temporal values to text, booleans for databases without them, objects to JSON); result values are converted on the
// way out by the column's declared type (timestamps to `Temporal.Instant`, dates to `PlainDate`, JSON to values).
import { type InspectOptions, inspect } from 'node:util'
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

const zero = 48

/** The number written by the two digits of `text` at `at`, or -1 when they are not digits. */
function twoDigits(text: string, at: number): number {
    const tens = text.charCodeAt(at) - zero
    const ones = text.charCodeAt(at + 1) - zero
    return tens >= 0 && tens <= 9 && ones >= 0 && ones <= 9 ? tens * 10 + ones : -1
}

function daysIn(year: number, month: number): number {
    if (month === 2) return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28
    return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31
}

/**
 * The ISO form `Temporal.Instant#toString()` gives for a timestamp the databases write in UTC
 * (`2026-12-04 10:00:00.1234+00`: a space or `T`, up to nine fractional digits, no zone or `Z`, `+00`, `+00:00`), or
 * null for any other text. Trailing zeros of the fraction are dropped, as Temporal drops them.
 */
export function isoInstantText(text: string): string | null {
    const length = text.length
    if (length < 19 || (text.charCodeAt(10) !== 32 && text.charCodeAt(10) !== 84)) return null
    const year = twoDigits(text, 0) * 100 + twoDigits(text, 2)
    const month = twoDigits(text, 5)
    const day = twoDigits(text, 8)
    if (twoDigits(text, 0) < 0 || twoDigits(text, 2) < 0 || text[4] !== '-' || text[7] !== '-') return null
    if (month < 1 || month > 12 || day < 1 || day > daysIn(year, month)) return null
    const hour = twoDigits(text, 11)
    const minute = twoDigits(text, 14)
    const second = twoDigits(text, 17)
    if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59 || text[13] !== ':' || text[16] !== ':') return null
    let end = length
    if (text.endsWith('+00')) end -= 3
    else if (text.endsWith('+00:00')) end -= 6
    else if (text.endsWith('Z')) end -= 1
    let fraction = ''
    if (end > 19) {
        if (text[19] !== '.' || end === 20 || end - 20 > 9) return null
        let last = 19
        for (let index = 20; index < end; index++) {
            const digit = text.charCodeAt(index) - zero
            if (digit < 0 || digit > 9) return null
            if (digit !== 0) last = index
        }
        if (last > 19) fraction = text.slice(19, last + 1)
    }
    return `${text.slice(0, 10)}T${text.slice(11, 19)}${fraction}Z`
}

/**
 * A timestamp read from the database: a `Temporal.Instant` that keeps its text and parses it the first time a value is
 * asked of it. Writing it (`toString()`, `toJSON()`, a JSON response) uses the text as it is, so a row sent to a client
 * never makes an instant. It is an instance of `Temporal.Instant`, and every method and property of one works on it;
 * Temporal's own functions that take an instant take it as text.
 */
class StoredInstant {
    readonly #iso: string
    #instant: Temporal.Instant | undefined

    constructor(iso: string) {
        this.#iso = iso
    }

    toString(options?: Temporal.InstantToStringOptions): string {
        return options === undefined ? this.#iso : StoredInstant.#value(this).toString(options)
    }

    toJSON(): string {
        return this.#iso
    }

    /** Throws, as every instant's does; this one also says how to format it, since `Intl.DateTimeFormat#format` cannot. */
    valueOf(): never {
        throw new TypeError(
            `${this.#iso} is a Temporal.Instant read from the database. Compare instants with Temporal.Instant.compare() or equals(), and format one with toLocaleString(locales, options); Intl.DateTimeFormat#format takes it as Temporal.Instant.from(value).`,
        )
    }

    static #value(stored: StoredInstant): Temporal.Instant {
        stored.#instant ??= Temporal.Instant.from(stored.#iso)
        return stored.#instant
    }

    static {
        const instant = Temporal.Instant.prototype
        Object.setPrototypeOf(StoredInstant.prototype, instant)
        const value = StoredInstant.#value
        for (const key of Reflect.ownKeys(instant)) {
            if (key === 'constructor' || key === Symbol.toStringTag || key === 'toString' || key === 'toJSON' || key === 'valueOf') continue
            const own = Object.getOwnPropertyDescriptor(instant, key)!
            if (typeof own.value === 'function') {
                const method = own.value as (...args: unknown[]) => unknown
                Object.defineProperty(StoredInstant.prototype, key, {
                    ...own,
                    value: {
                        [key](this: StoredInstant, ...args: unknown[]) {
                            return method.apply(value(this), args)
                        },
                    }[key as string],
                })
            } else if (own.get !== undefined) {
                const get = own.get
                Object.defineProperty(StoredInstant.prototype, key, {
                    ...own,
                    get(this: StoredInstant) {
                        return get.call(value(this))
                    },
                })
            }
        }
        Object.defineProperty(StoredInstant.prototype, 'constructor', { value: Temporal.Instant, writable: true, configurable: true })
        Object.defineProperty(StoredInstant.prototype, inspect.custom, {
            value(this: StoredInstant, depth: number, options: InspectOptions) {
                return inspect(value(this), { ...options, depth })
            },
        })
    }
}

/**
 * Reads a timestamp the database wrote. The usual UTC text becomes an instant that is parsed when it is first used;
 * any other text is parsed now (and throws when it is not a time).
 */
export function readInstant(text: string): Temporal.Instant {
    const iso = isoInstantText(text)
    return iso === null ? parseInstant(text) : (new StoredInstant(iso) as unknown as Temporal.Instant)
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
            return typeof value === 'string' ? readInstant(value) : value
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
