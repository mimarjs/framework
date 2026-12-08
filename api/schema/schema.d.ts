import type { Blueprint } from './blueprint.ts';
import { SchemaBuilder } from './builder.ts';
import type { ColumnInfo, ForeignKeyInfo, IndexInfo, TableInfo } from './grammars/grammar.ts';
export declare const schema: Readonly<{
    /** Creates a table: `await schema.create('posts', (table) => { table.id(); table.string('title') })`. */
    create: (table: string, define: (table: Blueprint) => void) => Promise<void>;
    /** Changes a table: `await schema.alter('posts', (table) => { table.dropColumn('votes') })`. */
    alter: (table: string, define: (table: Blueprint) => void) => Promise<void>;
    rename: (from: string, to: string) => Promise<void>;
    drop: (table: string) => Promise<void>;
    dropIfExists: (table: string) => Promise<void>;
    /** Drops every table and view of the connection's database. */
    dropAllTables: () => Promise<void>;
    hasTable: (table: string) => Promise<boolean>;
    hasColumn: (table: string, column: string) => Promise<boolean>;
    /** Whether the table has an index, by name or by its columns: `hasIndex('posts', ['user_id', 'published_at'])`. */
    hasIndex: (table: string, index: string | readonly string[], type?: 'primary' | 'unique') => Promise<boolean>;
    tables: () => Promise<TableInfo[]>;
    columns: (table: string) => Promise<ColumnInfo[]>;
    indexes: (table: string) => Promise<IndexInfo[]>;
    foreignKeys: (table: string) => Promise<ForeignKeyInfo[]>;
    /** Runs `work` with foreign keys checked at the end instead of statement by statement (off on MySQL). */
    withoutForeignKeyConstraints: <T>(work: () => T | Promise<T>) => Promise<T>;
    /** The schema builder on a named connection: `schema.connection('reporting').create(…)`. */
    connection: (name: string) => SchemaBuilder;
}>;
declare const migrationBrand: unique symbol;
export interface MigrationOptions {
    /**
     * Whether the migration runs in a transaction on PostgreSQL. Default true. Turn it off for a statement that refuses
     * to run in one, such as `create index concurrently`. MySQL never runs schema changes in a transaction; SQLite always
     * does, since its whole run is one transaction.
     */
    readonly transaction?: boolean;
}
export interface Migration {
    readonly [migrationBrand]: true;
    readonly run: () => unknown;
    readonly transaction: boolean;
}
/**
 * A migration: `export default defineMigration(async () => { await schema.create('posts', …) })`. Its name is its file
 * name, `YYYY_MM_DD_HHMMSS_snake_name.ts` (`.js` in a published package); migrations run in that order, once each, and
 * only forward.
 */
export declare function defineMigration(run: () => unknown, options?: MigrationOptions): Migration;
export declare function isMigration(value: unknown): value is Migration;
export {};
