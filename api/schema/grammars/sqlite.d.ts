import { type DatabaseConnection, type Row, type Sql } from '../../db/index.ts';
import { type ColumnSpec, type IndexSpec, SchemaDefinitionError, type SchemaPlan } from '../blueprint.ts';
import { type ColumnInfo, type ForeignKeyInfo, type IndexInfo, SchemaGrammar } from './grammar.ts';
/** A row whose foreign key points at nothing, as `pragma foreign_key_check` reports it. */
export declare class ForeignKeyViolationError extends SchemaDefinitionError {
    constructor(table: string, violations: readonly Row[]);
}
export declare class SqliteSchemaGrammar extends SchemaGrammar {
    #private;
    readonly transactionalDdl = true;
    readonly fullTextIndexes = false;
    columnType(column: ColumnSpec): string;
    /** The same fixed-width UTC text the value codecs write (`2026-12-05 10:00:00.123000`), so times compare as text. */
    currentDefault(column: ColumnSpec): string;
    columnDefinition(column: ColumnSpec, _table: string, options: {
        inlinePrimary: boolean;
    }): string;
    protected changeColumn(): string[];
    /**
     * The statements of a change, for `toSql()`. A change SQLite makes by rebuilding the table, or an index rename,
     * starts from the table's definition in the database, so it cannot be shown without one.
     */
    compileAlter(plan: SchemaPlan): string[];
    protected fullTextIndex(): null;
    dropIndexStatement(_table: string, _kind: IndexSpec['kind'], name: string): string;
    alter(connection: DatabaseConnection, plan: SchemaPlan): Promise<void>;
    dropAllTables(connection: DatabaseConnection): Promise<void>;
    /** Foreign keys are checked when the transaction commits instead of after each statement. */
    withoutForeignKeyConstraints<T>(connection: DatabaseConnection, work: () => T | Promise<T>): Promise<T>;
    tablesQuery(): Sql;
    viewsQuery(): Sql;
    columnsQuery(table: string): Sql;
    readColumns(rows: readonly Row[], table: string, connection: DatabaseConnection): Promise<ColumnInfo[]>;
    indexesQuery(table: string): Sql;
    readIndexes(rows: readonly Row[], table: string, connection: DatabaseConnection): Promise<IndexInfo[]>;
    foreignKeysQuery(table: string): Sql;
    readForeignKeys(rows: readonly Row[], table: string, connection: DatabaseConnection): Promise<ForeignKeyInfo[]>;
}
