import { type CompiledSql, type DatabaseConnection, type Grammar, type Row, type Sql } from '../../db/index.ts';
import { type ColumnSpec, type ForeignKeySpec, type IndexKind, type IndexSpec, type SchemaCommand, type SchemaPlan } from '../blueprint.ts';
export interface TableInfo {
    readonly name: string;
}
export interface ColumnInfo {
    readonly name: string;
    /** The full type as the database reports it: `varchar(255)`, `bigint unsigned`, `timestamp(6) without time zone`. */
    readonly type: string;
    /** The type without its size: `varchar`, `bigint`, `timestamp`. */
    readonly typeName: string;
    readonly nullable: boolean;
    /** The default as the database reports it, as SQL text (`'draft'`, `0`, `CURRENT_TIMESTAMP`), or null. */
    readonly default: string | null;
    readonly autoIncrement: boolean;
    readonly comment: string | null;
}
export interface IndexInfo {
    /** `primary` for a primary key, on every database. */
    readonly name: string;
    /** Empty for an index on an expression (a PostgreSQL full-text index). */
    readonly columns: readonly string[];
    readonly unique: boolean;
    readonly primary: boolean;
}
export interface ForeignKeyInfo {
    /** Null where the database does not name it (a SQLite key declared without `constraint`). */
    readonly name: string | null;
    readonly columns: readonly string[];
    readonly foreignTable: string;
    readonly foreignColumns: readonly string[];
    /** `cascade`, `restrict`, `set null`, `set default` or `no action`. */
    readonly onDelete: string;
    readonly onUpdate: string;
}
/** `schema.table` as its two parts; the schema is null when the name has none. */
export declare function splitTable(table: string): readonly [string | null, string];
export declare function statement(text: string): CompiledSql;
/** Column names listed by a database as one comma-separated string. */
export declare function list(value: unknown): readonly string[];
export declare function flag(value: unknown): boolean;
export declare abstract class SchemaGrammar {
    readonly dialect: Grammar;
    /** DDL can be rolled back: a migration runs in a transaction (PostgreSQL, SQLite). */
    abstract readonly transactionalDdl: boolean;
    /** The database has full-text indexes; where it has none, `fullText()` and `dropFullText()` are skipped. */
    readonly fullTextIndexes: boolean;
    constructor(dialect: Grammar);
    get name(): string;
    get label(): string;
    quote(name: string): string;
    columnList(columns: readonly string[]): string;
    /** A string literal. */
    literal(text: string): string;
    unsupported(feature: string, reason: string): never;
    abstract columnType(column: ColumnSpec): string;
    /** A column's definition in `create table` or `add column`. `inlinePrimary`: an `id()` column carries `primary key` itself. */
    abstract columnDefinition(column: ColumnSpec, table: string, options: {
        inlinePrimary: boolean;
        alter: boolean;
    }): string;
    protected booleanLiteral(value: boolean): string;
    /** The current date or time, in UTC, as a default. */
    abstract currentDefault(column: ColumnSpec): string;
    /** Wraps a literal where the database needs an expression (MySQL's text, JSON and binary columns). */
    protected wrapLiteral(_column: ColumnSpec, literal: string): string;
    /** The column's default as SQL, or null when it has none. */
    defaultExpression(column: ColumnSpec): string | null;
    valueLiteral(value: unknown, column: ColumnSpec): string;
    protected defaultClause(column: ColumnSpec): string;
    protected enumValues(column: ColumnSpec): string;
    /** `create table` and the statements that follow it (indexes, comments). */
    compileCreate(plan: SchemaPlan): string[];
    protected createTable(table: string, definitions: readonly string[]): string;
    /** Comment statements for databases that keep them apart from the column (PostgreSQL). */
    protected comments(_table: string, _columns: readonly ColumnSpec[]): string[];
    primaryConstraint(_table: string, index: IndexSpec): string;
    foreignConstraint(foreign: ForeignKeySpec): string;
    /** An index, or null where the database skips it (a full-text index on SQLite). */
    indexStatement(table: string, index: IndexSpec): string | null;
    protected abstract fullTextIndex(table: string, index: IndexSpec): string | null;
    protected addPrimary(table: string, index: IndexSpec): string;
    /** The index's name, qualified with the table's schema where the database needs it to find the index. */
    protected indexReference(_table: string, name: string): string;
    dropIndexStatement(table: string, kind: IndexKind, name: string): string;
    renameIndexStatement(table: string, from: string, to: string): string;
    dropForeignStatement(table: string, name: string): string;
    protected addColumn(table: string, column: ColumnSpec): string[];
    protected abstract changeColumn(table: string, column: ColumnSpec): string[];
    /** The statements of `schema.alter()`, in order. */
    compileAlter(plan: SchemaPlan): string[];
    protected alterCommand(name: string, table: string, command: SchemaCommand): string[];
    /** Runs `schema.alter()`. SQLite overrides it: most changes there rebuild the table. */
    alter(connection: DatabaseConnection, plan: SchemaPlan): Promise<void>;
    compileRename(from: string, to: string): string;
    compileDrop(table: string, ifExists: boolean): string;
    /** Drops every table and view of the connection's database (its current schema on PostgreSQL). */
    abstract dropAllTables(connection: DatabaseConnection): Promise<void>;
    /** Runs `work` with foreign keys not checked statement by statement. */
    abstract withoutForeignKeyConstraints<T>(connection: DatabaseConnection, work: () => T | Promise<T>): Promise<T>;
    abstract tablesQuery(): Sql;
    abstract viewsQuery(): Sql;
    abstract columnsQuery(table: string): Sql;
    abstract readColumns(rows: readonly Row[], table: string, connection: DatabaseConnection): Promise<ColumnInfo[]> | ColumnInfo[];
    abstract indexesQuery(table: string): Sql;
    abstract readIndexes(rows: readonly Row[], table: string, connection: DatabaseConnection): Promise<IndexInfo[]> | IndexInfo[];
    abstract foreignKeysQuery(table: string): Sql;
    abstract readForeignKeys(rows: readonly Row[], table: string, connection: DatabaseConnection): Promise<ForeignKeyInfo[]> | ForeignKeyInfo[];
}
/** The conventional name of a check constraint on a column: an enum's allowed values on PostgreSQL. */
export declare function checkName(table: string, column: string): string;
