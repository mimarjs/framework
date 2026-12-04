// PostgreSQL's grammar.
import { InvalidQueryError } from '../errors.ts'
import type { DatePart, JsonPath, Operator } from '../query/state.ts'
import { bound, identifier, type Sql, sql, trusted } from '../sql.ts'
import { BaseGrammar, concat } from './grammar.ts'

export class PgsqlGrammar extends BaseGrammar {
    readonly name = 'pgsql'
    readonly label = 'PostgreSQL'

    override placeholder(index: number): string {
        return `$${index + 1}`
    }

    /** PostgreSQL matches patterns on text only: other columns are cast. It has `ilike` of its own. */
    protected override compare(left: Sql, operator: Operator, right: Sql): Sql {
        if (operator === 'like' || operator === 'not like' || operator === 'ilike') {
            return concat([left, trusted(`::text ${operator} `), right])
        }
        return super.compare(left, operator, right)
    }

    protected override like(column: Sql, pattern: string, caseSensitive: boolean, not: boolean): Sql {
        const like = caseSensitive ? 'like' : 'ilike'
        return concat([column, trusted(`::text ${not ? 'not ' : ''}${like} `), bound(pattern)])
    }

    protected override datePart(part: DatePart, column: Sql): Sql {
        if (part === 'date' || part === 'time') return concat([column, trusted(`::${part}`)])
        return concat([trusted(`extract(${part} from `), column, trusted(')')])
    }

    /** The vectors of the columns joined, matched against the terms. A null column counts as empty text. */
    protected override fullText(columns: readonly string[], terms: string, language: string, mode: 'natural' | 'boolean'): Sql {
        if (!/^[a-z_]+$/.test(language)) {
            throw new InvalidQueryError(
                `whereFullText() was given the language "${language}". A text search configuration is a lowercase name, like english or simple.`,
            )
        }
        const vectors = columns.map((column) =>
            concat([trusted(`to_tsvector('${language}', coalesce(`), identifier(column), trusted(`, ''))`)]),
        )
        const query = mode === 'boolean' ? 'websearch_to_tsquery' : 'plainto_tsquery'
        return concat([
            trusted('('),
            sql.join(vectors, trusted(' || ')),
            trusted(`) @@ ${query}('${language}', `),
            bound(terms),
            trusted(')'),
        ])
    }

    /** The JSON at the path, as `jsonb`. Keys and indexes are bound, typed so an index is not read as a key. */
    #json(column: Sql, path: JsonPath): Sql {
        const steps = path.map((segment) =>
            concat([trusted(' -> '), bound(segment), trusted(typeof segment === 'number' ? '::int' : '::text')]),
        )
        return concat([trusted('('), column, ...steps, trusted(')::jsonb')])
    }

    protected override jsonContains(column: Sql, path: JsonPath, value: unknown, not: boolean): Sql {
        const contains = concat([this.#json(column, path), trusted(' @> '), bound(JSON.stringify(value)), trusted('::jsonb')])
        return not ? concat([trusted('not coalesce('), contains, trusted(', false)')]) : contains
    }

    protected override jsonLength(column: Sql, path: JsonPath): Sql {
        const json = this.#json(column, path)
        return concat([trusted('case when jsonb_typeof('), json, trusted(") = 'array' then jsonb_array_length("), json, trusted(') end')])
    }

    protected override rowId(): string {
        return 'ctid'
    }

    compileColumns(table: string): Sql {
        const dot = table.indexOf('.')
        const where =
            dot === -1
                ? sql`table_schema = current_schema() and table_name = ${table}`
                : sql`table_schema = ${table.slice(0, dot)} and table_name = ${table.slice(dot + 1)}`
        return sql`select column_name as name from information_schema.columns where ${where} order by ordinal_position`
    }
}
