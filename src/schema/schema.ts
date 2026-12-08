// The `schema` helper and migration definitions. `schema` is the schema builder on the current connection, found
// through the scope like `db`: inside a migration that is the migration's connection and transaction.
import { DatabaseManager } from '../db/index.ts'
import { MimarError } from '../errors/index.ts'
import { scope } from '../scope/index.ts'
import type { Blueprint } from './blueprint.ts'
import { SchemaBuilder } from './builder.ts'
import type { ColumnInfo, ForeignKeyInfo, IndexInfo, TableInfo } from './grammars/grammar.ts'

function builder(helper: string, name?: string): SchemaBuilder {
    return new SchemaBuilder(scope(helper).app.resolve(DatabaseManager).connection(name))
}

export const schema = Object.freeze({
    /** Creates a table: `await schema.create('posts', (table) => { table.id(); table.string('title') })`. */
    create: (table: string, define: (table: Blueprint) => void): Promise<void> => builder('schema.create()').create(table, define),

    /** Changes a table: `await schema.alter('posts', (table) => { table.dropColumn('votes') })`. */
    alter: (table: string, define: (table: Blueprint) => void): Promise<void> => builder('schema.alter()').alter(table, define),

    rename: (from: string, to: string): Promise<void> => builder('schema.rename()').rename(from, to),

    drop: (table: string): Promise<void> => builder('schema.drop()').drop(table),

    dropIfExists: (table: string): Promise<void> => builder('schema.dropIfExists()').dropIfExists(table),

    /** Drops every table and view of the connection's database. */
    dropAllTables: (): Promise<void> => builder('schema.dropAllTables()').dropAllTables(),

    hasTable: (table: string): Promise<boolean> => builder('schema.hasTable()').hasTable(table),

    hasColumn: (table: string, column: string): Promise<boolean> => builder('schema.hasColumn()').hasColumn(table, column),

    /** Whether the table has an index, by name or by its columns: `hasIndex('posts', ['user_id', 'published_at'])`. */
    hasIndex: (table: string, index: string | readonly string[], type?: 'primary' | 'unique'): Promise<boolean> =>
        builder('schema.hasIndex()').hasIndex(table, index, type),

    tables: (): Promise<TableInfo[]> => builder('schema.tables()').tables(),

    columns: (table: string): Promise<ColumnInfo[]> => builder('schema.columns()').columns(table),

    indexes: (table: string): Promise<IndexInfo[]> => builder('schema.indexes()').indexes(table),

    foreignKeys: (table: string): Promise<ForeignKeyInfo[]> => builder('schema.foreignKeys()').foreignKeys(table),

    /** Runs `work` with foreign keys checked at the end instead of statement by statement (off on MySQL). */
    withoutForeignKeyConstraints: <T>(work: () => T | Promise<T>): Promise<T> =>
        builder('schema.withoutForeignKeyConstraints()').withoutForeignKeyConstraints(work),

    /** The schema builder on a named connection: `schema.connection('reporting').create(…)`. */
    connection: (name: string): SchemaBuilder => builder('schema.connection()', name),
})

const migrationBrand = Symbol.for('mimar.migration')

export interface MigrationOptions {
    /**
     * Whether the migration runs in a transaction on PostgreSQL. Default true. Turn it off for a statement that refuses
     * to run in one, such as `create index concurrently`. MySQL never runs schema changes in a transaction; SQLite always
     * does, since its whole run is one transaction.
     */
    readonly transaction?: boolean
}

export interface Migration {
    readonly [migrationBrand]: true
    readonly run: () => unknown
    readonly transaction: boolean
}

/**
 * A migration: `export default defineMigration(async () => { await schema.create('posts', …) })`. Its name is its file
 * name, `YYYY_MM_DD_HHMMSS_snake_name.ts` (`.js` in a published package); migrations run in that order, once each, and
 * only forward.
 */
export function defineMigration(run: () => unknown, options: MigrationOptions = {}): Migration {
    if (typeof run !== 'function') {
        throw new MimarError(
            'E_INVALID_MIGRATION',
            'defineMigration() takes the function that runs the migration: defineMigration(async () => { await schema.create(…) }).',
        )
    }
    return Object.freeze({ [migrationBrand]: true as const, run, transaction: options.transaction ?? true })
}

export function isMigration(value: unknown): value is Migration {
    return typeof value === 'object' && value !== null && (value as Record<symbol, unknown>)[migrationBrand] === true
}
