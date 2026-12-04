import { type Sql } from '../db/index.ts';
import { MimarError } from '../errors/index.ts';
/** A definition the schema builder cannot use: a bad name, a missing argument, a modifier in the wrong place. */
export declare class SchemaDefinitionError extends MimarError {
    constructor(message: string);
}
export type ColumnType = 'tinyInteger' | 'smallInteger' | 'integer' | 'bigInteger' | 'decimal' | 'float' | 'double' | 'boolean' | 'string' | 'char' | 'text' | 'mediumText' | 'longText' | 'enum' | 'json' | 'jsonb' | 'date' | 'time' | 'timestamp' | 'binary' | 'uuid' | 'ulid' | 'vector';
/** A value a column can default to. An `Sql` fragment is an expression: `default(sql\`(lower('X'))\`)`. */
export type DefaultValue = string | number | bigint | boolean | null | Temporal.Instant | Temporal.ZonedDateTime | Temporal.PlainDate | Temporal.PlainTime | Temporal.PlainDateTime | readonly unknown[] | {
    readonly [key: string]: unknown;
} | Sql;
/** What a column defaults to: a value, an expression, or the current date or time. */
export type ColumnDefault = {
    readonly kind: 'value';
    readonly value: Exclude<DefaultValue, Sql>;
} | {
    readonly kind: 'sql';
    readonly sql: Sql;
} | {
    readonly kind: 'current';
};
/** One column, as plain data. */
export interface ColumnSpec {
    readonly name: string;
    readonly type: ColumnType;
    /** `string` and `char`. */
    readonly length?: number;
    /** Digits of a `decimal`; fractional-second digits of a `time` or `timestamp`. */
    readonly precision?: number;
    /** Digits after the point of a `decimal`. */
    readonly scale?: number;
    /** The values of an `enum`. */
    readonly values?: readonly string[];
    /** The dimensions of a `vector`. */
    readonly dimensions?: number;
    readonly unsigned: boolean;
    /** The table's generated key (`id()`): an auto-incrementing primary key. */
    readonly autoIncrement: boolean;
    readonly nullable: boolean;
    readonly default?: ColumnDefault;
    readonly comment?: string;
    /** MySQL only: the column it is placed after when added. */
    readonly after?: string;
    /** `change()`: the column exists and is redefined. */
    readonly change: boolean;
}
export type IndexKind = 'index' | 'unique' | 'primary' | 'fullText';
export interface IndexSpec {
    readonly kind: IndexKind;
    readonly name: string;
    readonly columns: readonly string[];
    /** Full-text indexes on PostgreSQL: the text search configuration. */
    readonly language: string;
}
export type ForeignKeyAction = 'cascade' | 'restrict' | 'set null' | 'no action';
export interface ForeignKeySpec {
    readonly name: string;
    readonly columns: readonly string[];
    readonly references: readonly string[];
    readonly on: string;
    readonly onDelete: ForeignKeyAction | null;
    readonly onUpdate: ForeignKeyAction | null;
    /** `constrained()` chose the table from the column's name, so the builder checks that it exists. */
    readonly guessed: boolean;
}
/** One change to a table, in the order the callback asked for it. */
export type SchemaCommand = {
    readonly type: 'column';
    readonly column: ColumnSpec;
} | {
    readonly type: 'renameColumn';
    readonly from: string;
    readonly to: string;
} | {
    readonly type: 'dropColumn';
    readonly columns: readonly string[];
} | {
    readonly type: 'index';
    readonly index: IndexSpec;
} | {
    readonly type: 'dropIndex';
    readonly kind: IndexKind;
    readonly name: string;
} | {
    readonly type: 'renameIndex';
    readonly from: string;
    readonly to: string;
} | {
    readonly type: 'foreign';
    readonly foreign: ForeignKeySpec;
} | {
    readonly type: 'dropForeign';
    readonly name: string;
};
/** What a callback asked for: the table and its commands, columns first. */
export interface SchemaPlan {
    readonly table: string;
    readonly mode: 'create' | 'alter';
    readonly commands: readonly SchemaCommand[];
}
/** The name the builder gives an index or a foreign key: `posts_user_id_published_at_index`, `users_email_unique`. */
export declare function indexName(table: string, suffix: string, columns: readonly string[]): string;
export declare function checkName(name: unknown, what: string): string;
type MutableSpec = {
    -readonly [K in keyof ColumnSpec]: ColumnSpec[K];
};
/** One column of a Blueprint. Its modifiers return the column, so they chain: `table.string('slug').nullable().unique()`. */
export declare class ColumnDefinition {
    #private;
    protected readonly blueprint: Blueprint;
    constructor(blueprint: Blueprint, spec: MutableSpec);
    get name(): string;
    /** The column as plain data, once the callback has finished. */
    get spec(): ColumnSpec;
    /** Allows NULL. Columns are NOT NULL unless this is called. */
    nullable(nullable?: boolean): this;
    /** The value a row gets when an insert leaves the column out: a value, or an expression as `sql\`…\``. */
    default(value: DefaultValue): this;
    /** Defaults to the current time (a `timestamp`) or date (a `date`), in UTC. */
    useCurrent(): this;
    /** No negative values (MySQL; the other databases have no unsigned types and ignore it). */
    unsigned(): this;
    /** A unique index on this column alone. */
    unique(name?: string): this;
    /** An index on this column alone. */
    index(name?: string): this;
    /** Makes this column the primary key. */
    primary(): this;
    /** A comment stored with the column (PostgreSQL and MySQL; SQLite has none and ignores it). */
    comment(text: string): this;
    /** MySQL only: adds the column after `column` instead of last. Elsewhere it goes last. */
    after(column: string): this;
    /** Redefines an existing column with this definition: type, nullability, default and comment. */
    change(): this;
}
/** A foreign key column: `table.foreignId('user_id').constrained().cascadeOnDelete()`. */
export declare class ForeignIdColumnDefinition extends ColumnDefinition {
    /**
     * A foreign key to `table`'s `column`. Without a table, the table is the column's name without `_id` plus `s`
     * (`user_id` → `users`): the framework never pluralizes otherwise, so name the table when that guess is wrong.
     */
    constrained(table?: string, column?: string, name?: string): ForeignKeyDefinition;
}
/** A foreign key: `table.foreign('author_id').references('id').on('users').nullOnDelete()`. */
export declare class ForeignKeyDefinition {
    #private;
    constructor(spec: {
        -readonly [K in keyof ForeignKeySpec]: ForeignKeySpec[K];
    });
    get spec(): ForeignKeySpec;
    /** The referenced columns. */
    references(columns: string | readonly string[]): this;
    /** The referenced table. */
    on(table: string, guessed?: boolean): this;
    /** Deleting the referenced row deletes this one. */
    cascadeOnDelete(): this;
    /** A referenced row cannot be deleted while this one points at it. */
    restrictOnDelete(): this;
    /** Deleting the referenced row sets this column to NULL (make it nullable()). */
    nullOnDelete(): this;
    /** Changing the referenced key changes this column too. */
    cascadeOnUpdate(): this;
}
/**
 * A table's columns, indexes and foreign keys. Column names here are the database's snake_case names: a migration
 * describes the database, not the model.
 */
