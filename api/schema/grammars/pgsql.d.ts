import { type DatabaseConnection, type Row, type Sql } from '../../db/index.ts';
import type { ColumnSpec, ForeignKeySpec, IndexSpec } from '../blueprint.ts';
import { type ColumnInfo, type ForeignKeyInfo, type IndexInfo, SchemaGrammar } from './grammar.ts';
export declare class PgsqlSchemaGrammar extends SchemaGrammar {
    #private;
    readonly transactionalDdl = true;
    columnType(column: ColumnSpec): string;
    protected booleanLiteral(value: boolean): string;
    currentDefault(column: ColumnSpec): string;
    columnDefinition(column: ColumnSpec, table: string, options: {
        inlinePrimary: boolean;
    }): string;
    foreignConstraint(foreign: ForeignKeySpec): string;
    protected comments(table: string, columns: readonly ColumnSpec[]): string[];
    protected addColumn(table: string, column: ColumnSpec): string[];
    protected changeColumn(table: string, column: ColumnSpec): string[];
    /** The same expression the query builder's `whereFullText()` writes, so the planner uses the index. */
    protected fullTextIndex(table: string, index: IndexSpec): string;
    protected indexReference(table: string, name: string): string;
    dropAllTables(connection: DatabaseConnection): Promise<void>;
    withoutForeignKeyConstraints<T>(connection: DatabaseConnection, work: () => T | Promise<T>): Promise<T>;
    tablesQuery(): Sql;
    viewsQuery(): Sql;
    columnsQuery(table: string): Sql;
    /** PostgreSQL reports a literal default with its cast (`'draft'::character varying`, `'-1'::integer`): without it. */
    protected readDefault(value: unknown): string | null;
    readColumns(rows: readonly Row[]): ColumnInfo[];
    indexesQuery(table: string): Sql;
    readIndexes(rows: readonly Row[]): IndexInfo[];
    foreignKeysQuery(table: string): Sql;
    readForeignKeys(rows: readonly Row[]): ForeignKeyInfo[];
}
