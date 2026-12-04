// A table's definition as a schema callback writes it. `schema.create()` and `schema.alter()` hand a Blueprint to the
// callback, which adds columns, indexes and foreign keys; the Blueprint then gives its commands, as plain data, to the
// database's schema grammar. Nothing here knows a database.
import { createHash } from 'node:crypto'
import { isSql, type Sql } from '../db/index.ts'
import { MimarError } from '../errors/index.ts'

/** A definition the schema builder cannot use: a bad name, a missing argument, a modifier in the wrong place. */
export class SchemaDefinitionError extends MimarError {
    constructor(message: string) {
        super('E_INVALID_SCHEMA', message)
    }
}

export type ColumnType =
    | 'tinyInteger'
    | 'smallInteger'
    | 'integer'
    | 'bigInteger'
    | 'decimal'
    | 'float'
    | 'double'
    | 'boolean'
    | 'string'
    | 'char'
    | 'text'
    | 'mediumText'
    | 'longText'
    | 'enum'
    | 'json'
    | 'jsonb'
    | 'date'
    | 'time'
    | 'timestamp'
    | 'binary'
    | 'uuid'
    | 'ulid'
    | 'vector'

const integerTypes: readonly ColumnType[] = ['tinyInteger', 'smallInteger', 'integer', 'bigInteger']

/** A value a column can default to. An `Sql` fragment is an expression: `default(sql\`(lower('X'))\`)`. */
export type DefaultValue =
    | string
    | number
    | bigint
    | boolean
    | null
    | Temporal.Instant
    | Temporal.ZonedDateTime
    | Temporal.PlainDate
    | Temporal.PlainTime
    | Temporal.PlainDateTime
    | readonly unknown[]
    | { readonly [key: string]: unknown }
    | Sql

/** What a column defaults to: a value, an expression, or the current date or time. */
export type ColumnDefault =
    | { readonly kind: 'value'; readonly value: Exclude<DefaultValue, Sql> }
    | { readonly kind: 'sql'; readonly sql: Sql }
    | { readonly kind: 'current' }

/** One column, as plain data. */
export interface ColumnSpec {
    readonly name: string
    readonly type: ColumnType
    /** `string` and `char`. */
    readonly length?: number
    /** Digits of a `decimal`; fractional-second digits of a `time` or `timestamp`. */
    readonly precision?: number
    /** Digits after the point of a `decimal`. */
    readonly scale?: number
    /** The values of an `enum`. */
    readonly values?: readonly string[]
    /** The dimensions of a `vector`. */
    readonly dimensions?: number
    readonly unsigned: boolean
    /** The table's generated key (`id()`): an auto-incrementing primary key. */
    readonly autoIncrement: boolean
    readonly nullable: boolean
    readonly default?: ColumnDefault
    readonly comment?: string
    /** MySQL only: the column it is placed after when added. */
    readonly after?: string
    /** `change()`: the column exists and is redefined. */
    readonly change: boolean
}

export type IndexKind = 'index' | 'unique' | 'primary' | 'fullText'

export interface IndexSpec {
    readonly kind: IndexKind
    readonly name: string
    readonly columns: readonly string[]
    /** Full-text indexes on PostgreSQL: the text search configuration. */
    readonly language: string
}

export type ForeignKeyAction = 'cascade' | 'restrict' | 'set null' | 'no action'

export interface ForeignKeySpec {
    readonly name: string
    readonly columns: readonly string[]
    readonly references: readonly string[]
    readonly on: string
    readonly onDelete: ForeignKeyAction | null
    readonly onUpdate: ForeignKeyAction | null
    /** `constrained()` chose the table from the column's name, so the builder checks that it exists. */
    readonly guessed: boolean
}

/** One change to a table, in the order the callback asked for it. */
export type SchemaCommand =
    | { readonly type: 'column'; readonly column: ColumnSpec }
    | { readonly type: 'renameColumn'; readonly from: string; readonly to: string }
    | { readonly type: 'dropColumn'; readonly columns: readonly string[] }
    | { readonly type: 'index'; readonly index: IndexSpec }
    | { readonly type: 'dropIndex'; readonly kind: IndexKind; readonly name: string }
    | { readonly type: 'renameIndex'; readonly from: string; readonly to: string }
    | { readonly type: 'foreign'; readonly foreign: ForeignKeySpec }
    | { readonly type: 'dropForeign'; readonly name: string }