export declare class Blueprint {
    #private;
    readonly table: string;
    readonly mode: 'create' | 'alter';
    constructor(table: string, mode: 'create' | 'alter');
    /** The generated key: an auto-incrementing big integer primary key. */
    id(name?: string): ColumnDefinition;
    /** A UUID, as text in a column sized for one (PostgreSQL's `uuid` type). */
    uuid(name?: string): ColumnDefinition;
    /** A ULID: 26 characters. */
    ulid(name?: string): ColumnDefinition;
    /** A column for another table's `id()`: chain `.constrained()` for the foreign key. */
    foreignId(name: string): ForeignIdColumnDefinition;
    /** A column for another table's UUID key. */
    foreignUuid(name: string): ForeignIdColumnDefinition;
    /** A column for another table's ULID key. */
    foreignUlid(name: string): ForeignIdColumnDefinition;
    /** Text up to `length` characters. */
    string(name: string, length?: number): ColumnDefinition;
    /** Text of exactly `length` characters. */
    char(name: string, length?: number): ColumnDefinition;
    text(name: string): ColumnDefinition;
    /** Text up to 16 MB on MySQL; `text` elsewhere. */
    mediumText(name: string): ColumnDefinition;
    /** Text up to 4 GB on MySQL; `text` elsewhere. */
    longText(name: string): ColumnDefinition;
    integer(name: string): ColumnDefinition;
    bigInteger(name: string): ColumnDefinition;
    smallInteger(name: string): ColumnDefinition;
    tinyInteger(name: string): ColumnDefinition;
    unsignedInteger(name: string): ColumnDefinition;
    unsignedBigInteger(name: string): ColumnDefinition;
    unsignedSmallInteger(name: string): ColumnDefinition;
    unsignedTinyInteger(name: string): ColumnDefinition;
    /** An exact number: `precision` digits, `scale` of them after the point. Read back as a string. */
    decimal(name: string, precision?: number, scale?: number): ColumnDefinition;
    /** A single-precision floating-point number. */
    float(name: string): ColumnDefinition;
    /** A double-precision floating-point number. */
    double(name: string): ColumnDefinition;
    boolean(name: string): ColumnDefinition;
    /** One of `values`, checked by the database. */
    enum(name: string, values: readonly string[]): ColumnDefinition;
    json(name: string): ColumnDefinition;
    /** JSON stored parsed (PostgreSQL's `jsonb`); `json` elsewhere. */
    jsonb(name: string): ColumnDefinition;
    date(name: string): ColumnDefinition;
    /** A time of day, with `precision` fractional-second digits. */
    time(name: string, precision?: number): ColumnDefinition;
    /** An instant, stored in UTC, with `precision` fractional-second digits (microseconds by default). */
    timestamp(name: string, precision?: number): ColumnDefinition;
    /** `created_at` and `updated_at`, both defaulting to the current time. The models fill them. */
    timestamps(precision?: number): void;
    /** Bytes. */
    binary(name: string): ColumnDefinition;
    /** `remember_token`, for "remember me" sign-ins. */
    rememberToken(): ColumnDefinition;
    /** An embedding of `dimensions` numbers (PostgreSQL with pgvector, MySQL 9). */
    vector(name: string, dimensions: number): ColumnDefinition;
    /** An index on one or more columns. */
    index(columns: string | readonly string[], name?: string): void;
    /** A unique index: no two rows have the same values in `columns`. */
    unique(columns: string | readonly string[], name?: string): void;
    /** The primary key, on one or more columns. */
    primary(columns: string | readonly string[], name?: string): void;
    /** A full-text index for `whereFullText()` (PostgreSQL and MySQL; SQLite has no full-text search and skips it). */
    fullText(columns: string | readonly string[], options?: {
        name?: string;
        language?: string;
    }): void;
    /** A foreign key on `columns`: chain `.references('id').on('users')`. */
    foreign(columns: string | readonly string[], name?: string): ForeignKeyDefinition;
    renameColumn(from: string, to: string): void;
    dropColumn(...columns: (string | readonly string[])[]): void;
    /** Drops `created_at` and `updated_at`. */
    dropTimestamps(): void;
    /** Drops an index, by name or by the columns it was made on. */
    dropIndex(index: string | readonly string[]): void;
    dropUnique(index: string | readonly string[]): void;
    dropPrimary(index?: string | readonly string[]): void;
    dropFullText(index: string | readonly string[]): void;
    renameIndex(from: string, to: string): void;
    /** Drops a foreign key, by name or by its columns. */
    dropForeign(foreign: string | readonly string[]): void;
    /** The commands as plain data: columns first, in order, then everything else, in order. */
    plan(): SchemaPlan;
}
export {};
