// The base of the three SQL grammars. A grammar owns everything that differs between databases: placeholders,
// identifier quoting, transaction statements and the compilation of the query builder's plain data (query/state.ts).
// The base writes the SQL the databases share; each database overrides what it writes differently, and throws
// UnsupportedByDatabaseError for what it cannot do. Identifiers are always quoted and values always bound: the only
// text a grammar writes itself is its own keywords and numbers it has checked.
import type { Grammar, IsolationLevel } from '../contract.ts'
import { InvalidQueryError, UnsupportedByDatabaseError } from '../errors.ts'
import {
    type AggregateFunction,
    type DatePart,
    type From,
    type InsertOptions,
    type Join,
    type JsonPath,
    type Lock,
    type Operator,
    type Order,
    type QueryState,
    resultName,
    type SelectItem,
    Subquery,
    splitAlias,
    type Values,
    type Where,
} from '../query/state.ts'
import { bound, identifier, InvalidIdentifierError, isSql, type Sql, sql, trusted } from '../sql.ts'

/** Fragments one after another, with nothing between them. */
export function concat(parts: readonly Sql[]): Sql {
    return sql.join(parts, sql.empty)
}

function isColumnList(update: readonly string[] | Values): update is readonly string[] {
    return Array.isArray(update)
}

export abstract class BaseGrammar implements Grammar {
    abstract readonly name: string
    abstract readonly label: string
    readonly returning: boolean = true

    placeholder(_index: number): string {
        return '?'
    }

    quoteIdentifier(name: string): string {
        return `"${name.replaceAll('"', '""')}"`
    }

    begin(isolation?: IsolationLevel): readonly string[] {
        return isolation === undefined ? ['begin'] : [`begin transaction isolation level ${isolation}`]
    }

    savepoint(name: string): string {
        return `savepoint ${this.quoteIdentifier(name)}`
    }

    releaseSavepoint(name: string): string {
        return `release savepoint ${this.quoteIdentifier(name)}`
    }

    rollbackToSavepoint(name: string): string {
        return `rollback to savepoint ${this.quoteIdentifier(name)}`
    }

    // ── reading ──────────────────────────────────────────────────────────────────────────────────────────────────────

    compileSelect(query: QueryState): Sql {
        if (query.unions.length === 0) return this.selectStatement(query)
        // The first query without the orders and limit, which belong to the combined result.
        const head = this.unionMember(this.selectStatement({ ...query, unions: [], orders: [], limit: null, offset: null }))
        const members = query.unions.map((union) =>
            concat([trusted(union.all ? ' union all ' : ' union '), this.unionMember(this.compileSelect(union.query.state))]),
        )
        return concat([head, ...members, this.orderAndLimit(query)])
    }

    compileExists(query: QueryState): Sql {
        const columns: readonly SelectItem[] =
            query.distinct || query.unions.length > 0 ? query.columns : [{ type: 'raw', sql: trusted('1') }]
        const limited = query.limit !== null || query.offset !== null
        const inner = this.compileSelect({ ...query, columns, orders: limited ? query.orders : [], lock: null })
        return concat([trusted('select exists('), inner, trusted(') as '), this.alias('mimar_exists')])
    }

    compileAggregate(query: QueryState, aggregate: AggregateFunction, column: string): Sql {
        const grouped = query.groups.length > 0 || query.havings.length > 0
        const limited = query.limit !== null || query.offset !== null
        if (grouped && aggregate !== 'count') {
            throw new InvalidQueryError(
                `${aggregate}() on a query with groupBy() or having() is ambiguous. Select the aggregate per group with selectRaw() and get() the rows.`,
            )
        }
        if (!grouped && !limited && !query.distinct && query.unions.length === 0) {
            // One aggregate over the rows the query matches: orders and locks do not apply (and PostgreSQL refuses them).
            const target = column === '*' ? trusted('*') : identifier(splitAlias(column)[0])
            const expression = concat([trusted(`${aggregate}(`), target, trusted(') as '), this.alias('aggregate')])
            return this.selectStatement({ ...query, columns: [{ type: 'raw', sql: expression }], orders: [], lock: null })
        }
        // The query as a derived table, aggregated over: a count of groups, a sum over the first ten rows.
        let columns = query.columns
        if (query.unions.length === 0) {
            if (column !== '*') columns = [{ type: 'column', name: column }]
            // Rows are counted, not read: a constant, unless distinct needs the columns or the groups chose their own.
            else if (!query.distinct && (!grouped || query.columns.length === 0))
                columns = [{ type: 'raw', sql: trusted('1 as mimar_one') }]
        }
        const inner = this.compileSelect({ ...query, columns, orders: limited ? query.orders : [], lock: null })
        const target = column === '*' ? trusted('*') : this.alias(resultName(column))
        return concat([
            trusted(`select ${aggregate}(`),
            target,
            trusted(') as '),
            this.alias('aggregate'),
            trusted(' from ('),
            inner,
            trusted(') as '),
            this.alias('mimar_aggregate'),
        ])
    }

