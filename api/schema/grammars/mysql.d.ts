import { type DatabaseConnection, type Row, type Sql } from '../../db/index.ts';
import type { ColumnSpec, IndexSpec } from '../blueprint.ts';
import { type ColumnInfo, type ForeignKeyInfo, type IndexInfo, SchemaGrammar } from './grammar.ts';
export declare class MysqlSchemaGrammar extends SchemaGrammar {
    #private;
    readonly transactionalDdl = false;
    /** MySQL reads a backslash in a string as an escape, so it is doubled too. */
    literal(text: string): string;
    columnType(column: ColumnSpec): string;
    /** The connection's session is in UTC (the driver sets it), so the current time is UTC. */
    currentDefault(column: ColumnSpec): string;
    protected wrapLiteral(column: ColumnSpec, literal: string): string;
    columnDefinition(column: ColumnSpec, _table: string, options: {
        inlinePrimary: boolean;
        alter: boolean;
    }): string;
    protected changeColumn(table: string, column: ColumnSpec): string[];
    protected fullTextIndex(table: string, index: IndexSpec): string;
    protected addPrimary(table: string, index: IndexSpec): string;
    dropIndexStatement(table: string, kind: IndexSpec['kind'], name: string): string;
    renameIndexStatement(table: string, from: string, to: string): string;
    dropForeignStatement(table: string, name: string): string;
    compileRename(from: string, to: string): string;
    /** Foreign key checks are a session setting: switched off on one connection for the drops. */
    dropAllTables(connection: DatabaseConnection): Promise<void>;
    /** MySQL cannot defer foreign keys: checks are off for `work`, and rows changed meanwhile are never checked. */
    withoutForeignKeyConstraints<T>(connection: DatabaseConnection, work: () => T | Promise<T>): Promise<T>;
    tablesQuery(): Sql;
    viewsQuery(): Sql;
    columnsQuery(table: string): Sql;
    /** MySQL reports a literal default without its quotes, and an expression default as the expression. */
    protected readDefault(value: unknown, extra: string): string | null;
    readColumns(rows: readonly Row[]): ColumnInfo[];
    indexesQuery(table: string): Sql;
    readIndexes(rows: readonly Row[]): IndexInfo[];
    foreignKeysQuery(table: string): Sql;
    readForeignKeys(rows: readonly Row[]): ForeignKeyInfo[];
}
/** MariaDB's schema grammar: MySQL's, except that MariaDB reports defaults as SQL already (`'draft'`, `NULL`). */
export declare class MariadbSchemaGrammar extends MysqlSchemaGrammar {
    protected readDefault(value: unknown): string | null;
}
