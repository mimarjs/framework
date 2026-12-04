// SQLite's grammar. Where SQLite lacks a feature the others have, it is emulated when the emulation is exact
// (case-sensitive like through `glob`, JSON containment of scalars through `json_each`) and refused otherwise.
import type { IsolationLevel } from '../contract.ts'
import { UnsupportedByDatabaseError } from '../errors.ts'
import type { DatePart, JsonPath, Lock } from '../query/state.ts'
import { bound, type Sql, sql, trusted } from '../sql.ts'
import { BaseGrammar, concat } from './grammar.ts'

const dateFormats: Readonly<Record<'year' | 'month' | 'day', string>> = { year: '%Y', month: '%m', day: '%d' }

/** A `like` pattern as a `glob` pattern: `%` and `_` become `*` and `?`, and glob's own wildcards are escaped. */
export function globPattern(pattern: string): string {
    let glob = ''
    for (const character of pattern) {
        if (character === '%') glob += '*'
        else if (character === '_') glob += '?'
        else if (character === '*' || character === '?' || character === '[') glob += `[${character}]`
        else glob += character
    }
    return glob
}

export class SqliteGrammar extends BaseGrammar {
    readonly name = 'sqlite'
    readonly label = 'SQLite'

    /** `begin immediate` takes the write lock at once, so two transactions never deadlock upgrading a read lock. SQLite is always serializable. */
    override begin(_isolation?: IsolationLevel): readonly string[] {
        return ['begin immediate']
    }

    /** SQLite does not take parentheses around the queries of a union, nor an order or limit inside them. */
    protected override unionMember(member: Sql): Sql {
        return concat([trusted('select * from ('), member, trusted(')')])
    }

    /** `like` is case-insensitive in SQLite; a case-sensitive match is a `glob`. */
    protected override like(column: Sql, pattern: string, caseSensitive: boolean, not: boolean): Sql {
        if (!caseSensitive) return super.like(column, pattern, false, not)
        return concat([column, trusted(not ? ' not glob ' : ' glob '), bound(globPattern(pattern))])
    }

    protected override datePart(part: DatePart, column: Sql): Sql {
        if (part === 'date' || part === 'time') return concat([trusted(`${part}(`), column, trusted(')')])
        return concat([trusted(`cast(strftime('${dateFormats[part]}', `), column, trusted(') as integer)')])
    }

    /** Scalars only: each must be the value at the path, or an element of the array there. */
    protected override jsonContains(column: Sql, path: JsonPath, value: unknown, not: boolean): Sql {
        const candidates: readonly unknown[] = Array.isArray(value) ? value : [value]
        if (candidates.some((candidate) => typeof candidate === 'object' && candidate !== null)) {
            throw new UnsupportedByDatabaseError(
                'whereJsonContains() with an object or a nested array',
                this.label,
                "Compare one key at a time: whereJsonContains('column->key', value).",
            )
        }
        const checks = candidates.map((candidate) =>
            concat([
                trusted('exists (select 1 from json_each('),
                column,
                trusted(', '),
                bound(this.jsonPath(path)),
                // Object members have text keys; array elements have integer keys, and a scalar has none.
                trusted(") where typeof(key) != 'text' and value is "),
                bound(candidate),
                trusted(')'),
            ]),
        )
        const all = checks.length === 0 ? trusted('1 = 1') : sql.join(checks, trusted(' and '))
        return concat([trusted(not ? 'not (' : '('), all, trusted(')')])
    }

    protected override jsonLength(column: Sql, path: JsonPath): Sql {
        const at = bound(this.jsonPath(path))
        return concat([
            trusted('case when json_type('),
            column,
            trusted(', '),
            at,
            trusted(") = 'array' then json_array_length("),
            column,
            trusted(', '),
            at,
            trusted(') end'),
        ])
    }

    /** SQLite needs a limit for an offset: -1 is none. */
    protected override limit(limit: number | null, offset: number | null): string {
        if (limit === null && offset !== null && offset > 0) return ` limit -1 offset ${offset}`
        return super.limit(limit, offset)
    }

    /** A SQLite transaction holds the database's write lock from `begin immediate`: rows need no lock of their own. */
    protected override lock(_lock: Lock): Sql {
        return sql.empty
    }

    protected override rowId(): string {
        return 'rowid'
    }

    compileColumns(table: string): Sql {
        const dot = table.indexOf('.')
        if (dot === -1) return sql`select name from pragma_table_info(${table})`
        return sql`select name from pragma_table_info(${table.slice(dot + 1)}, ${table.slice(0, dot)})`
    }
}