/** What a callback asked for: the table and its commands, columns first. */
export interface SchemaPlan {
    readonly table: string
    readonly mode: 'create' | 'alter'
    readonly commands: readonly SchemaCommand[]
}

/** Longest identifier PostgreSQL keeps (MySQL allows 64); longer generated names are shortened with a hash. */
const maxIdentifier = 63

/** The name the builder gives an index or a foreign key: `posts_user_id_published_at_index`, `users_email_unique`. */
export function indexName(table: string, suffix: string, columns: readonly string[]): string {
    const name = (suffix === 'pkey' ? `${table}_pkey` : `${table}_${columns.join('_')}_${suffix}`).toLowerCase().replace(/[-.\s]/g, '_')
    if (name.length <= maxIdentifier) return name
    const hash = createHash('sha256').update(name).digest('hex').slice(0, 8)
    return `${name.slice(0, maxIdentifier - 9)}_${hash}`
}

const suffixes: Readonly<Record<IndexKind, string>> = { index: 'index', unique: 'unique', primary: 'pkey', fullText: 'fulltext' }

export function checkName(name: unknown, what: string): string {
    if (typeof name !== 'string' || name.trim() === '' || name.includes('\0')) {
        throw new SchemaDefinitionError(
            `${what} needs a name, not ${typeof name === 'string' ? (name.includes('\0') ? 'one with a NUL character' : 'an empty string') : typeof name}.`,
        )
    }
    return name
}

function positive(value: unknown, what: string): number {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
        throw new SchemaDefinitionError(`${what} must be a whole number of at least 1, not ${String(value)}.`)
    }
    return value
}

function columnList(columns: string | readonly string[], what: string): readonly string[] {
    const list = typeof columns === 'string' ? [columns] : [...columns]
    if (list.length === 0) throw new SchemaDefinitionError(`${what} needs at least one column.`)
    return list.map((column) => checkName(column, `A column of ${what}`))
}

type MutableSpec = { -readonly [K in keyof ColumnSpec]: ColumnSpec[K] }

/** One column of a Blueprint. Its modifiers return the column, so they chain: `table.string('slug').nullable().unique()`. */
export class ColumnDefinition {
    protected readonly blueprint: Blueprint
    readonly #spec: MutableSpec

    constructor(blueprint: Blueprint, spec: MutableSpec) {
        this.blueprint = blueprint
        this.#spec = spec
    }

    get name(): string {
        return this.#spec.name
    }

