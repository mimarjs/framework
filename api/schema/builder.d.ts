import type { DatabaseConnection } from '../db/index.ts';
import { Blueprint } from './blueprint.ts';
import type { ColumnInfo, ForeignKeyInfo, IndexInfo, SchemaGrammar, TableInfo } from './grammars/grammar.ts';
/** The schema grammar for a connection's database. */
export declare function schemaGrammarFor(connection: DatabaseConnection): SchemaGrammar;
type Define = (table: Blueprint) => void;
export declare class SchemaBuilder {
    #private;
    readonly connection: DatabaseConnection;
    readonly grammar: SchemaGrammar;
    constructor(connection: DatabaseConnection, grammar?: SchemaGrammar);
    /** The statements `create()` would run, without running them. */
    toSql(table: string, define: Define, mode?: 'create' | 'alter'): string[];
    /** Creates a table: `schema.create('posts', (table) => { table.id(); table.string('title') })`. */
    create(table: string, define: Define): Promise<void>;
    /** Changes a table: add, change, rename and drop columns, indexes and foreign keys. */
    alter(table: string, define: Define): Promise<void>;
    rename(from: string, to: string): Promise<void>;
    /** Drops a table. It must exist: `dropIfExists()` does not mind. */
    drop(table: string): Promise<void>;
    dropIfExists(table: string): Promise<void>;
    /** Drops every table and view (in the current schema on PostgreSQL). What `db:wipe` and `migrate:fresh` do. */
    dropAllTables(): Promise<void>;
    /**
     * Runs `work` with foreign keys not checked statement by statement, so rows and tables can be written in any order.
     * On SQLite and PostgreSQL `work` runs in a transaction and the keys are checked when it commits; MySQL cannot defer
     * them, so its checks are off during `work` and rows changed meanwhile are never checked.
     */
    withoutForeignKeyConstraints<T>(work: () => T | Promise<T>): Promise<T>;
    tables(): Promise<TableInfo[]>;
    hasTable(table: string): Promise<boolean>;
    columns(table: string): Promise<ColumnInfo[]>;
    hasColumn(table: string, column: string): Promise<boolean>;
    indexes(table: string): Promise<IndexInfo[]>;
    /** Whether the table has an index, by name or by its columns in order; `type` narrows to primary or unique indexes. */
    hasIndex(table: string, index: string | readonly string[], type?: 'primary' | 'unique'): Promise<boolean>;
    foreignKeys(table: string): Promise<ForeignKeyInfo[]>;
}
export {};
