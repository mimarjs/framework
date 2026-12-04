import type { DatePart, JsonPath, Operator } from '../query/state.ts';
import { type Sql } from '../sql.ts';
import { BaseGrammar } from './grammar.ts';
export declare class PgsqlGrammar extends BaseGrammar {
    #private;
    readonly name = "pgsql";
    readonly label = "PostgreSQL";
    placeholder(index: number): string;
    /** PostgreSQL matches patterns on text only: other columns are cast. It has `ilike` of its own. */
    protected compare(left: Sql, operator: Operator, right: Sql): Sql;
    protected like(column: Sql, pattern: string, caseSensitive: boolean, not: boolean): Sql;
    protected datePart(part: DatePart, column: Sql): Sql;
    /** The vectors of the columns joined, matched against the terms. A null column counts as empty text. */
    protected fullText(columns: readonly string[], terms: string, language: string, mode: 'natural' | 'boolean'): Sql;
    protected jsonContains(column: Sql, path: JsonPath, value: unknown, not: boolean): Sql;
    protected jsonLength(column: Sql, path: JsonPath): Sql;
    protected rowId(): string;
    compileColumns(table: string): Sql;
}
