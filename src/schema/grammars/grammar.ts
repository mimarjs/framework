// What every schema grammar shares: compiling a Blueprint's plan to DDL text, and reading a table's structure back.
// DDL takes no bound values on any of the three databases, so defaults are written as literals, escaped here; names are
// quoted by the database's own grammar. Each database's grammar overrides the parts that differ.
import {
    type CompiledSql,
    type DatabaseConnection,
    formatInstant,
    type Grammar,
    quoteQualified,
    type Row,
    type Sql,
    UnsupportedByDatabaseError,
} from '../../db/index.ts'
import {
    type ColumnSpec,
    type ForeignKeySpec,
    type IndexKind,
    type IndexSpec,
    indexName,
    type SchemaCommand,
    SchemaDefinitionError,
    type SchemaPlan,
} from '../blueprint.ts'

export interface TableInfo {
    readonly name: string
}

export interface ColumnInfo {
    readonly name: string
    /** The full type as the database reports it: `varchar(255)`, `bigint unsigned`, `timestamp(6) without time zone`. */
    readonly type: string
    /** The type without its size: `varchar`, `bigint`, `timestamp`. */
    readonly typeName: string
    readonly nullable: boolean
    /** The default as the database reports it, as SQL text (`'draft'`, `0`, `CURRENT_TIMESTAMP`), or null. */
    readonly default: string | null
    readonly autoIncrement: boolean
    readonly comment: string | null
}

export interface IndexInfo {
    /** `primary` for a primary key, on every database. */
    readonly name: string
    /** Empty for an index on an expression (a PostgreSQL full-text index). */
    readonly columns: readonly string[]
    readonly unique: boolean
    readonly primary: boolean
}

export interface ForeignKeyInfo {
    /** Null where the database does not name it (a SQLite key declared without `constraint`). */
    readonly name: string | null
    readonly columns: readonly string[]
    readonly foreignTable: string
    readonly foreignColumns: readonly string[]
    /** `cascade`, `restrict`, `set null`, `set default` or `no action`. */
    readonly onDelete: string
    readonly onUpdate: string
}

/** `schema.table` as its two parts; the schema is null when the name has none. */
export function splitTable(table: string): readonly [string | null, string] {
    const dot = table.lastIndexOf('.')
    return dot === -1 ? [null, table] : [table.slice(0, dot), table.slice(dot + 1)]
}

export function statement(text: string): CompiledSql {
    return { sql: text, bindings: [] }
}

/** Column names listed by a database as one comma-separated string. */
export function list(value: unknown): readonly string[] {
    if (value === null || value === undefined || value === '') return []
    return String(value).split(',')
}

export function flag(value: unknown): boolean {
    return value === true || value === 1 || value === 1n || value === '1' || value === 't'
}

export abstract class SchemaGrammar {
    readonly dialect: Grammar
    /** DDL can be rolled back: a migration runs in a transaction (PostgreSQL, SQLite). */
    abstract readonly transactionalDdl: boolean
    /** The database has full-text indexes; where it has none, `fullText()` and `dropFullText()` are skipped. */
    readonly fullTextIndexes: boolean = true

    constructor(dialect: Grammar) {
        this.dialect = dialect
    }

    get name(): string {
        return this.dialect.name
    }

    get label(): string {
        return this.dialect.label
    }

    quote(name: string): string {
        return quoteQualified(name, this.dialect)
    }

    columnList(columns: readonly string[]): string {
        return columns.map((column) => this.quote(column)).join(', ')
    }

    /** A string literal. */
    literal(text: string): string {
        if (text.includes('\0')) throw new SchemaDefinitionError('A default or enum value cannot contain a NUL character.')
        return `'${text.replaceAll("'", "''")}'`
    }

    unsupported(feature: string, reason: string): never {
        throw new UnsupportedByDatabaseError(feature, this.label, reason)
    }

    // Columns

    abstract columnType(column: ColumnSpec): string

    /** A column's definition in `create table` or `add column`. `inlinePrimary`: an `id()` column carries `primary key` itself. */
    abstract columnDefinition(column: ColumnSpec, table: string, options: { inlinePrimary: boolean; alter: boolean }): string

    protected booleanLiteral(value: boolean): string {
        return value ? '1' : '0'
    }

    /** The current date or time, in UTC, as a default. */
    abstract currentDefault(column: ColumnSpec): string

    /** Wraps a literal where the database needs an expression (MySQL's text, JSON and binary columns). */
    protected wrapLiteral(_column: ColumnSpec, literal: string): string {
        return literal
    }

