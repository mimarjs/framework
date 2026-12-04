// What the model layer knows about one model's columns: the database name of each property, and how a stored value
// becomes the declared type. Drivers already convert by the database's column types (timestamps, booleans, JSON);
// this adds what only the declaration knows: decryption, big integers, vectors, and values read through expressions.
import { crypt } from '../crypt/index.ts'
import { parseInstant } from '../db/index.ts'
import { snake } from '../str/index.ts'
import type { AnyColumn, ColumnOptions, Columns } from './columns.ts'
import { InvalidModelValueError } from './errors.ts'

export interface ColumnMeta {
    /** The property: `publishedAt`. */
    readonly property: string
    /** The database column: `published_at`. */
    readonly name: string
    readonly options: ColumnOptions
}

export interface ModelMeta {
    readonly table: string
    readonly columns: readonly ColumnMeta[]
    readonly byProperty: ReadonlyMap<string, ColumnMeta>
    readonly byName: ReadonlyMap<string, ColumnMeta>
    readonly hidden: ReadonlySet<string>
}

/** The metadata of a model's columns. Throws when two properties name the same database column. */
export function describeColumns(model: string, table: string, columns: Columns): ModelMeta {
    const list: ColumnMeta[] = []
    const byProperty = new Map<string, ColumnMeta>()
    const byName = new Map<string, ColumnMeta>()
    for (const [property, declaration] of Object.entries(columns) as [string, AnyColumn][]) {
        const name = declaration.options.name ?? snake(property)
        const earlier = byName.get(name)
        if (earlier !== undefined) {
            throw new InvalidModelValueError(
                `${model} declares two properties for the column "${name}" of "${table}": ${earlier.property} and ${property}. Give one of them another column with .named('…').`,
            )
        }
        const meta = Object.freeze({ property, name, options: declaration.options })
        list.push(meta)
        byProperty.set(property, meta)
        byName.set(name, meta)
    }
    return Object.freeze({
        table,
        columns: Object.freeze(list),
        byProperty,
        byName,
        hidden: new Set(list.filter((column) => column.options.hidden).map((column) => column.property)),
    })
}

/**
 * Sets a column's value on a row. A hidden column's property is not enumerable, so JSON, `toWire`, spreading, log lines
 * and `util.inspect` all leave it out, while `row.password` still reads it.
 */
export function setColumn(row: object, column: ColumnMeta, value: unknown): void {
    if (column.options.hidden) Object.defineProperty(row, column.property, { value, writable: true, configurable: true, enumerable: false })
    else (row as Record<string, unknown>)[column.property] = value
}

/** Sets values by property on a row of the model; a property that is not a column is set as it is. */
export function assignColumns(meta: ModelMeta, row: object, values: Readonly<Record<string, unknown>>): void {
    for (const [property, value] of Object.entries(values)) {
        const column = meta.byProperty.get(property)
        if (column === undefined) (row as Record<string, unknown>)[property] = value
        else setColumn(row, column, value)
    }
}

const maxSafe = BigInt(Number.MAX_SAFE_INTEGER)

function integer(model: string, column: ColumnMeta, value: unknown): unknown {
    let whole: bigint
    if (typeof value === 'bigint') whole = value
    else if (typeof value === 'number') {
        if (column.options.asBigInt && Number.isInteger(value)) return BigInt(value)
        return value
    } else if (typeof value === 'string' && /^-?\d+$/.test(value)) whole = BigInt(value)
    else return value
    if (column.options.asBigInt) return whole
    if (whole <= maxSafe && whole >= -maxSafe) return Number(whole)
    throw new InvalidModelValueError(
        `${model}.${column.property} holds ${whole}, which is beyond the integers a JavaScript number holds exactly (2^53). Declare it column.bigint().asBigInt() to read it as a bigint.`,
    )
}

/** A stored value as its column's declared type. */
export function readModelValue(model: string, column: ColumnMeta, value: unknown): unknown {
    if (value === null || value === undefined) return null
    switch (column.options.kind) {
        case 'timestamp':
            return typeof value === 'string' ? parseInstant(value) : value
        case 'date':
            return typeof value === 'string' ? Temporal.PlainDate.from(value.slice(0, 10)) : value
        case 'time':
            return typeof value === 'string' ? Temporal.PlainTime.from(value) : value
        case 'boolean':
            if (typeof value === 'number' || typeof value === 'bigint') return Number(value) !== 0
            if (value === '1' || value === 't' || value === 'true') return true
            if (value === '0' || value === 'f' || value === 'false') return false
            return value
        case 'decimal':
            return typeof value === 'number' || typeof value === 'bigint' ? String(value) : value
        case 'id':
        case 'foreignId':
        case 'integer':
        case 'bigint':
            return integer(model, column, value)
        case 'float':
            return typeof value === 'string' ? Number(value) : value
        case 'encrypted':
            return typeof value === 'string' ? crypt.decrypt(value) : value
        case 'vector':
            if (typeof value === 'string') return Float32Array.from(JSON.parse(value) as number[])
            return Array.isArray(value) ? Float32Array.from(value as number[]) : value
        default:
            return value
    }
}
