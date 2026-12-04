import type { Password, PasswordHash } from '../hash/index.ts';
export type ColumnKind = 'id' | 'uuid' | 'ulid' | 'foreignId' | 'string' | 'text' | 'integer' | 'float' | 'bigint' | 'decimal' | 'boolean' | 'enum' | 'json' | 'timestamp' | 'date' | 'time' | 'binary' | 'password' | 'encrypted' | 'vector';
/** What a declaration says about its column, read by the model at run time. */
export interface ColumnOptions {
    readonly kind: ColumnKind;
    /** The column accepts NULL. */
    readonly nullable: boolean;
    /** The database has a default, so `create` may leave the column out; the stored value is read back. */
    readonly hasDefault: boolean;
    /** Never serialized. */
    readonly hidden: boolean;
    /** The database's name for the column, when it is not the property's snake_case form. */
    readonly name: string | undefined;
    /** The framework fills the column on create: a UUID or ULID key, or a timestamp. */
    readonly generated: 'uuid' | 'ulid' | 'createdAt' | 'updatedAt' | undefined;
    /** A bigint column read as `bigint`. */
    readonly asBigInt: boolean;
    /** The values of an enum column. */
    readonly values: readonly string[] | undefined;
    /** The length of a vector column. */
    readonly dimensions: number | undefined;
}
declare const types: unique symbol;
/** The types a declaration carries. Only the type system reads them. */
export interface ColumnTypes {
    readonly read: unknown;
    readonly nullable: boolean;
    readonly optional: boolean;
    readonly write: unknown;
    readonly hidden: boolean;
}
/**
 * A column declaration. `Read` is the value a row holds, `Write` what `create` and `update` accept (they differ for
 * passwords). `Optional` columns may be left out of `create`.
 */
export declare class Column<Read, Nullable extends boolean = false, Optional extends boolean = false, Write = Read, Hidden extends boolean = false> {
    readonly [types]: {
        read: Read;
        nullable: Nullable;
        optional: Optional;
        write: Write;
        hidden: Hidden;
    };
    readonly options: ColumnOptions;
    constructor(options: ColumnOptions);
    /** The column accepts NULL: the value type gains `| null`, and `create` may leave it out. */
    nullable(): Column<Read, true, true, Write, Hidden>;
    /** The database has a default: `create` may leave the column out, and the stored value is read back. */
    default(): Column<Read, Nullable, true, Write, Hidden>;
    /** Never sent to the browser or written to JSON. */
    hidden(): Column<Read, Nullable, Optional, Write, true>;
    /** The database's name for the column, when it is not the snake_case form of the property: `named('legacy_title')`. */
    named(name: string): Column<Read, Nullable, Optional, Write, Hidden>;
}
/** A UUID or ULID column, which the framework can fill. */
export declare class KeyColumn extends Column<string> {
    /** The framework fills the column on create (a version 7 UUID, or a ULID), so `create` may leave it out. */
    generated(): Column<string, false, true>;
}
/** A big integer column, read as a number. */
export declare class BigIntColumn extends Column<number> {
    /** Reads the column as a `bigint`, for values beyond 2^53. */
    asBigInt(): Column<bigint>;
}
/** Any column declaration. */
export type AnyColumn = Column<any, boolean, boolean, any, boolean>;
/** A model's columns, by property name. */
export type Columns = Readonly<Record<string, AnyColumn>>;
export declare const column: Readonly<{
    /** The auto-increment primary key. `create` leaves it out. */
    id: () => Column<number, false, true>;
    /** A UUID. `.generated()` has the framework fill it. */
    uuid: () => KeyColumn;
    /** A ULID. `.generated()` has the framework fill it. */
    ulid: () => KeyColumn;
    /** A foreign key to another table's `id`. */
    foreignId: () => Column<number>;
    string: () => Column<string>;
    text: () => Column<string>;
    integer: () => Column<number>;
    float: () => Column<number>;
    /** A big integer, read as a number; a value beyond 2^53 is an error unless `.asBigInt()`. */
    bigint: () => BigIntColumn;
    /** An exact decimal, read as a string so that no digit is lost. */
    decimal: () => Column<string>;
    boolean: () => Column<boolean>;
    /** One of the values: `column.enum(['draft', 'published'])`. Other values are refused on write. */
    enum: <const V extends readonly [string, ...string[]]>(values: V) => Column<V[number]>;
    /** JSON, parsed on read and serialized on write: `column.json<{ theme: string }>()`. */
    json: <T = unknown>() => Column<T>;
    /** An instant, stored in UTC. */
    timestamp: () => Column<Temporal.Instant>;
    date: () => Column<Temporal.PlainDate>;
    time: () => Column<Temporal.PlainTime>;
    binary: () => Column<Uint8Array>;
    /** A password hash. Writes take a `Password`, hashed before it is stored, or a hash. Hidden. */
    password: () => Column<PasswordHash, false, false, Password | PasswordHash, true>;
    /** A value encrypted at rest with the application key. Hidden. */
    encrypted: <T = string>() => Column<T, false, false, T, true>;
    /** A vector of floats (pgvector on PostgreSQL). */
    vector: (dimensions: number) => Column<Float32Array>;
    /** `createdAt` and `updatedAt`, filled by the framework. Spread it: `...column.timestamps()`. */
    timestamps: () => {
        createdAt: Column<Temporal.Instant, false, true>;
        updatedAt: Column<Temporal.Instant, false, true>;
    };
}>;
/** Whether a value is a column declaration. */
export declare function isColumn(value: unknown): value is AnyColumn;
type TypesOf<C> = C extends {
    readonly [types]: infer T extends ColumnTypes;
} ? T : never;
/** The value a row holds for a column. */
export type ReadValue<C> = TypesOf<C> extends {
    read: infer R;
    nullable: infer N;
} ? (N extends true ? R | null : R) : never;
/** The value `create` and `update` accept for a column. */
export type WriteValue<C> = TypesOf<C> extends {
    write: infer W;
    nullable: infer N;
} ? (N extends true ? W | null : W) : never;
/** The columns of a row, read-only: a row changes through `update`, which also writes it. */
export type Row<C extends Columns> = {
    readonly [K in keyof C]: ReadValue<C[K]>;
};
/** The columns `create` may leave out: nullable ones, ones with a default, and ones the framework fills. */
export type OptionalColumn<C extends Columns> = {
    [K in keyof C]: TypesOf<C[K]>['optional'] extends true ? K : never;
}[keyof C];
/** The hidden columns. */
export type HiddenColumn<C extends Columns> = {
    [K in keyof C]: TypesOf<C[K]>['hidden'] extends true ? K : never;
}[keyof C];
/** The columns whose values are numbers, for `increment` and `decrement`. */
export type NumericColumn<C extends Columns> = {
    [K in keyof C]: ReadValue<C[K]> extends number | bigint | null ? K : never;
}[keyof C];
type Simplify<T> = {
    [K in keyof T]: T[K];
} & {};
/** What `create` takes: every required column, and any of the optional ones. Nothing else. */
export type CreateValues<C extends Columns> = Simplify<{
    [K in Exclude<keyof C, OptionalColumn<C>>]: WriteValue<C[K]>;
} & {
    [K in OptionalColumn<C>]?: WriteValue<C[K]>;
}>;
/** What `update` takes: any of the columns. */
export type UpdateValues<C extends Columns> = {
    [K in keyof C]?: WriteValue<C[K]>;
};
export {};