    /** The column's default as SQL, or null when it has none. */
    defaultExpression(column: ColumnSpec): string | null {
        const value = column.default
        if (value === undefined) return null
        if (value.kind === 'current') return this.currentDefault(column)
        if (value.kind === 'sql') {
            const compiled = value.sql.compile(this.dialect)
            if (compiled.bindings.length > 0) {
                throw new SchemaDefinitionError(
                    `The default of "${column.name}" is an expression with bound values, and a table definition cannot bind values. Write the value itself: .default(0), or an expression with no \${…} values.`,
                )
            }
            return `(${compiled.sql})`
        }
        return this.wrapLiteral(column, this.valueLiteral(value.value, column))
    }

    valueLiteral(value: unknown, column: ColumnSpec): string {
        if (value === null) return 'null'
        if (typeof value === 'boolean') return this.booleanLiteral(value)
        if (typeof value === 'number' || typeof value === 'bigint') {
            return column.type === 'boolean' ? this.booleanLiteral(Number(value) !== 0) : String(value)
        }
        if (typeof value === 'string') return this.literal(value)
        if (value instanceof Temporal.Instant) return this.literal(formatInstant(value))
        if (value instanceof Temporal.ZonedDateTime) return this.literal(formatInstant(value.toInstant()))
        if (value instanceof Temporal.PlainDate || value instanceof Temporal.PlainTime) return this.literal(value.toString())
        if (value instanceof Temporal.PlainDateTime) return this.literal(value.toString({ fractionalSecondDigits: 6 }).replace('T', ' '))
        return this.literal(JSON.stringify(value))
    }

    protected defaultClause(column: ColumnSpec): string {
        const expression = this.defaultExpression(column)
        return expression === null ? '' : ` default ${expression}`
    }

    protected enumValues(column: ColumnSpec): string {
        return (column.values ?? []).map((value) => this.literal(value)).join(', ')
    }

    // Statements

    /** `create table` and the statements that follow it (indexes, comments). */
    compileCreate(plan: SchemaPlan): string[] {
        const columns = plan.commands.flatMap((command) => (command.type === 'column' ? [command.column] : []))
        const primaries = plan.commands.flatMap((command) =>
            command.type === 'index' && command.index.kind === 'primary' ? [command.index] : [],
        )
        if (primaries.length > 1)
            throw new SchemaDefinitionError(`"${plan.table}" declares its primary key ${primaries.length} times; a table has one.`)
        const primary = primaries[0]
        const autoIncrement = columns.filter((column) => column.autoIncrement)
        if (primary !== undefined && autoIncrement.length > 0 && !primary.columns.includes(autoIncrement[0]!.name)) {
            throw new SchemaDefinitionError(
                `"${plan.table}" has the generated key "${autoIncrement[0]!.name}" and a primary key on ${primary.columns.join(', ')}. Keep one: remove id(), or make the primary key include it.`,
            )
        }
        const definitions = columns.map((column) =>
            this.columnDefinition(column, plan.table, { inlinePrimary: primary === undefined, alter: false }),
        )
        if (primary !== undefined) definitions.push(this.primaryConstraint(plan.table, primary))
        for (const command of plan.commands) {
            if (command.type === 'foreign') definitions.push(this.foreignConstraint(command.foreign))
        }
        const statements = [this.createTable(plan.table, definitions)]
        for (const command of plan.commands) {
            if (command.type === 'index' && command.index.kind !== 'primary') {
                const index = this.indexStatement(plan.table, command.index)
                if (index !== null) statements.push(index)
            }
        }
        statements.push(...this.comments(plan.table, columns))
        return statements
    }

    protected createTable(table: string, definitions: readonly string[]): string {
        return `create table ${this.quote(table)} (${definitions.join(', ')})`
    }

    /** Comment statements for databases that keep them apart from the column (PostgreSQL). */
    protected comments(_table: string, _columns: readonly ColumnSpec[]): string[] {
        return []
    }

    primaryConstraint(_table: string, index: IndexSpec): string {
        return `primary key (${this.columnList(index.columns)})`
    }

    foreignConstraint(foreign: ForeignKeySpec): string {
        let text = `constraint ${this.quote(foreign.name)} foreign key (${this.columnList(foreign.columns)}) references ${this.quote(foreign.on)} (${this.columnList(foreign.references)})`
        if (foreign.onDelete !== null) text += ` on delete ${foreign.onDelete}`
        if (foreign.onUpdate !== null) text += ` on update ${foreign.onUpdate}`
        return text
    }

    /** An index, or null where the database skips it (a full-text index on SQLite). */
    indexStatement(table: string, index: IndexSpec): string | null {
        switch (index.kind) {
            case 'index':
                return `create index ${this.quote(index.name)} on ${this.quote(table)} (${this.columnList(index.columns)})`
            case 'unique':
                return `create unique index ${this.quote(index.name)} on ${this.quote(table)} (${this.columnList(index.columns)})`
            case 'fullText':
                return this.fullTextIndex(table, index)
            case 'primary':
                return this.addPrimary(table, index)
        }
    }

