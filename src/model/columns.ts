// Column declarations: `column.string().nullable()`. At run time a declaration is plain data (its kind, its database
// name, its modifiers); in the type system it carries what reading the column gives and what writing it accepts.
import type { Password, PasswordHash } from '../hash/index.ts'

export type ColumnKind =
    | 'id'
    | 'uuid'
    | 'ulid'
    | 'foreignId'
    | 'string'
    | 'text'
    | 'integer'
    | 'float'
    | 'bigint'
    | 'decimal'
    | 'boolean'
    | 'enum'
    | 'json'
    | 'timestamp'
    | 'date'
    | 'time'
    | 'binary'
    | 'password'
    | 'encrypted'
    | 'vector'

/** What a declaration says about its column, read by the model at run time. */
export interface ColumnOptions {
    readonly kind: ColumnKind
    /** The column accepts NULL. */
    readonly nullable: boolean
    /** The database has a default, so `create` may leave the column out; the stored value is read back. */
    readonly hasDefault: boolean
    /** Never serialized. */
    readonly hidden: boolean
    /** The database's name for the column, when it is not the property's snake_case form. */
    readonly name: string | undefined
    /** The framework fills the column on create: a UUID or ULID key, or a timestamp. */
    readonly generated: 'uuid' | 'ulid' | 'createdAt' | 'updatedAt' | undefined
    /** A bigint column read as `bigint`. */
    readonly asBigInt: boolean
    /** The values of an enum column. */
    readonly values: readonly string[] | undefined
    /** The length of a vector column. */
    readonly dimensions: number | undefined
}

declare const types: unique symbol

/** The types a declaration carries. Only the type system reads them. */
export interface ColumnTypes {
    readonly read: unknown
    readonly nullable: boolean
    readonly optional: boolean
    readonly write: unknown
    readonly hidden: boolean
}

/**
 * A column declaration. `Read` is the value a row holds, `Write` what `create` and `update` accept (they differ for
 * passwords). `Optional` columns may be left out of `create`.
 */
export class Column<
    Read,
    Nullable extends boolean = false,
    Optional extends boolean = false,
    Write = Read,
    Hidden extends boolean = false,
> {
    declare readonly [types]: { read: Read; nullable: Nullable; optional: Optional; write: Write; hidden: Hidden }
    readonly options: ColumnOptions

    constructor(options: ColumnOptions) {
        this.options = Object.freeze(options)
    }

    /** The column accepts NULL: the value type gains `| null`, and `create` may leave it out. */
    nullable(): Column<Read, true, true, Write, Hidden> {
        return new Column<Read, true, true, Write, Hidden>({ ...this.options, nullable: true })
    }

    /** The database has a default: `create` may leave the column out, and the stored value is read back. */
    default(): Column<Read, Nullable, true, Write, Hidden> {
        return new Column<Read, Nullable, true, Write, Hidden>({ ...this.options, hasDefault: true })
    }

    /** Never sent to the browser or written to JSON. */
    hidden(): Column<Read, Nullable, Optional, Write, true> {
        return new Column<Read, Nullable, Optional, Write, true>({ ...this.options, hidden: true })
    }

    /** The database's name for the column, when it is not the snake_case form of the property: `named('legacy_title')`. */
    named(name: string): Column<Read, Nullable, Optional, Write, Hidden> {
        return new Column<Read, Nullable, Optional, Write, Hidden>({ ...this.options, name })
    }
}

/** A UUID or ULID column, which the framework can fill. */
export class KeyColumn extends Column<string> {
    /** The framework fills the column on create (a version 7 UUID, or a ULID), so `create` may leave it out. */
    generated(): Column<string, false, true> {
        return new Column<string, false, true>({ ...this.options, generated: this.options.kind === 'ulid' ? 'ulid' : 'uuid' })
    }
}

/** A big integer column, read as a number. */
export class BigIntColumn extends Column<number> {
    /** Reads the column as a `bigint`, for values beyond 2^53. */
    asBigInt(): Column<bigint> {
        return new Column<bigint>({ ...this.options, asBigInt: true })
    }
}

/** Any column declaration. */
// biome-ignore lint/suspicious/noExplicitAny: the widest declaration; each model's own columns keep their types
export type AnyColumn = Column<any, boolean, boolean, any, boolean>

/** A model's columns, by property name. */
export type Columns = Readonly<Record<string, AnyColumn>>

const declare = (kind: ColumnKind, extra: Partial<ColumnOptions> = {}): ColumnOptions => ({
    kind,
    nullable: false,
    hasDefault: false,
    hidden: false,
    name: undefined,
    generated: undefined,
    asBigInt: false,
    values: undefined,
    dimensions: undefined,
    ...extra,
})