    /** The column as plain data, once the callback has finished. */
    get spec(): ColumnSpec {
        return Object.freeze({ ...this.#spec })
    }

    /** Allows NULL. Columns are NOT NULL unless this is called. */
    nullable(nullable = true): this {
        this.#spec.nullable = nullable
        return this
    }

    /** The value a row gets when an insert leaves the column out: a value, or an expression as `sql\`…\``. */
    default(value: DefaultValue): this {
        if (value === undefined || typeof value === 'function' || typeof value === 'symbol') {
            throw new SchemaDefinitionError(
                `default() on "${this.name}" was given ${value === undefined ? 'undefined' : `a ${typeof value}`}. Pass a value, null, or an expression as sql\`…\`.`,
            )
        }
        if (typeof value === 'number' && !Number.isFinite(value)) {
            throw new SchemaDefinitionError(`default() on "${this.name}" was given ${value}; a column stores finite numbers only.`)
        }
        this.#spec.default = isSql(value) ? { kind: 'sql', sql: value } : { kind: 'value', value: value as Exclude<DefaultValue, Sql> }
        return this
    }

    /** Defaults to the current time (a `timestamp`) or date (a `date`), in UTC. */
    useCurrent(): this {
        if (this.#spec.type !== 'timestamp' && this.#spec.type !== 'date') {
            throw new SchemaDefinitionError(
                `useCurrent() works on timestamp and date columns; "${this.name}" is a ${this.#spec.type} column.`,
            )
        }
        this.#spec.default = { kind: 'current' }
        return this
    }

    /** No negative values (MySQL; the other databases have no unsigned types and ignore it). */
    unsigned(): this {
        if (!integerTypes.includes(this.#spec.type) && !['decimal', 'float', 'double'].includes(this.#spec.type)) {
            throw new SchemaDefinitionError(`unsigned() works on number columns; "${this.name}" is a ${this.#spec.type} column.`)
        }
        this.#spec.unsigned = true
        return this
    }

    /** A unique index on this column alone. */
    unique(name?: string): this {
        this.blueprint.unique([this.name], name)
        return this
    }

    /** An index on this column alone. */
    index(name?: string): this {
        this.blueprint.index([this.name], name)
        return this
    }

    /** Makes this column the primary key. */
    primary(): this {
        this.blueprint.primary([this.name])
        return this
    }

    /** A comment stored with the column (PostgreSQL and MySQL; SQLite has none and ignores it). */
    comment(text: string): this {
        this.#spec.comment = String(text)
        return this
    }

    /** MySQL only: adds the column after `column` instead of last. Elsewhere it goes last. */
    after(column: string): this {
        this.#spec.after = checkName(column, 'after()')
        return this
    }

    /** Redefines an existing column with this definition: type, nullability, default and comment. */
    change(): this {
        if (this.blueprint.mode !== 'alter') {
            throw new SchemaDefinitionError(
                `change() redefines a column of an existing table: use it in schema.alter(), not in schema.create().`,
            )
        }
        this.#spec.change = true
        return this
    }
}

/** A foreign key column: `table.foreignId('user_id').constrained().cascadeOnDelete()`. */
export class ForeignIdColumnDefinition extends ColumnDefinition {
    /**
     * A foreign key to `table`'s `column`. Without a table, the table is the column's name without `_id` plus `s`
     * (`user_id` → `users`): the framework never pluralizes otherwise, so name the table when that guess is wrong.
     */
    constrained(table?: string, column = 'id', name?: string): ForeignKeyDefinition {
        const guessed = table === undefined
        const on = table ?? `${this.name.replace(new RegExp(`_${column}$|_id$`), '')}s`
        return this.blueprint.foreign([this.name], name).references(column).on(on, guessed)
    }
}

/** A foreign key: `table.foreign('author_id').references('id').on('users').nullOnDelete()`. */
export class ForeignKeyDefinition {
    readonly #spec: { -readonly [K in keyof ForeignKeySpec]: ForeignKeySpec[K] }

    constructor(spec: { -readonly [K in keyof ForeignKeySpec]: ForeignKeySpec[K] }) {
        this.#spec = spec
    }

    get spec(): ForeignKeySpec {
        return Object.freeze({ ...this.#spec })
    }

    /** The referenced columns. */
    references(columns: string | readonly string[]): this {
        this.#spec.references = columnList(columns, 'references()')
        return this
    }

    /** The referenced table. */
    on(table: string, guessed = false): this {
        this.#spec.on = checkName(table, 'on()')
        this.#spec.guessed = guessed
        return this
    }

    /** Deleting the referenced row deletes this one. */
    cascadeOnDelete(): this {
        this.#spec.onDelete = 'cascade'
        return this
    }

    /** A referenced row cannot be deleted while this one points at it. */
    restrictOnDelete(): this {
        this.#spec.onDelete = 'restrict'
        return this
    }

    /** Deleting the referenced row sets this column to NULL (make it nullable()). */
    nullOnDelete(): this {
        this.#spec.onDelete = 'set null'
        return this
    }

    /** Changing the referenced key changes this column too. */
    cascadeOnUpdate(): this {
        this.#spec.onUpdate = 'cascade'
        return this
    }
}

type Command =
    | { readonly type: 'column'; readonly column: ColumnDefinition }
    | { readonly type: 'foreign'; readonly foreign: ForeignKeyDefinition }
    | Exclude<SchemaCommand, { type: 'column' } | { type: 'foreign' }>

/**
 * A table's columns, indexes and foreign keys. Column names here are the database's snake_case names: a migration
 * describes the database, not the model.
 */
export class Blueprint {
    readonly table: string
    readonly mode: 'create' | 'alter'
    readonly #commands: Command[] = []

    constructor(table: string, mode: 'create' | 'alter') {
        this.table = checkName(table, `schema.${mode}()`)
        this.mode = mode
    }

    #column<T extends ColumnDefinition = ColumnDefinition>(
        name: string,
        type: ColumnType,
        extra: Partial<MutableSpec> = {},
        Definition: new (blueprint: Blueprint, spec: MutableSpec) => T = ColumnDefinition as never,
    ): T {
        const column = new Definition(this, {
            name: checkName(name, `A ${type} column`),
            type,
            unsigned: false,
            autoIncrement: false,
            nullable: false,
            change: false,
            ...extra,
        })
        this.#commands.push({ type: 'column', column })
        return column
    }

    /** The generated key: an auto-incrementing big integer primary key. */
    id(name = 'id'): ColumnDefinition {
        return this.#column(name, 'bigInteger', { unsigned: true, autoIncrement: true })
    }

    /** A UUID, as text in a column sized for one (PostgreSQL's `uuid` type). */
    uuid(name = 'uuid'): ColumnDefinition {
        return this.#column(name, 'uuid')
    }

    /** A ULID: 26 characters. */
    ulid(name = 'ulid'): ColumnDefinition {
        return this.#column(name, 'ulid')
    }

    /** A column for another table's `id()`: chain `.constrained()` for the foreign key. */
    foreignId(name: string): ForeignIdColumnDefinition {
        return this.#column(name, 'bigInteger', { unsigned: true }, ForeignIdColumnDefinition)
    }

    /** A column for another table's UUID key. */
    foreignUuid(name: string): ForeignIdColumnDefinition {
        return this.#column(name, 'uuid', {}, ForeignIdColumnDefinition)
    }

    /** A column for another table's ULID key. */
    foreignUlid(name: string): ForeignIdColumnDefinition {
        return this.#column(name, 'ulid', {}, ForeignIdColumnDefinition)
    }

    /** Text up to `length` characters. */
    string(name: string, length = 255): ColumnDefinition {
        return this.#column(name, 'string', { length: positive(length, `The length of "${name}"`) })
    }

    /** Text of exactly `length` characters. */
    char(name: string, length = 255): ColumnDefinition {
        return this.#column(name, 'char', { length: positive(length, `The length of "${name}"`) })
    }

    text(name: string): ColumnDefinition {
        return this.#column(name, 'text')
    }

    /** Text up to 16 MB on MySQL; `text` elsewhere. */
    mediumText(name: string): ColumnDefinition {
        return this.#column(name, 'mediumText')
    }

    /** Text up to 4 GB on MySQL; `text` elsewhere. */
    longText(name: string): ColumnDefinition {
        return this.#column(name, 'longText')
    }

    integer(name: string): ColumnDefinition {
        return this.#column(name, 'integer')
    }

    bigInteger(name: string): ColumnDefinition {
        return this.#column(name, 'bigInteger')
    }

    smallInteger(name: string): ColumnDefinition {
        return this.#column(name, 'smallInteger')
    }

    tinyInteger(name: string): ColumnDefinition {
        return this.#column(name, 'tinyInteger')
    }

    unsignedInteger(name: string): ColumnDefinition {
        return this.#column(name, 'integer', { unsigned: true })
    }

    unsignedBigInteger(name: string): ColumnDefinition {
        return this.#column(name, 'bigInteger', { unsigned: true })
    }

    unsignedSmallInteger(name: string): ColumnDefinition {
        return this.#column(name, 'smallInteger', { unsigned: true })
    }

    unsignedTinyInteger(name: string): ColumnDefinition {
        return this.#column(name, 'tinyInteger', { unsigned: true })
    }

    /** An exact number: `precision` digits, `scale` of them after the point. Read back as a string. */
    decimal(name: string, precision = 8, scale = 2): ColumnDefinition {
        positive(precision, `The precision of "${name}"`)
        if (!Number.isInteger(scale) || scale < 0 || scale > precision) {
            throw new SchemaDefinitionError(
                `The scale of "${name}" must be a whole number from 0 to its precision (${precision}), not ${scale}.`,
            )
        }
        return this.#column(name, 'decimal', { precision, scale })
    }

    /** A single-precision floating-point number. */
    float(name: string): ColumnDefinition {
        return this.#column(name, 'float')
    }

    /** A double-precision floating-point number. */
    double(name: string): ColumnDefinition {
        return this.#column(name, 'double')
    }

    boolean(name: string): ColumnDefinition {
        return this.#column(name, 'boolean')
    }

    /** One of `values`, checked by the database. */
    enum(name: string, values: readonly string[]): ColumnDefinition {
        if (!Array.isArray(values) || values.length === 0 || values.some((value) => typeof value !== 'string')) {
            throw new SchemaDefinitionError(
                `enum("${name}") needs its values as a list of strings: table.enum('status', ['draft', 'published']).`,
            )
        }
        return this.#column(name, 'enum', { values: [...values] })
    }

    json(name: string): ColumnDefinition {
        return this.#column(name, 'json')
    }

    /** JSON stored parsed (PostgreSQL's `jsonb`); `json` elsewhere. */
    jsonb(name: string): ColumnDefinition {
        return this.#column(name, 'jsonb')
    }

    date(name: string): ColumnDefinition {
        return this.#column(name, 'date')
    }

    /** A time of day, with `precision` fractional-second digits. */
    time(name: string, precision = 0): ColumnDefinition {
        return this.#column(name, 'time', { precision: fraction(precision, name) })
    }

    /** An instant, stored in UTC, with `precision` fractional-second digits (microseconds by default). */
    timestamp(name: string, precision = 6): ColumnDefinition {
        return this.#column(name, 'timestamp', { precision: fraction(precision, name) })
    }

    /** `created_at` and `updated_at`, both defaulting to the current time. The models fill them. */
    timestamps(precision = 6): void {
        this.timestamp('created_at', precision).useCurrent()
        this.timestamp('updated_at', precision).useCurrent()
    }

    /** Bytes. */
    binary(name: string): ColumnDefinition {
        return this.#column(name, 'binary')
    }

    /** `remember_token`, for "remember me" sign-ins. */
    rememberToken(): ColumnDefinition {
        return this.string('remember_token', 100).nullable()
    }

    /** An embedding of `dimensions` numbers (PostgreSQL with pgvector, MySQL 9). */
    vector(name: string, dimensions: number): ColumnDefinition {
        return this.#column(name, 'vector', { dimensions: positive(dimensions, `The dimensions of "${name}"`) })
    }

    #index(kind: IndexKind, columns: string | readonly string[], name: string | undefined, language = 'english'): void {
        const list = columnList(columns, `${kind === 'fullText' ? 'fullText' : kind}()`)
        if (!/^[a-z_]+$/.test(language)) {
            throw new SchemaDefinitionError(
                `"${language}" is not a text search configuration: use lowercase letters and underscores (english, simple).`,
            )
        }
        this.#commands.push({
            type: 'index',
            index: {
                kind,
                columns: list,
                name: name === undefined ? indexName(this.table, suffixes[kind], list) : checkName(name, 'An index'),
                language,
            },
        })
    }

    /** An index on one or more columns. */
    index(columns: string | readonly string[], name?: string): void {
        this.#index('index', columns, name)
    }

    /** A unique index: no two rows have the same values in `columns`. */
    unique(columns: string | readonly string[], name?: string): void {
        this.#index('unique', columns, name)
    }

    /** The primary key, on one or more columns. */
    primary(columns: string | readonly string[], name?: string): void {
        this.#index('primary', columns, name)
    }

    /** A full-text index for `whereFullText()` (PostgreSQL and MySQL; SQLite has no full-text search and skips it). */
    fullText(columns: string | readonly string[], options: { name?: string; language?: string } = {}): void {
        this.#index('fullText', columns, options.name, options.language)
    }

    /** A foreign key on `columns`: chain `.references('id').on('users')`. */
    foreign(columns: string | readonly string[], name?: string): ForeignKeyDefinition {
        const list = columnList(columns, 'foreign()')
        const foreign = new ForeignKeyDefinition({
            name: name === undefined ? indexName(this.table, 'foreign', list) : checkName(name, 'A foreign key'),
            columns: list,
            references: ['id'],
            on: '',
            onDelete: null,
            onUpdate: null,
            guessed: false,
        })
        this.#commands.push({ type: 'foreign', foreign })
        return foreign
    }

    renameColumn(from: string, to: string): void {
        this.#alterOnly('renameColumn()')
        this.#commands.push({ type: 'renameColumn', from: checkName(from, 'renameColumn()'), to: checkName(to, 'renameColumn()') })
    }

    dropColumn(...columns: (string | readonly string[])[]): void {
        this.#alterOnly('dropColumn()')
        this.#commands.push({ type: 'dropColumn', columns: columnList(columns.flat(), 'dropColumn()') })
    }

    /** Drops `created_at` and `updated_at`. */
    dropTimestamps(): void {
        this.dropColumn('created_at', 'updated_at')
    }

    #drop(kind: IndexKind, index: string | readonly string[]): void {
        this.#alterOnly(`drop${kind === 'index' ? 'Index' : kind === 'unique' ? 'Unique' : kind === 'primary' ? 'Primary' : 'FullText'}()`)
        const name =
            typeof index === 'string'
                ? checkName(index, 'The index to drop')
                : indexName(this.table, suffixes[kind], columnList(index, 'An index'))
        this.#commands.push({ type: 'dropIndex', kind, name })
    }

