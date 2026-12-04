// MySQL's grammar, and MariaDB's where it differs.
import type { IsolationLevel } from '../contract.ts'
import { UnsupportedByDatabaseError } from '../errors.ts'
import type { JsonPath, Lock, QueryState, Values } from '../query/state.ts'
import { splitAlias } from '../query/state.ts'
import { bound, identifier, type Sql, sql, trusted } from '../sql.ts'
import { BaseGrammar, concat, writeTable } from './grammar.ts'

function isColumnList(update: readonly string[] | Values): update is readonly string[] {
    return Array.isArray(update)
}

export class MysqlGrammar extends BaseGrammar {
    readonly name: string = 'mysql'
    readonly label: string = 'MySQL'
    /** MySQL has no `insert … returning`; the driver reports the generated id. */
    override readonly returning: boolean = false

    override quoteIdentifier(name: string): string {
        return `\`${name.replaceAll('`', '``')}\``
    }

    override begin(isolation?: IsolationLevel): readonly string[] {
        return isolation === undefined ? ['start transaction'] : [`set transaction isolation level ${isolation}`, 'start transaction']
    }

    /** A binary comparison is case-sensitive whatever the column's collation. */
    protected override like(column: Sql, pattern: string, caseSensitive: boolean, not: boolean): Sql {
        if (!caseSensitive) return super.like(column, pattern, false, not)
        return concat([column, trusted(not ? ' not like cast(' : ' like cast('), bound(pattern), trusted(' as binary)')])
    }

    /** Needs a FULLTEXT index on exactly these columns. */
    protected override fullText(columns: readonly string[], terms: string, _language: string, mode: 'natural' | 'boolean'): Sql {
        return concat([
            trusted('match ('),
            sql.join(columns.map((column) => identifier(column))),
            trusted(') against ('),
            bound(terms),
            trusted(mode === 'boolean' ? ' in boolean mode)' : ' in natural language mode)'),
        ])
    }

    protected override jsonContains(column: Sql, path: JsonPath, value: unknown, not: boolean): Sql {
        const contains = concat([
            trusted('json_contains('),
            column,
            trusted(', '),
            bound(JSON.stringify(value)),
            trusted(', '),
            bound(this.jsonPath(path)),
            trusted(')'),
        ])
        return not ? concat([trusted('not coalesce('), contains, trusted(', 0)')]) : contains
    }

    protected override jsonLength(column: Sql, path: JsonPath): Sql {
        const at = bound(this.jsonPath(path))
        return concat([
            trusted('case when json_type(json_extract('),
            column,
            trusted(', '),
            at,
            trusted(")) = 'ARRAY' then json_length("),
            column,
            trusted(', '),
            at,
            trusted(') end'),
        ])
    }

    protected override random(): string {
        return 'rand()'
    }

    /** MySQL needs a limit for an offset: the largest one is none. */
    protected override limit(limit: number | null, offset: number | null): string {
        if (limit === null && offset !== null && offset > 0) return ` limit 18446744073709551615 offset ${offset}`
        return super.limit(limit, offset)
    }

    protected override insertIgnore(): string {
        return 'insert ignore into '
    }

    protected override ignoreConflicts(): string {
        return ''
    }

    protected override defaultValues(): string {
        return ' () values ()'
    }

    /** MySQL updates on any unique index: `uniqueBy` is not part of the statement. */
    protected override onConflict(_uniqueBy: readonly string[], update: readonly string[] | Values): Sql {
        const assignments = isColumnList(update)
            ? update.map((column) => concat([identifier(column), trusted(' = '), this.inserted(column)]))
            : Object.entries(update).map(([column, value]) => concat([identifier(column), trusted(' = '), this.value(value)]))
        return concat([trusted(this.insertedAlias()), trusted(' on duplicate key update '), sql.join(assignments)])
    }

    /** The row alias of an upsert's values (MySQL 8.0.19 and later). */
    protected insertedAlias(): string {
        return ` as ${this.quoteIdentifier('mimar_new')}`
    }

    /** The value an upsert inserted for `column`. */
    protected inserted(column: string): Sql {
        return concat([trusted(`${this.quoteIdentifier('mimar_new')}.`), identifier(column)])
    }

    /** MySQL joins, orders and limits an update itself; it has no offset there. */
    override compileUpdate(query: QueryState, values: Values): Sql {
        const table = this.#writeTable(query, 'update()')
        const assignments = sql.join(
            Object.entries(values).map(([column, value]) => concat([identifier(column), trusted(' = '), this.value(value)])),
        )
        const joins = query.joins.map((join) => concat([trusted(' '), this.join(join)]))
        return concat([trusted('update '), this.table(table), ...joins, trusted(' set '), assignments, this.#tail(query)])
    }

    override compileDelete(query: QueryState): Sql {
        const table = this.#writeTable(query, 'delete()')
        if (query.joins.length === 0) return concat([trusted('delete from '), this.table(table), this.#tail(query)])
        const [name, alias] = splitAlias(table)
        const joins = query.joins.map((join) => concat([trusted(' '), this.join(join)]))
        return concat([trusted('delete '), identifier(alias ?? name), trusted(' from '), this.table(table), ...joins, this.#tail(query)])
    }

    #writeTable(query: QueryState, operation: string): string {
        if (query.offset !== null && query.offset > 0) {
            throw new UnsupportedByDatabaseError(
                `${operation} with an offset`,
                this.label,
                'Select the ids first, then write whereIn() them.',
            )
        }
        if (query.joins.length > 0 && (query.orders.length > 0 || query.limit !== null)) {
            throw new UnsupportedByDatabaseError(
                `${operation} with a join and an order or limit`,
                this.label,
                'Select the ids first, then write whereIn() them.',
            )
        }
        return writeTable(query)
    }

    #tail(query: QueryState): Sql {
        const where = query.wheres.length > 0 ? concat([trusted(' where '), this.conditions(query.wheres)]) : sql.empty
        return concat([where, this.orderAndLimit({ ...query, offset: null })])
    }

    compileColumns(table: string): Sql {
        const dot = table.indexOf('.')
        const where =
            dot === -1
                ? sql`table_schema = database() and table_name = ${table}`
                : sql`table_schema = ${table.slice(0, dot)} and table_name = ${table.slice(dot + 1)}`
        return sql`select column_name as name from information_schema.columns where ${where} order by ordinal_position`
    }
}

export class MariadbGrammar extends MysqlGrammar {
    override readonly name: string = 'mariadb'
    override readonly label: string = 'MariaDB'

    /** MariaDB has no `for share`. */
    protected override lock(lock: Lock): Sql {
        if (lock.mode === 'update') return super.lock(lock)
        return trusted(` lock in share mode${lock.skipLocked ? ' skip locked' : lock.noWait ? ' nowait' : ''}`)
    }

    /** MariaDB has no row alias for an upsert's values; `values()` reads them. */
    protected override insertedAlias(): string {
        return ''
    }

    protected override inserted(column: string): Sql {
        return concat([trusted('values('), identifier(column), trusted(')')])
    }
}