export const column = Object.freeze({
    /** The auto-increment primary key. `create` leaves it out. */
    id: (): Column<number, false, true> => new Column<number, false, true>(declare('id', { hasDefault: true })),
    /** A UUID. `.generated()` has the framework fill it. */
    uuid: (): KeyColumn => new KeyColumn(declare('uuid')),
    /** A ULID. `.generated()` has the framework fill it. */
    ulid: (): KeyColumn => new KeyColumn(declare('ulid')),
    /** A foreign key to another table's `id`. */
    foreignId: (): Column<number> => new Column<number>(declare('foreignId')),
    string: (): Column<string> => new Column<string>(declare('string')),
    text: (): Column<string> => new Column<string>(declare('text')),
    integer: (): Column<number> => new Column<number>(declare('integer')),
    float: (): Column<number> => new Column<number>(declare('float')),
    /** A big integer, read as a number; a value beyond 2^53 is an error unless `.asBigInt()`. */
    bigint: (): BigIntColumn => new BigIntColumn(declare('bigint')),
    /** An exact decimal, read as a string so that no digit is lost. */
    decimal: (): Column<string> => new Column<string>(declare('decimal')),
    boolean: (): Column<boolean> => new Column<boolean>(declare('boolean')),
    /** One of the values: `column.enum(['draft', 'published'])`. Other values are refused on write. */
    enum: <const V extends readonly [string, ...string[]]>(values: V): Column<V[number]> =>
        new Column<V[number]>(declare('enum', { values: Object.freeze([...values]) })),
    /** JSON, parsed on read and serialized on write: `column.json<{ theme: string }>()`. */
    json: <T = unknown>(): Column<T> => new Column<T>(declare('json')),
    /** An instant, stored in UTC. */
    timestamp: (): Column<Temporal.Instant> => new Column<Temporal.Instant>(declare('timestamp')),
    date: (): Column<Temporal.PlainDate> => new Column<Temporal.PlainDate>(declare('date')),
    time: (): Column<Temporal.PlainTime> => new Column<Temporal.PlainTime>(declare('time')),
    binary: (): Column<Uint8Array> => new Column<Uint8Array>(declare('binary')),
    /** A password hash. Writes take a `Password`, hashed before it is stored, or a hash. Hidden. */
    password: (): Column<PasswordHash, false, false, Password | PasswordHash, true> =>
        new Column<PasswordHash, false, false, Password | PasswordHash, true>(declare('password', { hidden: true })),
    /** A value encrypted at rest with the application key. Hidden. */
    encrypted: <T = string>(): Column<T, false, false, T, true> =>
        new Column<T, false, false, T, true>(declare('encrypted', { hidden: true })),
    /** A vector of floats (pgvector on PostgreSQL). */
    vector: (dimensions: number): Column<Float32Array> => new Column<Float32Array>(declare('vector', { dimensions })),
    /** `createdAt` and `updatedAt`, filled by the framework. Spread it: `...column.timestamps()`. */
    timestamps: (): {
        createdAt: Column<Temporal.Instant, false, true>
        updatedAt: Column<Temporal.Instant, false, true>
    } => ({
        createdAt: new Column<Temporal.Instant, false, true>(declare('timestamp', { generated: 'createdAt' })),
        updatedAt: new Column<Temporal.Instant, false, true>(declare('timestamp', { generated: 'updatedAt' })),
    }),
})

/** Whether a value is a column declaration. */
export function isColumn(value: unknown): value is AnyColumn {
    return value instanceof Column
}

// ── types ────────────────────────────────────────────────────────────────────────────────────────────────────────────

type TypesOf<C> = C extends { readonly [types]: infer T extends ColumnTypes } ? T : never

/** The value a row holds for a column. */
export type ReadValue<C> = TypesOf<C> extends { read: infer R; nullable: infer N } ? (N extends true ? R | null : R) : never

/** The value `create` and `update` accept for a column. */
export type WriteValue<C> = TypesOf<C> extends { write: infer W; nullable: infer N } ? (N extends true ? W | null : W) : never

/** The columns of a row, read-only: a row changes through `update`, which also writes it. */
export type Row<C extends Columns> = { readonly [K in keyof C]: ReadValue<C[K]> }

/** The columns `create` may leave out: nullable ones, ones with a default, and ones the framework fills. */
export type OptionalColumn<C extends Columns> = {
    [K in keyof C]: TypesOf<C[K]>['optional'] extends true ? K : never
}[keyof C]

/** The hidden columns. */
export type HiddenColumn<C extends Columns> = {
    [K in keyof C]: TypesOf<C[K]>['hidden'] extends true ? K : never
}[keyof C]

/** The columns whose values are numbers, for `increment` and `decrement`. */
export type NumericColumn<C extends Columns> = {
    [K in keyof C]: ReadValue<C[K]> extends number | bigint | null ? K : never
}[keyof C]

type Simplify<T> = { [K in keyof T]: T[K] } & {}

/** What `create` takes: every required column, and any of the optional ones. Nothing else. */
export type CreateValues<C extends Columns> = Simplify<
    { [K in Exclude<keyof C, OptionalColumn<C>>]: WriteValue<C[K]> } & { [K in OptionalColumn<C>]?: WriteValue<C[K]> }
>

/** What `update` takes: any of the columns. */
export type UpdateValues<C extends Columns> = { [K in keyof C]?: WriteValue<C[K]> }
