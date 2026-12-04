import type { Grammar, QueryResult, Row } from '../contract.ts';
import { type CompiledSql, type Sql } from '../sql.ts';
import { type Operator, type QueryState, Subquery, type Values, type Where } from './state.ts';
/** Where a builder runs its statements: a database connection. */
export interface QueryRunner {
    readonly name: string;
    readonly grammar: Grammar;
    run(query: Sql, helper?: string): Promise<QueryResult>;
    cursor(query: Sql): AsyncIterable<Row>;
    /** A table's columns, in order, for `UnknownColumnError`. */
    columns(table: string): Promise<readonly string[]>;
}
/** What a builder is built on. `db.table()` gives the connection; models add the column mapping and the instances. */
export interface QuerySource<T> {
    /** The connection, found when a terminal runs. */
    runner(): QueryRunner;
    /** The database's name for a column as the query names it (models map `publishedAt` to `published_at`). */
    column?(name: string): string;
    /** A result row as the builder returns it (models make instances). `state` is the query that read it. */
    hydrate?(row: Row, state: QueryState): T;
    /**
     * Runs on the rows of each read once they are hydrated, before they are returned: a model loads relationships here.
     * Reads that return rows call it (`get`, `first`, `sole`, `find`, a page of `chunk`, `chunkById` or `lazyById`), with
     * every row they read at once; `cursor()`, which reads one row at a time, does not.
     */
    complete?(rows: readonly T[]): Promise<void>;
    /** The primary key, for `find()`, `insertGetId()` and `chunkById()`. Default `id`. */
    readonly key?: string;
}
/** Anything usable as a subquery: a builder, a model query. */
export interface Subqueryable {
    toSubquery(): Subquery;
}
export interface LikeOptions {
    /** Default false: `whereLike('name', 'ann%')` matches `Anna`. */
    caseSensitive?: boolean;
}
export interface FullTextOptions {
    /** PostgreSQL's text search configuration. Default `english`. */
    language?: string;
    /** `natural` matches the words; `boolean` takes the database's search syntax (`+word -other "a phrase"`). */
    mode?: 'natural' | 'boolean';
}
type Falsy = false | 0 | 0n | '' | null | undefined;
/**
 * The conditions of a join:
 *
 *     db.table('posts').join('users', (join) => join.on('users.id', '=', 'posts.user_id').where('users.active', true))
 */
export declare class JoinClause {
    #private;
    /** The conditions, as plain data. */
    readonly conditions: readonly Where[];
    constructor(column?: (name: string) => string, conditions?: readonly Where[]);
    /** Compares two columns: `on('users.id', 'posts.user_id')` or `on('a', '<', 'b')`. */
    on(first: string, second: string): JoinClause;
    on(first: string, operator: Operator, second: string): JoinClause;
    orOn(first: string, second: string): JoinClause;
    orOn(first: string, operator: Operator, second: string): JoinClause;
    /** Compares a column with a bound value. */
    where(column: string, value: unknown): JoinClause;
    where(column: string, operator: Operator, value: unknown): JoinClause;
    orWhere(column: string, value: unknown): JoinClause;
    orWhere(column: string, operator: Operator, value: unknown): JoinClause;
    whereNull(column: string): JoinClause;
    whereNotNull(column: string): JoinClause;
    whereIn(column: string, values: readonly unknown[]): JoinClause;
}
/**
 * The query builder. `db.table('posts')` makes one; each clause returns a new builder; the terminals (`get()`,
 * `first()`, `count()`, `insert()`, `update()`, …) run it. Column names are quoted and values bound, always.
 */
