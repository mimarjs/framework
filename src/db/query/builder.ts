// The query builder: `db.table('posts').where('votes', '>', 100).latest().limit(10).get()`. A builder is immutable:
// every clause returns a new builder and leaves the one it was called on as it was, so one can be kept and extended.
// The clauses are plain data (state.ts); the connection's grammar writes the SQL when a terminal runs. Only terminals
// return promises, and only they need a connection, so a builder made outside a request runs inside one.
import { scope } from '../../scope/index.ts'
import type { Grammar, QueryResult, Row } from '../contract.ts'
import {
    InvalidQueryError,
    MultipleRecordsFoundError,
    QueryError,
    RecordNotFoundError,
    UnknownColumnError,
    UnscopedWriteError,
} from '../errors.ts'
import { bound, type CompiledSql, identifier, isSql, type Sql, sql, trusted } from '../sql.ts'
import {
    type AggregateFunction,
    type Conjunction,
    type DatePart,
    emptyState,
    type From,
    type Join,
    type JsonPath,
    type Operator,
    operators,
    parseJsonPath,
    type QueryState,
    resultName,
    Subquery,
    splitAlias,
    type Values,
    type Where,
} from './state.ts'

/** Where a builder runs its statements: a database connection. */
export interface QueryRunner {
    readonly name: string
    readonly grammar: Grammar
    run(query: Sql, helper?: string): Promise<QueryResult>
    cursor(query: Sql): AsyncIterable<Row>
    /** A table's columns, in order, for `UnknownColumnError`. */
    columns(table: string): Promise<readonly string[]>
}

/** What a builder is built on. `db.table()` gives the connection; models add the column mapping and the instances. */
export interface QuerySource<T> {
    /** The connection, found when a terminal runs. */
    runner(): QueryRunner
    /** The database's name for a column as the query names it (models map `publishedAt` to `published_at`). */
    column?(name: string): string
    /** A result row as the builder returns it (models make instances). `state` is the query that read it. */
    hydrate?(row: Row, state: QueryState): T
    /**
     * Runs on the rows of each read once they are hydrated, before they are returned: a model loads relationships here.
     * Reads that return rows call it (`get`, `first`, `sole`, `find`, a page of `chunk`, `chunkById` or `lazyById`), with
     * every row they read at once; `cursor()`, which reads one row at a time, does not.
     */
    complete?(rows: readonly T[]): Promise<void>
    /** The primary key, for `find()`, `insertGetId()` and `chunkById()`. Default `id`. */
    readonly key?: string
}

/** Anything usable as a subquery: a builder, a model query. */
export interface Subqueryable {
    toSubquery(): Subquery
}

export interface LikeOptions {
    /** Default false: `whereLike('name', 'ann%')` matches `Anna`. */
    caseSensitive?: boolean
}

export interface FullTextOptions {
    /** PostgreSQL's text search configuration. Default `english`. */
    language?: string
    /** `natural` matches the words; `boolean` takes the database's search syntax (`+word -other "a phrase"`). */
    mode?: 'natural' | 'boolean'
}

type Falsy = false | 0 | 0n | '' | null | undefined

function isSubqueryable(value: unknown): value is Subqueryable {
    return typeof value === 'object' && value !== null && typeof (value as Partial<Subqueryable>).toSubquery === 'function'
}

function subquery(helper: string, value: unknown): Subquery {
    const query = isSubqueryable(value) ? value.toSubquery() : undefined
    if (query instanceof Subquery) return query
    throw new InvalidQueryError(`${helper} takes a query, like db.table('comments').whereColumn(…).`)
}

/** A value in a condition: a query becomes a subquery; anything else is bound (an `Sql` fragment is written as it is). */
function operand(value: unknown): unknown {
    return isSubqueryable(value) && !isSql(value) ? subquery('A condition', value) : value
}

function operator(helper: string, value: unknown): Operator {
    if (typeof value === 'string' && (operators as readonly string[]).includes(value)) return value as Operator
    throw new InvalidQueryError(
        `${helper} was given the operator ${typeof value === 'string' ? `"${value}"` : String(value)}. The operators are: ${operators.join(' ')}`,
    )
}

/** `(value)` or `(operator, value)`, after the column. */
function comparison(helper: string, args: readonly unknown[]): readonly [Operator, unknown] {
    if (args.length === 1) return ['=', args[0]]
    if (args.length === 2) return [operator(helper, args[0]), args[1]]
    throw new InvalidQueryError(`${helper} takes a column and a value, or a column, an operator and a value.`)
}

function wholeNumber(helper: string, value: unknown, minimum: number): number {
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum) return value
    throw new InvalidQueryError(`${helper} takes a whole number of ${minimum} or more, not ${String(value)}.`)
}

function fragment(helper: string, value: unknown): Sql {
    if (isSql(value)) return value
    throw new InvalidQueryError(
        `${helper} takes a sql\`…\` fragment, so that values in it are bound: ${helper.replace('()', '')}(sql\`votes > \${minimum}\`).`,
    )
}

/** One comparison of a column with a value. `= null` and `!= null` become `is null` and `is not null`. */
function condition(helper: string, boolean: Conjunction, column: string, op: Operator, value: unknown): Where {
    if (value === undefined) {
        throw new InvalidQueryError(`${helper} was given undefined for "${column}". Pass null to match NULL, or leave the condition out.`)
    }
    if (value === null) {
        if (op === '=' || op === '!=') return { type: 'null', boolean, column, not: op === '!=' }
        throw new InvalidQueryError(
            `${helper} compares "${column}" with null using ${op}, which matches no row. Use whereNull() or whereNotNull().`,
        )
    }
    return { type: 'basic', boolean, column, operator: op, value: operand(value) }
}