    /** One `select`, without unions. */
    protected selectStatement(query: QueryState): Sql {
        const parts: Sql[] = [trusted(query.distinct ? 'select distinct ' : 'select '), this.selectList(query.columns)]
        if (query.from !== null) parts.push(trusted(' from '), this.from(query.from))
        for (const join of query.joins) parts.push(trusted(' '), this.join(join))
        if (query.wheres.length > 0) parts.push(trusted(' where '), this.conditions(query.wheres))
        if (query.groups.length > 0) {
            parts.push(trusted(' group by '), sql.join(query.groups.map((group) => (isSql(group) ? group : identifier(group)))))
        }
        if (query.havings.length > 0) parts.push(trusted(' having '), this.conditions(query.havings))
        parts.push(this.orderAndLimit(query))
        if (query.lock !== null) parts.push(this.lock(query.lock))
        return concat(parts)
    }

    /** One query of a union, as the database accepts it there. */
    protected unionMember(member: Sql): Sql {
        return concat([trusted('('), member, trusted(')')])
    }

    protected selectList(columns: readonly SelectItem[]): Sql {
        if (columns.length === 0) return trusted('*')
        return sql.join(
            columns.map((item) =>
                item.type === 'raw'
                    ? item.sql
                    : item.type === 'subquery'
                      ? concat([trusted('('), this.compileSelect(item.query.state), trusted(') as '), this.alias(item.alias)])
                      : this.selected(item.name),
            ),
        )
    }

    /** A selected column: `posts.title`, `title as heading`, `posts.*`. */
    protected selected(name: string): Sql {
        const [column, alias] = splitAlias(name)
        return alias === undefined ? identifier(column) : concat([identifier(column), trusted(' as '), this.alias(alias)])
    }

    /** One identifier, never split at dots: an alias. */
    protected alias(name: string): Sql {
        if (name.length === 0 || name.includes('\0')) throw new InvalidIdentifierError(name)
        return trusted(this.quoteIdentifier(name))
    }

    protected from(from: From): Sql {
        if (from.type === 'table') return this.table(from.name)
        return concat([trusted('('), this.compileSelect(from.query.state), trusted(') as '), this.alias(from.alias)])
    }

    /** A table, with its alias: `posts as p`. */
    protected table(name: string): Sql {
        const [table, alias] = splitAlias(name)
        return alias === undefined ? identifier(table) : concat([identifier(table), trusted(' as '), this.alias(alias)])
    }

    protected join(join: Join): Sql {
        const kind = join.type === 'left' ? 'left join ' : join.type === 'cross' ? 'cross join ' : 'inner join '
        const parts: Sql[] = [trusted(kind), this.from(join.table)]
        if (join.conditions.length > 0) parts.push(trusted(' on '), this.conditions(join.conditions))
        return concat(parts)
    }

    protected conditions(wheres: readonly Where[]): Sql {
        return concat(
            wheres.map((where, index) => (index === 0 ? this.where(where) : concat([trusted(` ${where.boolean} `), this.where(where)]))),
        )
    }

    protected where(where: Where): Sql {
        switch (where.type) {
            case 'basic':
                return this.compare(identifier(where.column), where.operator, this.value(where.value))
            case 'null':
                return concat([identifier(where.column), trusted(where.not ? ' is not null' : ' is null')])
            case 'in': {
                const keyword = trusted(where.not ? ' not in (' : ' in (')
                if (where.values instanceof Subquery) {
                    return concat([identifier(where.column), keyword, this.compileSelect(where.values.state), trusted(')')])
                }
                // SQL has no empty list: nothing is in it, everything is not in it.
                if (where.values.length === 0) return trusted(where.not ? '1 = 1' : '1 = 0')
                return concat([identifier(where.column), keyword, sql.join(where.values.map((value) => this.value(value))), trusted(')')])
            }
            case 'between':
                return concat([
                    identifier(where.column),
                    trusted(where.not ? ' not between ' : ' between '),
                    this.value(where.low),
                    trusted(' and '),
                    this.value(where.high),
                ])
            case 'column':
                return this.compare(identifier(where.first), where.operator, identifier(where.second))
            case 'date':
                return this.compare(this.datePart(where.part, identifier(where.column)), where.operator, this.value(where.value))
            case 'like':
                return this.like(identifier(where.column), where.pattern, where.caseSensitive, where.not)
            case 'fullText':
                return this.fullText(where.columns, where.terms, where.language, where.mode)
            case 'jsonContains':
                return this.jsonContains(identifier(where.column), where.path, where.value, where.not)
            case 'jsonLength':
                return this.compare(this.jsonLength(identifier(where.column), where.path), where.operator, bound(where.value))
            case 'exists':
                return concat([trusted(where.not ? 'not exists (' : 'exists ('), this.compileSelect(where.query.state), trusted(')')])
            case 'subquery':
                return this.compare(this.value(where.query), where.operator, this.value(where.value))
            case 'raw':
                return concat([trusted('('), where.sql, trusted(')')])
            case 'group':
                return concat([trusted(where.not ? 'not (' : '('), this.conditions(where.wheres), trusted(')')])
        }
    }