export declare class QueryBuilder<T extends object = Row> implements Subqueryable {
    #private;
    constructor(source: QuerySource<T>, state?: QueryState);
    /** The columns to read, replacing any chosen before: `select('id', 'title as heading', 'users.*')`. */
    select(...columns: string[]): this;
    /** More columns to read. */
    addSelect(...columns: string[]): this;
    /** An expression to read: `selectRaw(sql\`count(*) as total\`)`. */
    selectRaw(expression: Sql): this;
    /** The one value a query reads, as a column: `selectSub(db.table('comments').selectRaw(sql\`count(*)\`).whereColumn(…), 'comments')`. */
    selectSub(query: Subqueryable, alias: string): this;
    distinct(): this;
    /**
     * `where('status', 'published')`, `where('votes', '>', 100)`, or a group in parentheses:
     * `where((query) => query.where('a', 1).orWhere('b', 2))`. `where('deleted_at', null)` is `is null`. A query in
     * place of the column compares the one value it reads: `where(comments.selectRaw(sql\`count(*)\`), '>=', 3)`.
     */
    where(column: string, value: unknown): this;
    where(column: string, operator: Operator, value: unknown): this;
    where(query: Subqueryable, operator: Operator, value: unknown): this;
    where(conditions: (query: this) => this): this;
    orWhere(column: string, value: unknown): this;
    orWhere(column: string, operator: Operator, value: unknown): this;
    orWhere(query: Subqueryable, operator: Operator, value: unknown): this;
    orWhere(conditions: (query: this) => this): this;
    /** The condition negated: `not (…)`. */
    whereNot(column: string, value: unknown): this;
    whereNot(column: string, operator: Operator, value: unknown): this;
    whereNot(query: Subqueryable, operator: Operator, value: unknown): this;
    whereNot(conditions: (query: this) => this): this;
    orWhereNot(column: string, value: unknown): this;
    orWhereNot(column: string, operator: Operator, value: unknown): this;
    orWhereNot(query: Subqueryable, operator: Operator, value: unknown): this;
    orWhereNot(conditions: (query: this) => this): this;
    /** `whereIn('id', [1, 2, 3])`, or a subquery. An empty array matches no row. */
    whereIn(column: string, values: readonly unknown[] | Subqueryable): this;
    /** An empty array matches every row. */
    whereNotIn(column: string, values: readonly unknown[] | Subqueryable): this;
    orWhereIn(column: string, values: readonly unknown[] | Subqueryable): this;
    orWhereNotIn(column: string, values: readonly unknown[] | Subqueryable): this;
    whereNull(column: string): this;
    whereNotNull(column: string): this;
    orWhereNull(column: string): this;
    orWhereNotNull(column: string): this;
    /** Both ends included. */
    whereBetween(column: string, range: readonly [unknown, unknown]): this;
    whereNotBetween(column: string, range: readonly [unknown, unknown]): this;
    orWhereBetween(column: string, range: readonly [unknown, unknown]): this;
    orWhereNotBetween(column: string, range: readonly [unknown, unknown]): this;
    /** Compares two columns: `whereColumn('updated_at', '>', 'created_at')`. */
    whereColumn(first: string, second: string): this;
    whereColumn(first: string, operator: Operator, second: string): this;
    orWhereColumn(first: string, second: string): this;
    orWhereColumn(first: string, operator: Operator, second: string): this;
    /** Compares the date of a timestamp (in UTC, as stored): `whereDate('created_at', '2026-03-01')`. */
    whereDate(column: string, value: Temporal.PlainDate | string): this;
    whereDate(column: string, operator: Operator, value: Temporal.PlainDate | string): this;
    whereYear(column: string, value: number): this;
    whereYear(column: string, operator: Operator, value: number): this;
    whereMonth(column: string, value: number): this;
    whereMonth(column: string, operator: Operator, value: number): this;
    whereDay(column: string, value: number): this;
    whereDay(column: string, operator: Operator, value: number): this;
    whereTime(column: string, value: Temporal.PlainTime | string): this;
    whereTime(column: string, operator: Operator, value: Temporal.PlainTime | string): this;
    /** Before the clock's current instant. */
    wherePast(column: string): this;
    /** After the clock's current instant. */
    whereFuture(column: string): this;
    /** Within today, in the application's time zone (APP_TIMEZONE). */
    whereToday(column: string): this;
    /** A pattern match, case-insensitive unless asked, the same on every database. `%` is any text, `_` one character. */
    whereLike(column: string, pattern: string, options?: LikeOptions): this;
    whereNotLike(column: string, pattern: string, options?: LikeOptions): this;
    orWhereLike(column: string, pattern: string, options?: LikeOptions): this;
    orWhereNotLike(column: string, pattern: string, options?: LikeOptions): this;
    /** A full-text search. PostgreSQL and MySQL; MySQL needs a FULLTEXT index on exactly these columns. */
    whereFullText(columns: string | readonly string[], terms: string, options?: FullTextOptions): this;
    orWhereFullText(columns: string | readonly string[], terms: string, options?: FullTextOptions): this;
    /** The JSON at the path is the value, or an array holding it: `whereJsonContains('tags', 'news')`. */
    whereJsonContains(path: string, value: unknown): this;
    /** Also true where the path is missing. */
    whereJsonDoesntContain(path: string, value: unknown): this;
    orWhereJsonContains(path: string, value: unknown): this;
    orWhereJsonDoesntContain(path: string, value: unknown): this;
    /** The length of the JSON array at the path; other JSON values have none. */
    whereJsonLength(path: string, value: number): this;
    whereJsonLength(path: string, operator: Operator, value: number): this;
    /** `whereExists(db.table('comments').whereColumn('comments.post_id', 'posts.id'))`. */
    whereExists(query: Subqueryable): this;
    whereNotExists(query: Subqueryable): this;
    orWhereExists(query: Subqueryable): this;
    orWhereNotExists(query: Subqueryable): this;
    /** A condition in SQL, in parentheses: `whereRaw(sql\`votes > downvotes * ${factor}\`)`. */
    whereRaw(condition: Sql): this;
    orWhereRaw(condition: Sql): this;
    /** `join('users', 'users.id', 'posts.user_id')`, `join('users as u', 'u.id', '=', 'posts.user_id')`, or with a JoinClause. */
    join(table: string, first: string, second: string): this;
    join(table: string, first: string, operator: Operator, second: string): this;
    join(table: string, conditions: (join: JoinClause) => JoinClause): this;
    leftJoin(table: string, first: string, second: string): this;
    leftJoin(table: string, first: string, operator: Operator, second: string): this;
    leftJoin(table: string, conditions: (join: JoinClause) => JoinClause): this;
    crossJoin(table: string): this;
    /** Joins a query by an alias: `joinSub(latestPosts, 'latest', 'latest.user_id', 'users.id')`. */
    joinSub(query: Subqueryable, alias: string, first: string, second: string): this;
    joinSub(query: Subqueryable, alias: string, first: string, operator: Operator, second: string): this;
    joinSub(query: Subqueryable, alias: string, conditions: (join: JoinClause) => JoinClause): this;
    leftJoinSub(query: Subqueryable, alias: string, first: string, second: string): this;
    leftJoinSub(query: Subqueryable, alias: string, first: string, operator: Operator, second: string): this;
    leftJoinSub(query: Subqueryable, alias: string, conditions: (join: JoinClause) => JoinClause): this;
    groupBy(...columns: string[]): this;
    groupByRaw(expression: Sql): this;
    /** A condition on the groups. For an aggregate, use havingRaw(sql\`count(*) > ${n}\`). */
    having(column: string, value: unknown): this;
    having(column: string, operator: Operator, value: unknown): this;
    orHaving(column: string, value: unknown): this;
    orHaving(column: string, operator: Operator, value: unknown): this;
    havingRaw(condition: Sql): this;
    orHavingRaw(condition: Sql): this;
    orderBy(column: string, direction?: 'asc' | 'desc'): this;
    orderByDesc(column: string): this;
    /** Newest first. */
    latest(column?: string): this;
    oldest(column?: string): this;
    inRandomOrder(): this;
    orderByRaw(expression: Sql): this;
    /** Removes the orders, and orders by `column` when one is given. */
    reorder(column?: string, direction?: 'asc' | 'desc'): this;
    limit(count: number): this;
    offset(count: number): this;
    /** The rows of one page: `forPage(3, 20)` is rows 41 to 60. */
    forPage(page: number, perPage?: number): this;
    /** Locks the rows read until the transaction ends. Ignored on SQLite, whose transactions lock the whole database. */
    lockForUpdate(): this;
    /** Lets others read the rows but not change them until the transaction ends. */
    sharedLock(): this;
    /** Skips rows another transaction has locked (a queue of work). Locks for update when no lock was chosen. */
    skipLocked(): this;
    /** Fails at once instead of waiting for a row another transaction has locked. */
    noWait(): this;
    /** Applies `then` when `value` is truthy (and `otherwise`, if given, when not). */
    when<V>(value: V, then: (query: this, value: Exclude<V, Falsy>) => this, otherwise?: (query: this, value: V) => this): this;
    /** Applies a scope: `scope(published)`, `scope(byAuthor, user.id)`. */
    scope<A extends unknown[]>(scope: (query: this, ...args: A) => this, ...args: A): this;
    /** The rows of both queries, without duplicates. Orders and limits added to this query then apply to the combined rows. */
    union(query: Subqueryable): this;
    /** The rows of both queries, duplicates kept. */
    unionAll(query: Subqueryable): this;
    /** Says that `update()` and `delete()` are meant to change every row: without a where clause they refuse to. */
    all(): this;
    /** The query as plain data, to use inside another query. */
    toSubquery(): Subquery;
    /** The select statement and its bound values, for the current connection's database. Runs nothing. */
    toSql(): CompiledSql;
    /** Every matching row. Always an array. */
    get(): Promise<T[]>;
    /** The first matching row, or null. */
    first(): Promise<T | null>;
    /** The first matching row; RecordNotFoundError (404) when there is none. */
    firstOrFail(): Promise<T>;
    /** The only matching row: RecordNotFoundError when there is none, MultipleRecordsFoundError when there are more. */
    sole(): Promise<T>;
    /** The row with this primary key, or null. */
    find(id: unknown): Promise<T | null>;
    /** One column of the first matching row, or null. */
    value<V = unknown>(column: string): Promise<V | null>;
    /** One column of every matching row. */
    pluck<V = unknown>(column: string): Promise<V[]>;
    /** How many rows match; with groups, how many groups. */
    count(column?: string): Promise<number>;
    /** The total of a column as a number (0 when no row matches). For an exact decimal, select it with selectRaw(). */
    sum(column: string): Promise<number>;
    /** The mean of a column as a number, or null when no row matches. */
    avg(column: string): Promise<number | null>;
    /** The smallest value of a column, read as the column's own type, or null. */
    min<V = unknown>(column: string): Promise<V | null>;
    /** The largest value of a column, read as the column's own type, or null. */
    max<V = unknown>(column: string): Promise<V | null>;
    /** Whether any row matches. */
    exists(): Promise<boolean>;
    doesntExist(): Promise<boolean>;
    /** Inserts one row or many in one statement. Returns the number of rows inserted. */
    insert(values: Values | readonly Values[]): Promise<number>;
    /** Inserts one row and returns its generated primary key. */
    insertGetId<K = number>(values: Values, column?: string): Promise<K>;
    /**
     * Inserts the rows, skipping those a unique index refuses. Returns the number inserted. On MySQL this is
     * `insert ignore`, which also skips rows with other errors.
     */
    insertOrIgnore(values: Values | readonly Values[]): Promise<number>;
    /**
     * Inserts the rows, or updates those whose `uniqueBy` columns match a row already there: by default every column
     * given except `uniqueBy`; or the columns named; or the values given. Returns the rows affected as the database
     * counts them (MySQL counts an update as two).
     */
    upsert(values: Values | readonly Values[], uniqueBy: string | readonly string[], update?: readonly string[] | Values): Promise<number>;
    /** Writes the values to every matching row. Needs a where clause, or all(). Returns the number of rows matched. */
    update(values: Values): Promise<number>;
    /** Adds to a column in the database (`votes = votes + 1`), with other values to write. Needs a where clause, or all(). */
    increment(column: string, by?: number | bigint, extra?: Values): Promise<number>;
    decrement(column: string, by?: number | bigint, extra?: Values): Promise<number>;
    /** Deletes every matching row. Needs a where clause, or all(). Returns the number deleted. */
    delete(): Promise<number>;
    /**
     * Reads the rows a page at a time and calls `callback` with each page; returning false stops. Needs an order
     * (by a unique column), or pages overlap. When the callback changes the rows it reads, use chunkById().
     */
    chunk(size: number, callback: (rows: T[], page: number) => unknown): Promise<boolean>;
    /** Pages by the primary key (`where id > last order by id`): rows the callback changes or deletes are not skipped. */
    chunkById(size: number, callback: (rows: T[], page: number) => unknown, column?: string): Promise<boolean>;
    /** Each row, read a page at a time by the primary key. */
    lazyById(size?: number, column?: string): AsyncGenerator<T>;
    /** Streams the rows from the database, one at a time: `for await (const row of query.cursor())`. */
    cursor(): AsyncGenerator<T>;
}
export {};
