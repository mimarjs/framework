// Plain data as text: what the cache stores, and what queue payloads carry. JSON, plus `Temporal` values that come
// back as the same kind of value. Anything else (a class instance, a function, a bigint, a cycle) is refused before
// anything is written, with the path to it, because it would not come back as itself.

/**
 * Objects that are not plain data but can say what they are, for the refusal's message. Model instances implement
 * it, so a model in a cached value or a job payload is named as one.
 */
export const plainDataKey = Symbol.for('mimar.plainData')

/** What an object implementing `plainDataKey` says it is: a model, with its class name. */
export interface PlainDataDescription {
    readonly kind: 'model'
    readonly name: string
}

/** Thrown by `encodePlainData`; the caller turns it into its own message (a cache value, a job payload). */
export class NotPlainDataError extends Error {
    /** Where the value is, such as `post` or `items[2].author`; '' for the value itself. */
    readonly path: string
    /** What was found there, for a sentence: `a Map`, `a function`, `a bigint`. */
    readonly found: string
    /** Set when the value is a model instance: its class name. */
    readonly model: string | null

    constructor(path: string, found: string, model: string | null = null) {
        super(`${path === '' ? 'The value' : `\`${path}\``} is ${found}, which is not plain data.`)
        this.path = path
        this.found = found
        this.model = model
    }
}

/** The key that marks an encoded value that JSON alone cannot carry. */
const tag = '$mimar'

const temporalKinds = {
    Instant: Temporal.Instant,
    ZonedDateTime: Temporal.ZonedDateTime,
    PlainDate: Temporal.PlainDate,
    PlainTime: Temporal.PlainTime,
    PlainDateTime: Temporal.PlainDateTime,
    PlainYearMonth: Temporal.PlainYearMonth,
    PlainMonthDay: Temporal.PlainMonthDay,
    Duration: Temporal.Duration,
} as const

type TemporalKind = keyof typeof temporalKinds

function temporalKind(value: object): TemporalKind | null {
    for (const [kind, type] of Object.entries(temporalKinds)) if (value instanceof type) return kind as TemporalKind
    return null
}

function child(path: string, key: string | number): string {
    if (typeof key === 'number') return `${path}[${key}]`
    const name = /^[A-Za-z_$][\w$]*$/.test(key) ? key : JSON.stringify(key)
    if (path === '') return name.startsWith('"') ? `[${name}]` : name
    return name.startsWith('"') ? `${path}[${name}]` : `${path}.${name}`
}

function describe(value: unknown): string {
    if (value === undefined) return 'undefined'
    if (typeof value === 'function') return 'a function'
    if (typeof value === 'symbol') return 'a symbol'
    if (typeof value === 'bigint') return 'a bigint'
    if (typeof value === 'number') return String(value)
    const name = (value as { constructor?: { name?: unknown } }).constructor?.name
    return typeof name === 'string' && name !== '' ? `a ${name}` : 'an object with a custom prototype'
}

/** Sets an own property, even one named `__proto__`, which plain assignment would take as the prototype. */
function setOwn(target: Record<string, unknown>, key: string, value: unknown): void {
    if (key === '__proto__') Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true })
    else target[key] = value
}

/** Whether `value` is an object JSON can carry as it is: made by `{}` or `Object.create(null)`. */
function isPlainObject(value: object): value is Record<string, unknown> {
    const prototype = Object.getPrototypeOf(value) as unknown
    return prototype === Object.prototype || prototype === null
}

/** The JSON-ready form of `value`, or a NotPlainDataError naming where it is not plain data. */
function encode(value: unknown, path: string, ancestors: Set<object>): unknown {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
    if (typeof value === 'number') {
        if (Number.isFinite(value)) return value
        throw new NotPlainDataError(path, describe(value))
    }
    if (typeof value !== 'object') throw new NotPlainDataError(path, describe(value))
    if (ancestors.has(value)) throw new NotPlainDataError(path, 'a reference back to a value that contains it')
    const kind = temporalKind(value)
    if (kind !== null) return { [tag]: kind, value: (value as Temporal.Instant).toString() }
    const description = (value as { [plainDataKey]?: () => PlainDataDescription })[plainDataKey]
    if (typeof description === 'function') {
        const { name } = description.call(value)
        throw new NotPlainDataError(path, `a ${name} model`, name)
    }
    ancestors.add(value)
    try {
        if (Array.isArray(value)) {
            if (Object.getPrototypeOf(value) !== Array.prototype) throw new NotPlainDataError(path, describe(value))
            const items = new Array<unknown>(value.length)
            for (let index = 0; index < value.length; index++) {
                const item: unknown = value[index]
                items[index] = item === undefined ? null : encode(item, child(path, index), ancestors)
            }
            return items
        }
        if (!isPlainObject(value)) throw new NotPlainDataError(path, describe(value))
        const result: Record<string, unknown> = {}
        for (const key of Object.keys(value)) {
            const item = value[key]
            if (item === undefined) continue
            setOwn(result, key, encode(item, child(path, key), ancestors))
        }
        return Object.hasOwn(result, tag) ? { [tag]: 'object', value: result } : result
    } finally {
        ancestors.delete(value)
    }
}

/**
 * Encodes plain data as text: `null`, booleans, finite numbers, strings, arrays, objects made by `{}`, and `Temporal`
 * values. Keys whose value is `undefined` are left out and `undefined` array items become `null`, as in JSON.
 * Anything else throws NotPlainDataError naming where it is.
 */
export function encodePlainData(value: unknown): string {
    if (value === undefined) throw new NotPlainDataError('', 'undefined')
    return JSON.stringify(encode(value, '', new Set()))
}

function revive(value: unknown): unknown {
    if (value === null || typeof value !== 'object') return value
    if (Array.isArray(value)) return value.map(revive)
    const record = value as Record<string, unknown>
    const kind = record[tag]
    if (typeof kind === 'string') {
        if (kind === 'object') return reviveObject(record.value as Record<string, unknown>)
        const type = temporalKinds[kind as TemporalKind]
        if (type !== undefined && typeof record.value === 'string') return type.from(record.value)
    }
    return reviveObject(record)
}

function reviveObject(record: Record<string, unknown>): Record<string, unknown> {
    const result: Record<string, unknown> = {}
    for (const key of Object.keys(record)) setOwn(result, key, revive(record[key]))
    return result
}

/** Reads text written by `encodePlainData`, with its `Temporal` values revived. */
export function decodePlainData(text: string): unknown {
    return revive(JSON.parse(text))
}
