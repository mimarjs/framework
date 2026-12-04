import type { Grammar, IsolationLevel } from '../contract.ts';
import { type AggregateFunction, type DatePart, type From, type InsertOptions, type Join, type JsonPath, type Lock, type Operator, type Order, type QueryState, type SelectItem, type Values, type Where } from '../query/state.ts';
import { type Sql } from '../sql.ts';
/** Fragments one after another, with nothing between them. */
export declare function concat(parts: readonly Sql[]): Sql;
export declare abstract class BaseGrammar implements Grammar {
    abstract readonly name: string;
    abstract readonly label: string;
    readonly returning: boolean;
    placeholder(_index: number): string;
    quoteIdentifier(name: string): string;
    begin(isolation?: IsolationLevel): readonly string[];
    savepoint(name: string): string;
    releaseSavepoint(name: string): string;
    rollbackToSavepoint(name: string): string;
    compileSelect(query: QueryState): Sql;
    compileExists(query: QueryState): Sql;
    compileAggregate(query: QueryState, aggregate: AggregateFunction, column: string): Sql;
    /** One `select`, without unions. */
    protected selectStatement(query: QueryState): Sql;
    /** One query of a union, as the database accepts it there. */
    protected unionMember(member: Sql): Sql;
    protected selectList(columns: readonly SelectItem[]): Sql;
    /** A selected column: `posts.title`, `title as heading`, `posts.*`. */
    protected selected(name: string): Sql;
    /** One identifier, never split at dots: an alias. */
    protected alias(name: string): Sql;
    protected from(from: From): Sql;
    /** A table, with its alias: `posts as p`. */
    protected table(name: string): Sql;
    protected join(join: Join): Sql;
    protected conditions(wheres: readonly Where[]): Sql;
    protected where(where: Where): Sql;
    /** A value: bound, or a fragment or subquery written in place. */
    protected value(value: unknown): Sql;
    /** `left op right`. `ilike` is emulated with `lower()` where the database has none. */
    protected compare(left: Sql, operator: Operator, right: Sql): Sql;
    /** `whereLike()`: case-insensitive by default, the same on every database. */
    protected like(column: Sql, pattern: string, caseSensitive: boolean, not: boolean): Sql;
    /** The part of a date or timestamp `whereDate()` and its siblings compare. */
    protected datePart(part: DatePart, column: Sql): Sql;
    protected fullText(_columns: readonly string[], _terms: string, _language: string, _mode: 'natural' | 'boolean'): Sql;
    protected jsonContains(_column: Sql, _path: JsonPath, _value: unknown, _not: boolean): Sql;
    protected jsonLength(_column: Sql, _path: JsonPath): Sql;
    /** A JSON path in the `$."key"[0]` form MySQL and SQLite share. Always bound, never written into the statement. */
    protected jsonPath(path: JsonPath): string;
    protected order(order: Order): Sql;
    protected random(): string;
    protected orderAndLimit(query: QueryState): Sql;
    /** ` limit n offset m`. Both were checked to be whole numbers. */
    protected limit(limit: number | null, offset: number | null): string;
    protected lock(lock: Lock): Sql;
    compileInsert(table: string, rows: readonly Values[], options?: InsertOptions): Sql;
    /** The start of an insert that skips duplicates. */
    protected insertIgnore(): string;
    /** The end of an insert that skips duplicates. */
    protected ignoreConflicts(): string;
    /** An insert with no columns: every column takes its default. */
    protected defaultValues(): string;
    compileUpsert(table: string, rows: readonly Values[], uniqueBy: readonly string[], update: readonly string[] | Values): Sql;
    protected onConflict(uniqueBy: readonly string[], update: readonly string[] | Values): Sql;
    compileUpdate(query: QueryState, values: Values): Sql;
    compileDelete(query: QueryState): Sql;
    /** The column an update assigns. PostgreSQL and SQLite take it unqualified. */
    protected assigned(column: string): string;
    /**
     * The where clause of an update or delete. With joins, an order or a limit, the rows are chosen by a subquery on
     * the database's row id: PostgreSQL and SQLite cannot join, order or limit an update directly.
     */
    protected writeConditions(query: QueryState, table: string): Sql;
    /** The column that names a row physically: `ctid`, `rowid`. */
    protected rowId(): string;
    abstract compileColumns(table: string): Sql;
}
/** The table a write changes. */
export declare function writeTable(query: QueryState): string;
