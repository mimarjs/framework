import type { IsolationLevel } from '../contract.ts';
import type { JsonPath, Lock, QueryState, Values } from '../query/state.ts';
import { type Sql } from '../sql.ts';
import { BaseGrammar } from './grammar.ts';
export declare class MysqlGrammar extends BaseGrammar {
    #private;
    readonly name: string;
    readonly label: string;
    /** MySQL has no `insert … returning`; the driver reports the generated id. */
    readonly returning: boolean;
    quoteIdentifier(name: string): string;
    begin(isolation?: IsolationLevel): readonly string[];
    /** A binary comparison is case-sensitive whatever the column's collation. */
    protected like(column: Sql, pattern: string, caseSensitive: boolean, not: boolean): Sql;
    /** Needs a FULLTEXT index on exactly these columns. */
    protected fullText(columns: readonly string[], terms: string, _language: string, mode: 'natural' | 'boolean'): Sql;
    protected jsonContains(column: Sql, path: JsonPath, value: unknown, not: boolean): Sql;
    protected jsonLength(column: Sql, path: JsonPath): Sql;
    protected random(): string;
    /** MySQL needs a limit for an offset: the largest one is none. */
    protected limit(limit: number | null, offset: number | null): string;
    protected insertIgnore(): string;
    protected ignoreConflicts(): string;
    protected defaultValues(): string;
    /** MySQL updates on any unique index: `uniqueBy` is not part of the statement. */
    protected onConflict(_uniqueBy: readonly string[], update: readonly string[] | Values): Sql;
    /** The row alias of an upsert's values (MySQL 8.0.19 and later). */
    protected insertedAlias(): string;
    /** The value an upsert inserted for `column`. */
    protected inserted(column: string): Sql;
    /** MySQL joins, orders and limits an update itself; it has no offset there. */
    compileUpdate(query: QueryState, values: Values): Sql;
    compileDelete(query: QueryState): Sql;
    compileColumns(table: string): Sql;
}
export declare class MariadbGrammar extends MysqlGrammar {
    readonly name: string;
    readonly label: string;
    /** MariaDB has no `for share`. */
    protected lock(lock: Lock): Sql;
    /** MariaDB has no row alias for an upsert's values; `values()` reads them. */
    protected insertedAlias(): string;
    protected inserted(column: string): Sql;
}