/** The column the database names in an unknown-column error. */
function missingColumn(message: string): string | undefined {
    const match =
        /column "([^"]+)" does not exist|column (\S+) does not exist|Unknown column '([^']+)'|no such column: (\S+)|has no column named (\S+)/i.exec(
            message.split('\n')[0] ?? '',
        )
    return match
        ?.slice(1)
        .find((group) => group !== undefined)
        ?.replace(/^["`]|["`]$/g, '')
}

/**
 * The conditions of a join:
 *
 *     db.table('posts').join('users', (join) => join.on('users.id', '=', 'posts.user_id').where('users.active', true))
 */
export class JoinClause {
    readonly #column: (name: string) => string
    /** The conditions, as plain data. */
    readonly conditions: readonly Where[]

    constructor(column: (name: string) => string = (name) => name, conditions: readonly Where[] = []) {
        this.#column = column
        this.conditions = conditions
    }

    #push(where: Where): JoinClause {
        return new JoinClause(this.#column, [...this.conditions, where])
    }

    #name(helper: string, value: unknown): string {
        if (typeof value !== 'string' || value.length === 0) throw new InvalidQueryError(`${helper} takes column names.`)
        return this.#column(value)
    }

    #on(helper: string, boolean: Conjunction, args: readonly unknown[]): JoinClause {
        const [first, ...rest] = args
        const [op, second] = comparison(helper, rest)
        return this.#push({ type: 'column', boolean, first: this.#name(helper, first), operator: op, second: this.#name(helper, second) })
    }

    /** Compares two columns: `on('users.id', 'posts.user_id')` or `on('a', '<', 'b')`. */
    on(first: string, second: string): JoinClause
    on(first: string, operator: Operator, second: string): JoinClause
    on(...args: unknown[]): JoinClause {
        return this.#on('on()', 'and', args)
    }

    orOn(first: string, second: string): JoinClause
    orOn(first: string, operator: Operator, second: string): JoinClause
    orOn(...args: unknown[]): JoinClause {
        return this.#on('orOn()', 'or', args)
    }

    /** Compares a column with a bound value. */
    where(column: string, value: unknown): JoinClause
    where(column: string, operator: Operator, value: unknown): JoinClause
    where(...args: unknown[]): JoinClause {
        const [column, ...rest] = args
        const [op, value] = comparison('where()', rest)
        return this.#push(condition('where()', 'and', this.#name('where()', column), op, value))
    }

    orWhere(column: string, value: unknown): JoinClause
    orWhere(column: string, operator: Operator, value: unknown): JoinClause
    orWhere(...args: unknown[]): JoinClause {
        const [column, ...rest] = args
        const [op, value] = comparison('orWhere()', rest)
        return this.#push(condition('orWhere()', 'or', this.#name('orWhere()', column), op, value))
    }

    whereNull(column: string): JoinClause {
        return this.#push({ type: 'null', boolean: 'and', column: this.#name('whereNull()', column), not: false })
    }

    whereNotNull(column: string): JoinClause {
        return this.#push({ type: 'null', boolean: 'and', column: this.#name('whereNotNull()', column), not: true })
    }

    whereIn(column: string, values: readonly unknown[]): JoinClause {
        if (!Array.isArray(values)) throw new InvalidQueryError('whereIn() in a join takes an array of values.')
        return this.#push({ type: 'in', boolean: 'and', column: this.#name('whereIn()', column), values: [...values], not: false })
    }
}

/**
 * The query builder. `db.table('posts')` makes one; each clause returns a new builder; the terminals (`get()`,
 * `first()`, `count()`, `insert()`, `update()`, …) run it. Column names are quoted and values bound, always.
 */
export class QueryBuilder<T extends object = Row> implements Subqueryable {
    readonly #source: QuerySource<T>
    readonly #state: QueryState

    constructor(source: QuerySource<T>, state: QueryState = emptyState) {
        this.#source = source
        this.#state = state
    }

    /** A builder of the same kind with `patch` applied. */
    #derive(patch: Partial<QueryState>): this {
        const Builder = this.constructor as unknown as new (source: QuerySource<T>, state: QueryState) => this
        return new Builder(this.#source, { ...this.#state, ...patch })
    }

    #push(where: Where): this {
        return this.#derive({ wheres: [...this.#state.wheres, where] })
    }

    /** A column as the database names it. */
    #column(helper: string, value: unknown): string {
        if (typeof value !== 'string' || value.length === 0) {
            throw new InvalidQueryError(
                `${helper} takes a column name, not ${typeof value === 'string' ? 'an empty string' : typeof value}.`,
            )
        }
        const translate = this.#source.column
        if (translate === undefined) return value
        const [column, alias] = splitAlias(value)
        const name = this.#source.column?.(column) ?? column
        return alias === undefined ? name : `${name} as ${alias}`
    }

    #returned(helper: string, value: unknown): this {
        if (value instanceof QueryBuilder) return value as this
        throw new InvalidQueryError(`The function given to ${helper} must return the query it was given, with its clauses added.`)
    }

    /** A builder for the conditions of a group: same table, nothing else. */
    #fresh(): this {
        return this.#derive({ ...emptyState, from: this.#state.from })
    }

    #group(helper: string, boolean: Conjunction, not: boolean, conditions: (query: this) => this): this {
        const wheres = this.#returned(helper, conditions(this.#fresh())).#state.wheres
        return wheres.length === 0 ? this : this.#push({ type: 'group', boolean, not, wheres })
    }

    #table(): string {
        const from = this.#state.from
        return from?.type === 'table' ? (splitAlias(from.name)[0] ?? from.name) : 'the query'
    }

    // ── selecting ────────────────────────────────────────────────────────────────────────────────────────────────────

    /** The columns to read, replacing any chosen before: `select('id', 'title as heading', 'users.*')`. */
    select(...columns: string[]): this {
        return this.#derive({ columns: columns.map((column) => ({ type: 'column', name: this.#column('select()', column) })) })
    }

    /** More columns to read. */
    addSelect(...columns: string[]): this {
        const added = columns.map((column) => ({ type: 'column' as const, name: this.#column('addSelect()', column) }))
        return this.#derive({ columns: [...this.#state.columns, ...added] })
    }

    /** An expression to read: `selectRaw(sql\`count(*) as total\`)`. */
    selectRaw(expression: Sql): this {
        return this.#derive({ columns: [...this.#state.columns, { type: 'raw', sql: fragment('selectRaw()', expression) }] })
    }

    /** The one value a query reads, as a column: `selectSub(db.table('comments').selectRaw(sql\`count(*)\`).whereColumn(…), 'comments')`. */
    selectSub(query: Subqueryable, alias: string): this {
        if (typeof alias !== 'string' || alias === '') throw new InvalidQueryError('selectSub() takes a query and the name of its column.')
        return this.#derive({ columns: [...this.#state.columns, { type: 'subquery', query: subquery('selectSub()', query), alias }] })
    }

    distinct(): this {
        return this.#derive({ distinct: true })
    }

    // ── conditions ───────────────────────────────────────────────────────────────────────────────────────────────────

    #where(helper: string, boolean: Conjunction, not: boolean, args: readonly unknown[]): this {
        const [first, ...rest] = args
        if (typeof first === 'function') {
            if (rest.length > 0) throw new InvalidQueryError(`${helper} takes a function alone, or a column with a value.`)
            return this.#group(helper, boolean, not, first as (query: this) => this)
        }
        const [op, value] = comparison(helper, rest)
        const where =
            isSubqueryable(first) && !isSql(first)
                ? this.#compared(helper, boolean, first, op, value)
                : condition(helper, boolean, this.#column(helper, first), op, value)
        return this.#push(not ? { type: 'group', boolean, not: true, wheres: [{ ...where, boolean: 'and' }] } : where)
    }

    /** The value a subquery reads, compared with a value: `where(comments.selectRaw(sql\`count(*)\`), '>=', 3)`. */
    #compared(helper: string, boolean: Conjunction, query: Subqueryable, op: Operator, value: unknown): Where {
        if (value === undefined || value === null) {
            throw new InvalidQueryError(
                `${helper} compares the value a query reads with ${String(value)}. To match rows for which the query finds nothing, use whereNotExists(query).`,
            )
        }
        return { type: 'subquery', boolean, query: subquery(helper, query), operator: op, value: operand(value) }
    }

    /**
     * `where('status', 'published')`, `where('votes', '>', 100)`, or a group in parentheses:
     * `where((query) => query.where('a', 1).orWhere('b', 2))`. `where('deleted_at', null)` is `is null`. A query in
     * place of the column compares the one value it reads: `where(comments.selectRaw(sql\`count(*)\`), '>=', 3)`.
     */
    where(column: string, value: unknown): this
    where(column: string, operator: Operator, value: unknown): this
    where(query: Subqueryable, operator: Operator, value: unknown): this
    where(conditions: (query: this) => this): this
    where(...args: unknown[]): this {
        return this.#where('where()', 'and', false, args)
    }

    orWhere(column: string, value: unknown): this
    orWhere(column: string, operator: Operator, value: unknown): this
    orWhere(query: Subqueryable, operator: Operator, value: unknown): this
    orWhere(conditions: (query: this) => this): this
    orWhere(...args: unknown[]): this {
        return this.#where('orWhere()', 'or', false, args)
    }

    /** The condition negated: `not (…)`. */
    whereNot(column: string, value: unknown): this
    whereNot(column: string, operator: Operator, value: unknown): this
    whereNot(query: Subqueryable, operator: Operator, value: unknown): this
    whereNot(conditions: (query: this) => this): this
    whereNot(...args: unknown[]): this {
        return this.#where('whereNot()', 'and', true, args)
    }

    orWhereNot(column: string, value: unknown): this
    orWhereNot(column: string, operator: Operator, value: unknown): this
    orWhereNot(query: Subqueryable, operator: Operator, value: unknown): this
    orWhereNot(conditions: (query: this) => this): this
    orWhereNot(...args: unknown[]): this {
        return this.#where('orWhereNot()', 'or', true, args)
    }

    #in(helper: string, boolean: Conjunction, not: boolean, column: unknown, values: unknown): this {
        const name = this.#column(helper, column)
        if (Array.isArray(values)) {
            if (values.includes(undefined)) throw new InvalidQueryError(`${helper} was given undefined among the values for "${name}".`)
            return this.#push({ type: 'in', boolean, column: name, values: [...values], not })
        }
        if (!isSubqueryable(values)) throw new InvalidQueryError(`${helper} takes an array of values or a query.`)
        return this.#push({ type: 'in', boolean, column: name, values: subquery(helper, values), not })
    }

    /** `whereIn('id', [1, 2, 3])`, or a subquery. An empty array matches no row. */
    whereIn(column: string, values: readonly unknown[] | Subqueryable): this {
        return this.#in('whereIn()', 'and', false, column, values)
    }

    /** An empty array matches every row. */
    whereNotIn(column: string, values: readonly unknown[] | Subqueryable): this {
        return this.#in('whereNotIn()', 'and', true, column, values)
    }

    orWhereIn(column: string, values: readonly unknown[] | Subqueryable): this {
        return this.#in('orWhereIn()', 'or', false, column, values)
    }

    orWhereNotIn(column: string, values: readonly unknown[] | Subqueryable): this {
        return this.#in('orWhereNotIn()', 'or', true, column, values)
    }

    whereNull(column: string): this {
        return this.#push({ type: 'null', boolean: 'and', column: this.#column('whereNull()', column), not: false })
    }

    whereNotNull(column: string): this {
        return this.#push({ type: 'null', boolean: 'and', column: this.#column('whereNotNull()', column), not: true })
    }

    orWhereNull(column: string): this {
        return this.#push({ type: 'null', boolean: 'or', column: this.#column('orWhereNull()', column), not: false })
    }

    orWhereNotNull(column: string): this {
        return this.#push({ type: 'null', boolean: 'or', column: this.#column('orWhereNotNull()', column), not: true })
    }

    #between(helper: string, boolean: Conjunction, not: boolean, column: unknown, range: unknown): this {
        if (!Array.isArray(range) || range.length !== 2 || range.includes(undefined)) {
            throw new InvalidQueryError(`${helper} takes a column and a [low, high] pair.`)
        }
        const [low, high] = range as [unknown, unknown]
        return this.#push({ type: 'between', boolean, column: this.#column(helper, column), low: operand(low), high: operand(high), not })
    }

    /** Both ends included. */
    whereBetween(column: string, range: readonly [unknown, unknown]): this {
        return this.#between('whereBetween()', 'and', false, column, range)
    }

    whereNotBetween(column: string, range: readonly [unknown, unknown]): this {
        return this.#between('whereNotBetween()', 'and', true, column, range)
    }

    orWhereBetween(column: string, range: readonly [unknown, unknown]): this {
        return this.#between('orWhereBetween()', 'or', false, column, range)
    }

    orWhereNotBetween(column: string, range: readonly [unknown, unknown]): this {
        return this.#between('orWhereNotBetween()', 'or', true, column, range)
    }

    #columns(helper: string, boolean: Conjunction, args: readonly unknown[]): this {
        const [first, ...rest] = args
        const [op, second] = comparison(helper, rest)
        return this.#push({
            type: 'column',
            boolean,
            first: this.#column(helper, first),
            operator: op,
            second: this.#column(helper, second),
        })
    }

    /** Compares two columns: `whereColumn('updated_at', '>', 'created_at')`. */
    whereColumn(first: string, second: string): this
    whereColumn(first: string, operator: Operator, second: string): this
    whereColumn(...args: unknown[]): this {
        return this.#columns('whereColumn()', 'and', args)
    }

    orWhereColumn(first: string, second: string): this
    orWhereColumn(first: string, operator: Operator, second: string): this
    orWhereColumn(...args: unknown[]): this {
        return this.#columns('orWhereColumn()', 'or', args)
    }

    #date(helper: string, part: DatePart, args: readonly unknown[]): this {
        const [column, ...rest] = args
        const [op, value] = comparison(helper, rest)
        if (value === null || value === undefined) throw new InvalidQueryError(`${helper} takes a value to compare with.`)
        return this.#push({ type: 'date', boolean: 'and', part, column: this.#column(helper, column), operator: op, value: operand(value) })
    }

    /** Compares the date of a timestamp (in UTC, as stored): `whereDate('created_at', '2026-03-01')`. */
    whereDate(column: string, value: Temporal.PlainDate | string): this
    whereDate(column: string, operator: Operator, value: Temporal.PlainDate | string): this
    whereDate(...args: unknown[]): this {
        return this.#date('whereDate()', 'date', args)
    }

    whereYear(column: string, value: number): this
    whereYear(column: string, operator: Operator, value: number): this
    whereYear(...args: unknown[]): this {
        return this.#date('whereYear()', 'year', args)
    }

    whereMonth(column: string, value: number): this
    whereMonth(column: string, operator: Operator, value: number): this
    whereMonth(...args: unknown[]): this {
        return this.#date('whereMonth()', 'month', args)
    }

    whereDay(column: string, value: number): this
    whereDay(column: string, operator: Operator, value: number): this
    whereDay(...args: unknown[]): this {
        return this.#date('whereDay()', 'day', args)
    }

    whereTime(column: string, value: Temporal.PlainTime | string): this
    whereTime(column: string, operator: Operator, value: Temporal.PlainTime | string): this
    whereTime(...args: unknown[]): this {
        return this.#date('whereTime()', 'time', args)
    }

    /** Before the clock's current instant. */
    wherePast(column: string): this {
        return this.#push(condition('wherePast()', 'and', this.#column('wherePast()', column), '<', scope('wherePast()').app.clock.now()))
    }

    /** After the clock's current instant. */
    whereFuture(column: string): this {
        return this.#push(
            condition('whereFuture()', 'and', this.#column('whereFuture()', column), '>', scope('whereFuture()').app.clock.now()),
        )
    }

    /** Within today, in the application's time zone (APP_TIMEZONE). */
    whereToday(column: string): this {
        const name = this.#column('whereToday()', column)
        const { clock, timeZone } = scope('whereToday()').app
        const start = clock.now().toZonedDateTimeISO(timeZone).startOfDay()
        return this.#push({
            type: 'group',
            boolean: 'and',
            not: false,
            wheres: [
                condition('whereToday()', 'and', name, '>=', start.toInstant()),
                condition('whereToday()', 'and', name, '<', start.add({ days: 1 }).toInstant()),
            ],
        })
    }

    #like(helper: string, boolean: Conjunction, not: boolean, column: unknown, pattern: unknown, options: LikeOptions): this {
        if (typeof pattern !== 'string') throw new InvalidQueryError(`${helper} takes a pattern string, like 'ann%'.`)
        return this.#push({
            type: 'like',
            boolean,
            column: this.#column(helper, column),
            pattern,
            caseSensitive: options.caseSensitive === true,
            not,
        })
    }

    /** A pattern match, case-insensitive unless asked, the same on every database. `%` is any text, `_` one character. */
    whereLike(column: string, pattern: string, options: LikeOptions = {}): this {
        return this.#like('whereLike()', 'and', false, column, pattern, options)
    }

    whereNotLike(column: string, pattern: string, options: LikeOptions = {}): this {
        return this.#like('whereNotLike()', 'and', true, column, pattern, options)
    }

    orWhereLike(column: string, pattern: string, options: LikeOptions = {}): this {
        return this.#like('orWhereLike()', 'or', false, column, pattern, options)
    }

    orWhereNotLike(column: string, pattern: string, options: LikeOptions = {}): this {
        return this.#like('orWhereNotLike()', 'or', true, column, pattern, options)
    }

    #fullText(helper: string, boolean: Conjunction, columns: unknown, terms: unknown, options: FullTextOptions): this {
        const list: readonly unknown[] = typeof columns === 'string' ? [columns] : Array.isArray(columns) ? columns : []
        if (list.length === 0) throw new InvalidQueryError(`${helper} takes the columns of a full-text index.`)
        if (typeof terms !== 'string') throw new InvalidQueryError(`${helper} takes the search terms as a string.`)
        const language = options.language ?? 'english'
        if (!/^[a-z_]+$/.test(language)) {
            throw new InvalidQueryError(
                `${helper} was given the language "${language}". A language is a lowercase name, like english or simple.`,
            )
        }
        return this.#push({
            type: 'fullText',
            boolean,
            columns: list.map((column) => this.#column(helper, column)),
            terms,
            language,
            mode: options.mode === 'boolean' ? 'boolean' : 'natural',
        })
    }

    /** A full-text search. PostgreSQL and MySQL; MySQL needs a FULLTEXT index on exactly these columns. */
    whereFullText(columns: string | readonly string[], terms: string, options: FullTextOptions = {}): this {
        return this.#fullText('whereFullText()', 'and', columns, terms, options)
    }

    orWhereFullText(columns: string | readonly string[], terms: string, options: FullTextOptions = {}): this {
        return this.#fullText('orWhereFullText()', 'or', columns, terms, options)
    }

    #json(helper: string, path: unknown): { column: string; path: JsonPath } {
        if (typeof path !== 'string' || path.length === 0)
            throw new InvalidQueryError(`${helper} takes a column, or a path like 'preferences->theme'.`)
        const parsed = parseJsonPath(path)
        return { column: this.#column(helper, parsed.column), path: parsed.path }
    }

    #jsonContains(helper: string, boolean: Conjunction, not: boolean, path: unknown, value: unknown): this {
        if (value === undefined) throw new InvalidQueryError(`${helper} takes a value to look for.`)
        return this.#push({ type: 'jsonContains', boolean, ...this.#json(helper, path), value, not })
    }

    /** The JSON at the path is the value, or an array holding it: `whereJsonContains('tags', 'news')`. */
    whereJsonContains(path: string, value: unknown): this {
        return this.#jsonContains('whereJsonContains()', 'and', false, path, value)
    }

    /** Also true where the path is missing. */
    whereJsonDoesntContain(path: string, value: unknown): this {
        return this.#jsonContains('whereJsonDoesntContain()', 'and', true, path, value)
    }

    orWhereJsonContains(path: string, value: unknown): this {
        return this.#jsonContains('orWhereJsonContains()', 'or', false, path, value)
    }

    orWhereJsonDoesntContain(path: string, value: unknown): this {
        return this.#jsonContains('orWhereJsonDoesntContain()', 'or', true, path, value)
    }

    /** The length of the JSON array at the path; other JSON values have none. */
    whereJsonLength(path: string, value: number): this
    whereJsonLength(path: string, operator: Operator, value: number): this
    whereJsonLength(...args: unknown[]): this {
        const [path, ...rest] = args
        const [op, value] = comparison('whereJsonLength()', rest)
        const length = wholeNumber('whereJsonLength()', value, 0)
        return this.#push({ type: 'jsonLength', boolean: 'and', ...this.#json('whereJsonLength()', path), operator: op, value: length })
    }

    #exists(helper: string, boolean: Conjunction, not: boolean, query: unknown): this {
        return this.#push({ type: 'exists', boolean, query: subquery(helper, query), not })
    }

    /** `whereExists(db.table('comments').whereColumn('comments.post_id', 'posts.id'))`. */
    whereExists(query: Subqueryable): this {
        return this.#exists('whereExists()', 'and', false, query)
    }

    whereNotExists(query: Subqueryable): this {
        return this.#exists('whereNotExists()', 'and', true, query)
    }

    orWhereExists(query: Subqueryable): this {
        return this.#exists('orWhereExists()', 'or', false, query)
    }

    orWhereNotExists(query: Subqueryable): this {
        return this.#exists('orWhereNotExists()', 'or', true, query)
    }

    /** A condition in SQL, in parentheses: `whereRaw(sql\`votes > downvotes * ${factor}\`)`. */
    whereRaw(condition: Sql): this {
        return this.#push({ type: 'raw', boolean: 'and', sql: fragment('whereRaw()', condition) })
    }

    orWhereRaw(condition: Sql): this {
        return this.#push({ type: 'raw', boolean: 'or', sql: fragment('orWhereRaw()', condition) })
    }

    // ── joins ────────────────────────────────────────────────────────────────────────────────────────────────────────

    #join(helper: string, type: Join['type'], table: From, args: readonly unknown[]): this {
        const [first, ...rest] = args
        let conditions: readonly Where[]
        if (typeof first === 'function') {
            if (rest.length > 0) throw new InvalidQueryError(`${helper} takes a function alone, or two columns to compare.`)
            const clause = (first as (join: JoinClause) => unknown)(new JoinClause((name) => this.#column(helper, name)))
            if (!(clause instanceof JoinClause))
                throw new InvalidQueryError(`The function given to ${helper} must return the join it was given.`)
            conditions = clause.conditions
        } else {
            const [op, second] = comparison(helper, rest)
            conditions = [
                { type: 'column', boolean: 'and', first: this.#column(helper, first), operator: op, second: this.#column(helper, second) },
            ]
        }
        return this.#derive({ joins: [...this.#state.joins, { type, table, conditions }] })
    }

    #tableName(helper: string, value: unknown): From {
        if (typeof value !== 'string' || value.length === 0) throw new InvalidQueryError(`${helper} takes a table name.`)
        return { type: 'table', name: value }
    }

    #sub(helper: string, query: unknown, alias: unknown): From {
        if (typeof alias !== 'string' || alias.length === 0)
            throw new InvalidQueryError(`${helper} takes a query and the alias to name it by.`)
        return { type: 'query', query: subquery(helper, query), alias }
    }

    /** `join('users', 'users.id', 'posts.user_id')`, `join('users as u', 'u.id', '=', 'posts.user_id')`, or with a JoinClause. */
    join(table: string, first: string, second: string): this
    join(table: string, first: string, operator: Operator, second: string): this
    join(table: string, conditions: (join: JoinClause) => JoinClause): this
    join(table: string, ...args: unknown[]): this {
        return this.#join('join()', 'inner', this.#tableName('join()', table), args)
    }

    leftJoin(table: string, first: string, second: string): this
    leftJoin(table: string, first: string, operator: Operator, second: string): this
    leftJoin(table: string, conditions: (join: JoinClause) => JoinClause): this
    leftJoin(table: string, ...args: unknown[]): this {
        return this.#join('leftJoin()', 'left', this.#tableName('leftJoin()', table), args)
    }

    crossJoin(table: string): this {
        return this.#derive({
            joins: [...this.#state.joins, { type: 'cross', table: this.#tableName('crossJoin()', table), conditions: [] }],
        })
    }

    /** Joins a query by an alias: `joinSub(latestPosts, 'latest', 'latest.user_id', 'users.id')`. */
    joinSub(query: Subqueryable, alias: string, first: string, second: string): this
    joinSub(query: Subqueryable, alias: string, first: string, operator: Operator, second: string): this
    joinSub(query: Subqueryable, alias: string, conditions: (join: JoinClause) => JoinClause): this
    joinSub(query: Subqueryable, alias: string, ...args: unknown[]): this {
        return this.#join('joinSub()', 'inner', this.#sub('joinSub()', query, alias), args)
    }

    leftJoinSub(query: Subqueryable, alias: string, first: string, second: string): this
    leftJoinSub(query: Subqueryable, alias: string, first: string, operator: Operator, second: string): this
    leftJoinSub(query: Subqueryable, alias: string, conditions: (join: JoinClause) => JoinClause): this
    leftJoinSub(query: Subqueryable, alias: string, ...args: unknown[]): this {
        return this.#join('leftJoinSub()', 'left', this.#sub('leftJoinSub()', query, alias), args)
    }

    // ── grouping and ordering ────────────────────────────────────────────────────────────────────────────────────────

    groupBy(...columns: string[]): this {
        return this.#derive({ groups: [...this.#state.groups, ...columns.map((column) => this.#column('groupBy()', column))] })
    }

    groupByRaw(expression: Sql): this {
        return this.#derive({ groups: [...this.#state.groups, fragment('groupByRaw()', expression)] })
    }

    /** A condition on the groups. For an aggregate, use havingRaw(sql\`count(*) > ${n}\`). */
    having(column: string, value: unknown): this
    having(column: string, operator: Operator, value: unknown): this
    having(...args: unknown[]): this {
        const [column, ...rest] = args
        const [op, value] = comparison('having()', rest)
        return this.#derive({
            havings: [...this.#state.havings, condition('having()', 'and', this.#column('having()', column), op, value)],
        })
    }

    orHaving(column: string, value: unknown): this
    orHaving(column: string, operator: Operator, value: unknown): this
    orHaving(...args: unknown[]): this {
        const [column, ...rest] = args
        const [op, value] = comparison('orHaving()', rest)
        return this.#derive({
            havings: [...this.#state.havings, condition('orHaving()', 'or', this.#column('orHaving()', column), op, value)],
        })
    }

    havingRaw(condition: Sql): this {
        return this.#derive({ havings: [...this.#state.havings, { type: 'raw', boolean: 'and', sql: fragment('havingRaw()', condition) }] })
    }

    orHavingRaw(condition: Sql): this {
        return this.#derive({
            havings: [...this.#state.havings, { type: 'raw', boolean: 'or', sql: fragment('orHavingRaw()', condition) }],
        })
    }

    orderBy(column: string, direction: 'asc' | 'desc' = 'asc'): this {
        if (direction !== 'asc' && direction !== 'desc')
            throw new InvalidQueryError(`orderBy() takes 'asc' or 'desc', not "${String(direction)}".`)
        const order = { type: 'column' as const, column: this.#column('orderBy()', column), direction }
        return this.#derive({ orders: [...this.#state.orders, order] })
    }

    orderByDesc(column: string): this {
        return this.orderBy(column, 'desc')
    }

    /** Newest first. */
    latest(column = 'created_at'): this {
        return this.orderBy(column, 'desc')
    }

    oldest(column = 'created_at'): this {
        return this.orderBy(column, 'asc')
    }

    inRandomOrder(): this {
        return this.#derive({ orders: [...this.#state.orders, { type: 'random' }] })
    }

    orderByRaw(expression: Sql): this {
        return this.#derive({ orders: [...this.#state.orders, { type: 'raw', sql: fragment('orderByRaw()', expression) }] })
    }

    /** Removes the orders, and orders by `column` when one is given. */
    reorder(column?: string, direction: 'asc' | 'desc' = 'asc'): this {
        const cleared = this.#derive({ orders: [] })
        return column === undefined ? cleared : cleared.orderBy(column, direction)
    }

    limit(count: number): this {
        return this.#derive({ limit: wholeNumber('limit()', count, 0) })
    }

    offset(count: number): this {
        return this.#derive({ offset: wholeNumber('offset()', count, 0) })
    }

    /** The rows of one page: `forPage(3, 20)` is rows 41 to 60. */
    forPage(page: number, perPage = 15): this {
        const size = wholeNumber('forPage()', perPage, 1)
        return this.#derive({ limit: size, offset: (wholeNumber('forPage()', page, 1) - 1) * size })
    }

    // ── locks ────────────────────────────────────────────────────────────────────────────────────────────────────────

    /** Locks the rows read until the transaction ends. Ignored on SQLite, whose transactions lock the whole database. */
    lockForUpdate(): this {
        return this.#derive({
            lock: { mode: 'update', skipLocked: this.#state.lock?.skipLocked ?? false, noWait: this.#state.lock?.noWait ?? false },
        })
    }

    /** Lets others read the rows but not change them until the transaction ends. */
    sharedLock(): this {
        return this.#derive({
            lock: { mode: 'share', skipLocked: this.#state.lock?.skipLocked ?? false, noWait: this.#state.lock?.noWait ?? false },
        })
    }

    /** Skips rows another transaction has locked (a queue of work). Locks for update when no lock was chosen. */
    skipLocked(): this {
        return this.#derive({ lock: { mode: this.#state.lock?.mode ?? 'update', skipLocked: true, noWait: false } })
    }

    /** Fails at once instead of waiting for a row another transaction has locked. */
    noWait(): this {
        return this.#derive({ lock: { mode: this.#state.lock?.mode ?? 'update', skipLocked: false, noWait: true } })
    }

    // ── composing ────────────────────────────────────────────────────────────────────────────────────────────────────

    /** Applies `then` when `value` is truthy (and `otherwise`, if given, when not). */
    when<V>(value: V, then: (query: this, value: Exclude<V, Falsy>) => this, otherwise?: (query: this, value: V) => this): this {
        if (value) return this.#returned('when()', then(this, value as Exclude<V, Falsy>))
        return otherwise === undefined ? this : this.#returned('when()', otherwise(this, value))
    }

    /** Applies a scope: `scope(published)`, `scope(byAuthor, user.id)`. */
    scope<A extends unknown[]>(scope: (query: this, ...args: A) => this, ...args: A): this {
        return this.#returned('scope()', scope(this, ...args))
    }

    /** The rows of both queries, without duplicates. Orders and limits added to this query then apply to the combined rows. */
    union(query: Subqueryable): this {
        return this.#derive({ unions: [...this.#state.unions, { query: subquery('union()', query), all: false }] })
    }

    /** The rows of both queries, duplicates kept. */
    unionAll(query: Subqueryable): this {
        return this.#derive({ unions: [...this.#state.unions, { query: subquery('unionAll()', query), all: true }] })
    }

    /** Says that `update()` and `delete()` are meant to change every row: without a where clause they refuse to. */
    all(): this {
        return this.#derive({ unscoped: true })
    }

    /** The query as plain data, to use inside another query. */
    toSubquery(): Subquery {
        return new Subquery(this.#state)
    }

    /** The select statement and its bound values, for the current connection's database. Runs nothing. */
    toSql(): CompiledSql {
        const grammar = this.#source.runner().grammar
        return grammar.compileSelect(this.#state).compile(grammar)
    }

    // ── running ──────────────────────────────────────────────────────────────────────────────────────────────────────

    async #run(helper: string, build: (grammar: Grammar) => Sql): Promise<QueryResult> {
        const runner = this.#source.runner()
        const statement = build(runner.grammar)
        try {
            return await runner.run(statement, helper)
        } catch (error) {
            throw await this.#explain(runner, error)
        }
    }

    /** An unknown column becomes an UnknownColumnError listing the columns of the query's tables. */
    async #explain(runner: QueryRunner, error: unknown): Promise<unknown> {
        if (!(error instanceof QueryError) || error.kind !== 'unknownColumn') return error
        const tables = new Set<string>()
        for (const from of [this.#state.from, ...this.#state.joins.map((join) => join.table)]) {
            if (from?.type === 'table') tables.add(splitAlias(from.name)[0] ?? from.name)
        }
        const listed: Record<string, readonly string[]> = {}
        for (const table of tables) {
            try {
                const columns = await runner.columns(table)
                if (columns.length > 0) listed[table] = columns
            } catch {
                // The error stands without the list.
            }
        }
        return new UnknownColumnError(missingColumn(error.message), listed, error)
    }

    #hydrate(row: Row): T {
        return this.#source.hydrate === undefined ? (row as T) : this.#source.hydrate(row, this.#state)
    }

    /** Rows as the builder returns them: hydrated, then completed by the source. */
    async #finish(rows: readonly Row[]): Promise<T[]> {
        const hydrated = rows.map((row) => this.#hydrate(row))
        if (this.#source.complete !== undefined && hydrated.length > 0) await this.#source.complete(hydrated)
        return hydrated
    }

    async #rows(helper: string): Promise<Row[]> {
        return (await this.#run(helper, (grammar) => grammar.compileSelect(this.#state))).rows
    }

    /** Every matching row. Always an array. */
    async get(): Promise<T[]> {
        return this.#finish(await this.#rows('get()'))
    }

    /** The first matching row, or null. */
    async first(): Promise<T | null> {
        const [row] = await this.#finish(await this.limit(1).#rows('first()'))
        return row ?? null
    }

    /** The first matching row; RecordNotFoundError (404) when there is none. */
    async firstOrFail(): Promise<T> {
        const row = await this.first()
        if (row === null) throw new RecordNotFoundError(this.#table())
        return row
    }

    /** The only matching row: RecordNotFoundError when there is none, MultipleRecordsFoundError when there are more. */
    async sole(): Promise<T> {
        const [row, other] = await this.limit(2).#rows('sole()')
        if (row === undefined) throw new RecordNotFoundError(this.#table())
        if (other !== undefined) throw new MultipleRecordsFoundError(this.#table())
        return (await this.#finish([row]))[0]!
    }

    /** The row with this primary key, or null. */
    find(id: unknown): Promise<T | null> {
        return this.where(this.#source.key ?? 'id', id).first()
    }

    /** One column of the matching rows. A union's queries choose their columns: the column is read from its rows. */
    async #readColumn(helper: string, column: string, limit?: number): Promise<unknown[]> {
        let query = this.#state.unions.length === 0 ? this.select(column) : this
        if (limit !== undefined) query = query.limit(limit)
        const rows = await query.#rows(helper)
        if (this.#state.unions.length === 0) return rows.map((row) => Object.values(row)[0])
        const name = resultName(this.#column(helper, column))
        return rows.map((row) => row[name])
    }

    /** One column of the first matching row, or null. */
    async value<V = unknown>(column: string): Promise<V | null> {
        const [value] = await this.#readColumn('value()', column, 1)
        return (value ?? null) as V | null
    }

    /** One column of every matching row. */
    async pluck<V = unknown>(column: string): Promise<V[]> {
        return (await this.#readColumn('pluck()', column)) as V[]
    }

    async #aggregate(aggregate: AggregateFunction, column: string): Promise<unknown> {
        const name = column === '*' ? '*' : this.#column(`${aggregate}()`, column)
        const { rows } = await this.#run(`${aggregate}()`, (grammar) => grammar.compileAggregate(this.#state, aggregate, name))
        return rows[0]?.aggregate ?? null
    }

    /** How many rows match; with groups, how many groups. */
    async count(column = '*'): Promise<number> {
        return Number((await this.#aggregate('count', column)) ?? 0)
    }

    /** The total of a column as a number (0 when no row matches). For an exact decimal, select it with selectRaw(). */
    async sum(column: string): Promise<number> {
        return Number((await this.#aggregate('sum', column)) ?? 0)
    }

    /** The mean of a column as a number, or null when no row matches. */
    async avg(column: string): Promise<number | null> {
        const value = await this.#aggregate('avg', column)
        return value === null ? null : Number(value)
    }

    /** The smallest value of a column, read as the column's own type, or null. */
    min<V = unknown>(column: string): Promise<V | null> {
        return this.#extreme('min', column)
    }

    /** The largest value of a column, read as the column's own type, or null. */
    max<V = unknown>(column: string): Promise<V | null> {
        return this.#extreme('max', column)
    }

    async #extreme<V>(aggregate: 'min' | 'max', column: string): Promise<V | null> {
        const state = this.#state
        if (state.limit !== null || state.offset !== null || state.unions.length > 0 || state.distinct || state.groups.length > 0) {
            return (await this.#aggregate(aggregate, column)) as V | null
        }
        // The first row in order, so the value is read with its column's type (SQLite types no expression).
        return this.whereNotNull(column)
            .reorder(column, aggregate === 'min' ? 'asc' : 'desc')
            .value<V>(column)
    }

    /** Whether any row matches. */
    async exists(): Promise<boolean> {
        const { rows } = await this.#run('exists()', (grammar) => grammar.compileExists(this.#state))
        const value = rows[0]?.mimar_exists
        return value === true || value === 1 || value === 1n || value === '1'
    }

    async doesntExist(): Promise<boolean> {
        return !(await this.exists())
    }

    // ── writing ──────────────────────────────────────────────────────────────────────────────────────────────────────

    #writeTable(helper: string): string {
        const from = this.#state.from
        if (from?.type !== 'table') throw new InvalidQueryError(`${helper} needs a table: db.table(name).${helper}`)
        return splitAlias(from.name)[0] ?? from.name
    }

    /** One row's values with the database's column names. Undefined values are left out. */
    #values(helper: string, values: unknown): Values {
        if (typeof values !== 'object' || values === null || Array.isArray(values) || isSql(values)) {
            throw new InvalidQueryError(`${helper} takes an object of column names and values.`)
        }
        const row: Record<string, unknown> = {}
        for (const [key, value] of Object.entries(values)) {
            if (value !== undefined) row[this.#column(helper, key)] = operand(value)
        }
        return row
    }

    /** The rows of an insert: each with the same columns, in the first row's order. */
    #rowsToInsert(helper: string, values: unknown): Values[] {
        const rows = (Array.isArray(values) ? values : [values]).map((row) => this.#values(helper, row))
        const [first] = rows
        if (first === undefined) return []
        const columns = Object.keys(first)
        const signature = [...columns].sort().join('\0')
        rows.forEach((row, index) => {
            if (Object.keys(row).sort().join('\0') !== signature) {
                throw new InvalidQueryError(
                    `${helper} was given rows with different columns: row 1 has ${columns.join(', ') || 'none'}, row ${index + 1} has ${Object.keys(row).join(', ') || 'none'}. Give every row the same columns.`,
                )
            }
        })
        if (columns.length === 0 && rows.length > 1) throw new InvalidQueryError(`${helper} can insert one row of defaults at a time.`)
        return rows.map((row) => Object.fromEntries(columns.map((column) => [column, row[column]])))
    }

    /** Refuses a write with no condition, unless `all()` said every row is meant. */
    #scoped(operation: string): void {
        if (this.#state.wheres.length === 0 && !this.#state.unscoped) throw new UnscopedWriteError(operation, this.#table())
    }

    /** Inserts one row or many in one statement. Returns the number of rows inserted. */
    async insert(values: Values | readonly Values[]): Promise<number> {
        const rows = this.#rowsToInsert('insert()', values)
        if (rows.length === 0) return 0
        const table = this.#writeTable('insert()')
        return (await this.#run('insert()', (grammar) => grammar.compileInsert(table, rows))).affected
    }

    /** Inserts one row and returns its generated primary key. */
    async insertGetId<K = number>(values: Values, column?: string): Promise<K> {
        const key = this.#column('insertGetId()', column ?? this.#source.key ?? 'id')
        const rows = this.#rowsToInsert('insertGetId()', values)
        const table = this.#writeTable('insertGetId()')
        const result = await this.#run('insertGetId()', (grammar) => grammar.compileInsert(table, rows, { returning: key }))
        return (result.rows[0]?.[resultName(key)] ?? result.insertId) as K
    }

    /**
     * Inserts the rows, skipping those a unique index refuses. Returns the number inserted. On MySQL this is
     * `insert ignore`, which also skips rows with other errors.
     */
    async insertOrIgnore(values: Values | readonly Values[]): Promise<number> {
        const rows = this.#rowsToInsert('insertOrIgnore()', values)
        if (rows.length === 0) return 0
        const table = this.#writeTable('insertOrIgnore()')
        return (await this.#run('insertOrIgnore()', (grammar) => grammar.compileInsert(table, rows, { ignore: true }))).affected
    }

    /**
     * Inserts the rows, or updates those whose `uniqueBy` columns match a row already there: by default every column
     * given except `uniqueBy`; or the columns named; or the values given. Returns the rows affected as the database
     * counts them (MySQL counts an update as two).
     */
    async upsert(
        values: Values | readonly Values[],
        uniqueBy: string | readonly string[],
        update?: readonly string[] | Values,
    ): Promise<number> {
        const rows = this.#rowsToInsert('upsert()', values)
        const [first] = rows
        if (first === undefined) return 0
        const unique = (typeof uniqueBy === 'string' ? [uniqueBy] : Array.isArray(uniqueBy) ? uniqueBy : []).map((column) =>
            this.#column('upsert()', column),
        )
        if (unique.length === 0) throw new InvalidQueryError("upsert() needs the columns of a unique index: upsert(rows, ['email']).")
        const assignments: readonly string[] | Values =
            update === undefined
                ? Object.keys(first).filter((column) => !unique.includes(column))
                : Array.isArray(update)
                  ? update.map((column: unknown) => this.#column('upsert()', column))
                  : this.#values('upsert()', update)
        const table = this.#writeTable('upsert()')
        if (Object.keys(assignments).length === 0) {
            return (await this.#run('upsert()', (grammar) => grammar.compileInsert(table, rows, { ignore: true }))).affected
        }
        return (await this.#run('upsert()', (grammar) => grammar.compileUpsert(table, rows, unique, assignments))).affected
    }

    /** Writes the values to every matching row. Needs a where clause, or all(). Returns the number of rows matched. */
    async update(values: Values): Promise<number> {
        const assignments = this.#values('update()', values)
        if (Object.keys(assignments).length === 0) throw new InvalidQueryError('update() was given no values to write.')
        this.#scoped('update()')
        return (await this.#run('update()', (grammar) => grammar.compileUpdate(this.#state, assignments))).affected
    }

    async #step(helper: string, column: string, by: unknown, extra: Values, sign: '+' | '-'): Promise<number> {
        if (!(typeof by === 'bigint' || (typeof by === 'number' && Number.isFinite(by)))) {
            throw new InvalidQueryError(`${helper} takes a finite number, not ${String(by)}.`)
        }
        const name = this.#column(helper, column)
        const expression = sql.join([identifier(name), trusted(` ${sign} `), bound(by)], sql.empty)
        const assignments = { ...this.#values(helper, extra), [name]: expression }
        this.#scoped(helper)
        return (await this.#run(helper, (grammar) => grammar.compileUpdate(this.#state, assignments))).affected
    }

    /** Adds to a column in the database (`votes = votes + 1`), with other values to write. Needs a where clause, or all(). */
    increment(column: string, by: number | bigint = 1, extra: Values = {}): Promise<number> {
        return this.#step('increment()', column, by, extra, '+')
    }

    decrement(column: string, by: number | bigint = 1, extra: Values = {}): Promise<number> {
        return this.#step('decrement()', column, by, extra, '-')
    }

    /** Deletes every matching row. Needs a where clause, or all(). Returns the number deleted. */
    async delete(): Promise<number> {
        this.#scoped('delete()')
        return (await this.#run('delete()', (grammar) => grammar.compileDelete(this.#state))).affected
    }

    // ── reading in parts ─────────────────────────────────────────────────────────────────────────────────────────────

    /**
     * Reads the rows a page at a time and calls `callback` with each page; returning false stops. Needs an order
     * (by a unique column), or pages overlap. When the callback changes the rows it reads, use chunkById().
     */
    async chunk(size: number, callback: (rows: T[], page: number) => unknown): Promise<boolean> {
        const perPage = wholeNumber('chunk()', size, 1)
        if (this.#state.orders.length === 0) {
            throw new InvalidQueryError(
                'chunk() needs an orderBy() on a unique column, or pages can overlap and skip rows. Or use chunkById().',
            )
        }
        for (let page = 1; ; page++) {
            const rows = await this.forPage(page, perPage).get()
            if (rows.length === 0) return true
            if ((await callback(rows, page)) === false) return false
            if (rows.length < perPage) return true
        }
    }

    /** Pages by the primary key (`where id > last order by id`): rows the callback changes or deletes are not skipped. */
    async chunkById(size: number, callback: (rows: T[], page: number) => unknown, column?: string): Promise<boolean> {
        let page = 0
        for await (const rows of this.#pagesById('chunkById()', size, column)) {
            page++
            if ((await callback(await this.#finish(rows), page)) === false) return false
        }
        return true
    }

    /** Each row, read a page at a time by the primary key. */
    async *lazyById(size = 1000, column?: string): AsyncGenerator<T> {
        for await (const rows of this.#pagesById('lazyById()', size, column)) {
            for (const row of await this.#finish(rows)) yield row
        }
    }

    async *#pagesById(helper: string, size: number, column: string | undefined): AsyncGenerator<Row[]> {
        const perPage = wholeNumber(helper, size, 1)
        const key = this.#column(helper, column ?? this.#source.key ?? 'id')
        const name = resultName(key)
        // The query's own conditions in parentheses, so an `or` among them cannot escape the page condition.
        const own = this.#state.wheres
        const base: Where[] = own.length > 0 ? [{ type: 'group', boolean: 'and', not: false, wheres: own }] : []
        let last: unknown
        for (;;) {
            const after: Where[] = last === undefined ? [] : [{ type: 'basic', boolean: 'and', column: key, operator: '>', value: last }]
            const page = this.#derive({
                wheres: [...base, ...after],
                orders: [{ type: 'column', column: key, direction: 'asc' }],
                limit: perPage,
                offset: null,
            })
            const rows = await page.#rows(helper)
            if (rows.length === 0) return
            last = rows.at(-1)?.[name]
            if (last === undefined || last === null) {
                throw new InvalidQueryError(
                    `${helper} reads "${name}" from each row to find the next page, and the rows have none. Select it, or name the column.`,
                )
            }
            yield rows
            if (rows.length < perPage) return
        }
    }

    /** Streams the rows from the database, one at a time: `for await (const row of query.cursor())`. */
    async *cursor(): AsyncGenerator<T> {
        const runner = this.#source.runner()
        const statement = runner.grammar.compileSelect(this.#state)
        try {
            for await (const row of runner.cursor(statement)) yield this.#hydrate(row)
        } catch (error) {
            throw await this.#explain(runner, error)
        }
    }
}