    /** A value: bound, or a fragment or subquery written in place. */
    protected value(value: unknown): Sql {
        if (isSql(value)) return value
        if (value instanceof Subquery) return concat([trusted('('), this.compileSelect(value.state), trusted(')')])
        return bound(value)
    }

    /** `left op right`. `ilike` is emulated with `lower()` where the database has none. */
    protected compare(left: Sql, operator: Operator, right: Sql): Sql {
        if (operator === 'ilike') return concat([trusted('lower('), left, trusted(') like lower('), right, trusted(')')])
        return concat([left, trusted(` ${operator} `), right])
    }

    /** `whereLike()`: case-insensitive by default, the same on every database. */
    protected like(column: Sql, pattern: string, caseSensitive: boolean, not: boolean): Sql {
        const like = not ? 'not like' : 'like'
        if (caseSensitive) return concat([column, trusted(` ${like} `), bound(pattern)])
        return concat([trusted('lower('), column, trusted(`) ${like} lower(`), bound(pattern), trusted(')')])
    }

    /** The part of a date or timestamp `whereDate()` and its siblings compare. */
    protected datePart(part: DatePart, column: Sql): Sql {
        return concat([trusted(`${part}(`), column, trusted(')')])
    }

    protected fullText(_columns: readonly string[], _terms: string, _language: string, _mode: 'natural' | 'boolean'): Sql {
        throw new UnsupportedByDatabaseError(
            'whereFullText()',
            this.label,
            'Use whereLike(), or a full-text index of the database queried with whereRaw().',
        )
    }

    protected jsonContains(_column: Sql, _path: JsonPath, _value: unknown, _not: boolean): Sql {
        throw new UnsupportedByDatabaseError('whereJsonContains()', this.label, 'Compare the JSON value with whereRaw().')
    }

    protected jsonLength(_column: Sql, _path: JsonPath): Sql {
        throw new UnsupportedByDatabaseError('whereJsonLength()', this.label, 'Measure the JSON array with whereRaw().')
    }

    /** A JSON path in the `$."key"[0]` form MySQL and SQLite share. Always bound, never written into the statement. */
    protected jsonPath(path: JsonPath): string {
        const segments = path.map((segment) =>
            typeof segment === 'number' ? `[${segment}]` : `."${segment.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`,
        )
        return `$${segments.join('')}`
    }

    protected order(order: Order): Sql {
        switch (order.type) {
            case 'column':
                return concat([identifier(order.column), trusted(order.direction === 'desc' ? ' desc' : ' asc')])
            case 'raw':
                return order.sql
            case 'random':
                return trusted(this.random())
        }
    }

    protected random(): string {
        return 'random()'
    }

    protected orderAndLimit(query: QueryState): Sql {
        const parts: Sql[] = []
        if (query.orders.length > 0) parts.push(trusted(' order by '), sql.join(query.orders.map((order) => this.order(order))))
        parts.push(trusted(this.limit(checkCount(query.limit), checkCount(query.offset))))
        return concat(parts)
    }

    /** ` limit n offset m`. Both were checked to be whole numbers. */
    protected limit(limit: number | null, offset: number | null): string {
        let text = limit === null ? '' : ` limit ${limit}`
        if (offset !== null && offset > 0) text += ` offset ${offset}`
        return text
    }

    protected lock(lock: Lock): Sql {
        const wait = lock.skipLocked ? ' skip locked' : lock.noWait ? ' nowait' : ''
        return trusted(`${lock.mode === 'share' ? ' for share' : ' for update'}${wait}`)
    }