    protected abstract fullTextIndex(table: string, index: IndexSpec): string | null

    protected addPrimary(table: string, index: IndexSpec): string {
        return `alter table ${this.quote(table)} add constraint ${this.quote(index.name)} primary key (${this.columnList(index.columns)})`
    }

    /** The index's name, qualified with the table's schema where the database needs it to find the index. */
    protected indexReference(_table: string, name: string): string {
        return this.quote(name)
    }

    dropIndexStatement(table: string, kind: IndexKind, name: string): string {
        if (kind === 'primary') return `alter table ${this.quote(table)} drop constraint ${this.quote(name)}`
        return `drop index ${this.indexReference(table, name)}`
    }

    renameIndexStatement(table: string, from: string, to: string): string {
        return `alter index ${this.indexReference(table, from)} rename to ${this.quote(to)}`
    }

    dropForeignStatement(table: string, name: string): string {
        return `alter table ${this.quote(table)} drop constraint ${this.quote(name)}`
    }

    protected addColumn(table: string, column: ColumnSpec): string[] {
        return [`alter table ${this.quote(table)} add column ${this.columnDefinition(column, table, { inlinePrimary: true, alter: true })}`]
    }

    protected abstract changeColumn(table: string, column: ColumnSpec): string[]

    /** The statements of `schema.alter()`, in order. */
    compileAlter(plan: SchemaPlan): string[] {
        const table = this.quote(plan.table)
        const statements: string[] = []
        for (const command of plan.commands) statements.push(...this.alterCommand(plan.table, table, command))
        return statements
    }

    protected alterCommand(name: string, table: string, command: SchemaCommand): string[] {
        switch (command.type) {
            case 'column':
                return command.column.change ? this.changeColumn(name, command.column) : this.addColumn(name, command.column)
            case 'renameColumn':
                return [`alter table ${table} rename column ${this.quote(command.from)} to ${this.quote(command.to)}`]
            case 'dropColumn':
                return [`alter table ${table} ${command.columns.map((column) => `drop column ${this.quote(column)}`).join(', ')}`]
            case 'index': {
                const index = this.indexStatement(name, command.index)
                return index === null ? [] : [index]
            }
            case 'dropIndex':
                return command.kind === 'fullText' && !this.fullTextIndexes
                    ? []
                    : [this.dropIndexStatement(name, command.kind, command.name)]
            case 'renameIndex':
                return [this.renameIndexStatement(name, command.from, command.to)]
            case 'foreign':
                return [`alter table ${table} add ${this.foreignConstraint(command.foreign)}`]
            case 'dropForeign':
                return [this.dropForeignStatement(name, command.name)]
        }
    }

    /** Runs `schema.alter()`. SQLite overrides it: most changes there rebuild the table. */
    async alter(connection: DatabaseConnection, plan: SchemaPlan): Promise<void> {
        for (const text of this.compileAlter(plan)) await connection.run(statement(text), 'schema.alter()')
    }

    compileRename(from: string, to: string): string {
        return `alter table ${this.quote(from)} rename to ${this.quote(to)}`
    }

    compileDrop(table: string, ifExists: boolean): string {
        return `drop table ${ifExists ? 'if exists ' : ''}${this.quote(table)}`
    }

    /** Drops every table and view of the connection's database (its current schema on PostgreSQL). */
    abstract dropAllTables(connection: DatabaseConnection): Promise<void>

    /** Runs `work` with foreign keys not checked statement by statement. */
    abstract withoutForeignKeyConstraints<T>(connection: DatabaseConnection, work: () => T | Promise<T>): Promise<T>

    // Reading the structure

    abstract tablesQuery(): Sql
    abstract viewsQuery(): Sql
    abstract columnsQuery(table: string): Sql
    abstract readColumns(rows: readonly Row[], table: string, connection: DatabaseConnection): Promise<ColumnInfo[]> | ColumnInfo[]
    abstract indexesQuery(table: string): Sql
    abstract readIndexes(rows: readonly Row[], table: string, connection: DatabaseConnection): Promise<IndexInfo[]> | IndexInfo[]
    abstract foreignKeysQuery(table: string): Sql
    abstract readForeignKeys(
        rows: readonly Row[],
        table: string,
        connection: DatabaseConnection,
    ): Promise<ForeignKeyInfo[]> | ForeignKeyInfo[]
}

/** The conventional name of a check constraint on a column: an enum's allowed values on PostgreSQL. */
export function checkName(table: string, column: string): string {
    return indexName(splitTable(table)[1], 'check', [column])
}
