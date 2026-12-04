import type { IsolationLevel } from '../contract.ts';
import type { DatePart, JsonPath, Lock } from '../query/state.ts';
import { type Sql } from '../sql.ts';
import { BaseGrammar } from './grammar.ts';
/** A `like` pattern as a `glob` pattern: `%` and `_` become `*` and `?`, and glob's own wildcards are escaped. */
export declare function globPattern(pattern: string): string;
export declare class SqliteGrammar extends BaseGrammar {
    readonly name = "sqlite";
    readonly label = "SQLite";
    /** `begin immediate` takes the write lock at once, so two transactions never deadlock upgrading a read lock. SQLite is always serializable. */
    begin(_isolation?: IsolationLevel): readonly string[];
    /** SQLite does not take parentheses around the queries of a union, nor an order or limit inside them. */
    protected unionMember(member: Sql): Sql;
    /** `like` is case-insensitive in SQLite; a case-sensitive match is a `glob`. */
    protected like(column: Sql, pattern: string, caseSensitive: boolean, not: boolean): Sql;
    protected datePart(part: DatePart, column: Sql): Sql;
    /** Scalars only: each must be the value at the path, or an element of the array there. */
    protected jsonContains(column: Sql, path: JsonPath, value: unknown, not: boolean): Sql;
    protected jsonLength(column: Sql, path: JsonPath): Sql;
    /** SQLite needs a limit for an offset: -1 is none. */
    protected limit(limit: number | null, offset: number | null): string;
    /** A SQLite transaction holds the database's write lock from `begin immediate`: rows need no lock of their own. */
    protected lock(_lock: Lock): Sql;
    protected rowId(): string;
    compileColumns(table: string): Sql;
}