    // ── writing ──────────────────────────────────────────────────────────────────────────────────────────────────────

    compileInsert(table: string, rows: readonly Values[], options: InsertOptions = {}): Sql {
        const columns = Object.keys(rows[0] ?? {})
        const parts: Sql[] = [trusted(options.ignore ? this.insertIgnore() : 'insert into '), identifier(table)]
        if (columns.length === 0) parts.push(trusted(this.defaultValues()))
        else {
            parts.push(
                trusted(' ('),
                sql.join(columns.map((column) => identifier(column))),
                trusted(') values '),
                sql.join(
                    rows.map((row) => concat([trusted('('), sql.join(columns.map((column) => this.value(row[column]))), trusted(')')])),
                ),
            )
        }
        if (options.ignore) parts.push(trusted(this.ignoreConflicts()))
        if (options.returning !== undefined && this.returning) parts.push(trusted(' returning '), identifier(options.returning))
        return concat(parts)
    }

    /** The start of an insert that skips duplicates. */
    protected insertIgnore(): string {
        return 'insert into '
    }

    /** The end of an insert that skips duplicates. */
    protected ignoreConflicts(): string {
        return ' on conflict do nothing'
    }

    /** An insert with no columns: every column takes its default. */
    protected defaultValues(): string {
        return ' default values'
    }

    compileUpsert(table: string, rows: readonly Values[], uniqueBy: readonly string[], update: readonly string[] | Values): Sql {
        return concat([this.compileInsert(table, rows), this.onConflict(uniqueBy, update)])
    }

    protected onConflict(uniqueBy: readonly string[], update: readonly string[] | Values): Sql {
        const assignments = isColumnList(update)
            ? update.map((column) => concat([identifier(column), trusted(' = excluded.'), identifier(column)]))
            : Object.entries(update).map(([column, value]) => concat([identifier(column), trusted(' = '), this.value(value)]))
        return concat([
            trusted(' on conflict ('),
            sql.join(uniqueBy.map((column) => identifier(column))),
            trusted(') do update set '),
            sql.join(assignments),
        ])
    }

    compileUpdate(query: QueryState, values: Values): Sql {
        const table = writeTable(query)
        const assignments = sql.join(
            Object.entries(values).map(([column, value]) => concat([identifier(this.assigned(column)), trusted(' = '), this.value(value)])),
        )
        return concat([trusted('update '), this.table(table), trusted(' set '), assignments, this.writeConditions(query, table)])
    }

    compileDelete(query: QueryState): Sql {
        const table = writeTable(query)
        return concat([trusted('delete from '), this.table(table), this.writeConditions(query, table)])
    }

    /** The column an update assigns. PostgreSQL and SQLite take it unqualified. */
    protected assigned(column: string): string {
        return column.slice(column.lastIndexOf('.') + 1)
    }

    /**
     * The where clause of an update or delete. With joins, an order or a limit, the rows are chosen by a subquery on
     * the database's row id: PostgreSQL and SQLite cannot join, order or limit an update directly.
     */
    protected writeConditions(query: QueryState, table: string): Sql {
        const chosen = query.joins.length > 0 || query.orders.length > 0 || query.limit !== null || query.offset !== null
        if (!chosen) return query.wheres.length > 0 ? concat([trusted(' where '), this.conditions(query.wheres)]) : sql.empty
        const [name, alias] = splitAlias(table)
        const rowId = concat([identifier(alias ?? name), trusted(`.${this.rowId()}`)])
        const inner = this.selectStatement({ ...query, columns: [{ type: 'raw', sql: rowId }], distinct: false, lock: null, unions: [] })
        return concat([trusted(` where ${this.rowId()} in (`), inner, trusted(')')])
    }

    /** The column that names a row physically: `ctid`, `rowid`. */
    protected rowId(): string {
        throw new UnsupportedByDatabaseError(
            'update() or delete() with a join, an order or a limit',
            this.label,
            'Select the ids first, then update or delete whereIn() them.',
        )
    }

    abstract compileColumns(table: string): Sql
}

/** A limit or offset, checked again here because the grammar writes it into the statement. */
function checkCount(count: number | null): number | null {
    if (count !== null && !(Number.isSafeInteger(count) && count >= 0)) {
        throw new InvalidQueryError(`A limit or offset must be a whole number of zero or more, not ${String(count)}.`)
    }
    return count
}

/** The table a write changes. */
export function writeTable(query: QueryState): string {
    if (query.from?.type !== 'table') {
        throw new InvalidQueryError('An insert, update or delete needs a table: db.table(name). A subquery cannot be written to.')
    }
    return query.from.name
}