    /** Drops an index, by name or by the columns it was made on. */
    dropIndex(index: string | readonly string[]): void {
        this.#drop('index', index)
    }

    dropUnique(index: string | readonly string[]): void {
        this.#drop('unique', index)
    }

    dropPrimary(index?: string | readonly string[]): void {
        this.#drop('primary', index ?? `${this.table}_pkey`.toLowerCase().replace(/[-.\s]/g, '_'))
    }

    dropFullText(index: string | readonly string[]): void {
        this.#drop('fullText', index)
    }

    renameIndex(from: string, to: string): void {
        this.#alterOnly('renameIndex()')
        this.#commands.push({ type: 'renameIndex', from: checkName(from, 'renameIndex()'), to: checkName(to, 'renameIndex()') })
    }

    /** Drops a foreign key, by name or by its columns. */
    dropForeign(foreign: string | readonly string[]): void {
        this.#alterOnly('dropForeign()')
        const name =
            typeof foreign === 'string'
                ? checkName(foreign, 'The foreign key to drop')
                : indexName(this.table, 'foreign', columnList(foreign, 'A foreign key'))
        this.#commands.push({ type: 'dropForeign', name })
    }

    #alterOnly(method: string): void {
        if (this.mode !== 'alter')
            throw new SchemaDefinitionError(`${method} changes an existing table: use it in schema.alter(), not in schema.create().`)
    }

    /** The commands as plain data: columns first, in order, then everything else, in order. */
    plan(): SchemaPlan {
        const columns: SchemaCommand[] = []
        const others: SchemaCommand[] = []
        for (const command of this.#commands) {
            if (command.type === 'column') columns.push({ type: 'column', column: command.column.spec })
            else if (command.type === 'foreign') {
                const foreign = command.foreign.spec
                if (foreign.on === '') {
                    throw new SchemaDefinitionError(
                        `The foreign key on ${foreign.columns.join(', ')} of "${this.table}" names no table: chain .references('id').on('users'), or use foreignId().constrained().`,
                    )
                }
                others.push({ type: 'foreign', foreign })
            } else others.push(command)
        }
        const names = new Set<string>()
        for (const command of columns) {
            if (command.type !== 'column' || command.column.change) continue
            if (names.has(command.column.name))
                throw new SchemaDefinitionError(`"${this.table}" defines the column "${command.column.name}" twice.`)
            names.add(command.column.name)
        }
        return Object.freeze({ table: this.table, mode: this.mode, commands: Object.freeze([...columns, ...others]) })
    }
}

function fraction(precision: number, name: string): number {
    if (!Number.isInteger(precision) || precision < 0 || precision > 6) {
        throw new SchemaDefinitionError(
            `The precision of "${name}" counts fractional-second digits: a whole number from 0 to 6, not ${precision}.`,
        )
    }
    return precision
}
