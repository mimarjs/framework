// Raw SQL as a tagged template. Every interpolated value becomes a bound parameter; the only ways to put text into the
// statement are `sql.identifier()` (quoted by the database's grammar), `sql.list()`, `sql.join()` and `sql.raw()`, which
// accepts a string literal type only. Methods that run SQL take an `Sql`, never a string, so a statement built by
// concatenating input does not type-check.
import { MimarError } from '../errors/index.ts'

/** How a database writes placeholders and quotes identifiers. Each grammar provides one. */
export interface SqlDialect {
    /** The placeholder for the parameter at `index` (0-based): `?` or `$1`. */
    placeholder(index: number): string
    /** One identifier (a table, a column, an alias), quoted. */
    quoteIdentifier(name: string): string
}

/** A compiled statement: the text and its bound values, in order. */
export interface CompiledSql {
    readonly sql: string
    readonly bindings: readonly unknown[]
}

type Part =
    | { readonly kind: 'text'; readonly text: string }
    | { readonly kind: 'value'; readonly value: unknown }
    | { readonly kind: 'identifier'; readonly name: string }
    | { readonly kind: 'sql'; readonly sql: Sql }

/** Thrown when `sql.list()` is given an empty array. */
export class EmptySqlListError extends MimarError {
    constructor() {
        super(
            'E_EMPTY_SQL_LIST',
            'sql.list() was given an empty array, and SQL has no empty list: `x in ()` is a syntax error. Handle the empty case before the query, or use the query builder, whose whereIn([]) matches nothing.',
        )
    }
}

/** Thrown when an identifier is empty or contains a character no database accepts in one. */
export class InvalidIdentifierError extends MimarError {
    constructor(name: string) {
        super(
            'E_INVALID_IDENTIFIER',
            `"${name}" is not a valid identifier. A table or column name is not empty and has no NUL character; to qualify a column write "table.column".`,
        )
    }
}

const sqlBrand = Symbol.for('mimar.sql')

/** A fragment of SQL with its bound values. Build one with the `sql` tag. */
export class Sql {
    readonly [sqlBrand] = true
    readonly #parts: readonly Part[]

    /** Use the `sql` tag; this constructor is for the framework's grammars. */
    constructor(parts: readonly Part[]) {
        this.#parts = parts
    }

    /** True when the fragment has no text and no values. */
    get isEmpty(): boolean {
        return this.#parts.every((part) => part.kind === 'text' && part.text === '') || this.#parts.length === 0
    }

    /** Compiles to text and bindings for one database. Placeholders are numbered from `offset`. */
    compile(dialect: SqlDialect, offset = 0): CompiledSql {
        const bindings: unknown[] = []
        const text = this.#write(dialect, bindings, offset)
        return { sql: text, bindings }
    }

    #write(dialect: SqlDialect, bindings: unknown[], offset: number): string {
        let text = ''
        for (const part of this.#parts) {
            switch (part.kind) {
                case 'text':
                    text += part.text
                    break
                case 'value':
                    text += dialect.placeholder(offset + bindings.length)
                    bindings.push(part.value)
                    break
                case 'identifier':
                    text += quoteQualified(part.name, dialect)
                    break
                case 'sql':
                    text += part.sql.#write(dialect, bindings, offset)
                    break
            }
        }
        return text
    }

    /** The fragment followed by `other`. */
    append(other: Sql): Sql {
        return new Sql([...this.#parts, { kind: 'sql', sql: other }])
    }

    /** For debugging only: the text with `?` placeholders. */
    toString(): string {
        return this.compile({ placeholder: () => '?', quoteIdentifier: (name) => `"${name.replaceAll('"', '""')}"` }).sql
    }
}

/** Quotes `table.column` (or `schema.table.column`) segment by segment; `*` stays as it is. */
export function quoteQualified(name: string, dialect: SqlDialect): string {
    if (name.length === 0 || name.includes('\0')) throw new InvalidIdentifierError(name)
    return name
        .split('.')
        .map((segment) => {
            if (segment.length === 0) throw new InvalidIdentifierError(name)
            return segment === '*' ? '*' : dialect.quoteIdentifier(segment)
        })
        .join('.')
}

export function isSql(value: unknown): value is Sql {
    return value instanceof Sql || (typeof value === 'object' && value !== null && (value as Record<symbol, unknown>)[sqlBrand] === true)
}

function tag(strings: TemplateStringsArray, ...values: readonly unknown[]): Sql {
    const parts: Part[] = []
    strings.forEach((text, index) => {
        if (text !== '') parts.push({ kind: 'text', text })
        if (index < values.length) {
            const value = values[index]
            parts.push(isSql(value) ? { kind: 'sql', sql: value } : { kind: 'value', value })
        }
    })
    return new Sql(parts)
}

/** A literal string type: `sql.raw()` accepts `'now()'` but not a `string` variable. */
type Literal<T extends string> = string extends T ? never : T

interface SqlTag {
    (strings: TemplateStringsArray, ...values: readonly unknown[]): Sql
    /** A table or column name, quoted by the database's grammar. `'posts.id'` is qualified. */
    identifier(name: string): Sql
    /** `(?, ?, ?)` for each value. An empty array throws: SQL has no empty list. */
    list(values: readonly unknown[]): Sql
    /** The fragments joined by `separator` (a comma by default). */
    join(fragments: readonly Sql[], separator?: Sql): Sql
    /** Text inserted as it is. Only a string literal is accepted, so a variable cannot slip in without a visible cast. */
    raw<T extends string>(text: Literal<T>): Sql
    /** An empty fragment. */
    readonly empty: Sql
}

const comma = new Sql([{ kind: 'text', text: ', ' }])

/**
 * The raw SQL tag. Interpolated values are bound parameters:
 *
 *     db.select(sql`select * from posts where id = ${id}`)
 */
export const sql: SqlTag = Object.assign(tag, {
    identifier: (name: string): Sql => {
        if (typeof name !== 'string' || name.length === 0 || name.includes('\0')) throw new InvalidIdentifierError(String(name))
        return new Sql([{ kind: 'identifier', name }])
    },
    list: (values: readonly unknown[]): Sql => {
        if (values.length === 0) throw new EmptySqlListError()
        const parts: Part[] = [{ kind: 'text', text: '(' }]
        values.forEach((value, index) => {
            if (index > 0) parts.push({ kind: 'text', text: ', ' })
            parts.push(isSql(value) ? { kind: 'sql', sql: value } : { kind: 'value', value })
        })
        parts.push({ kind: 'text', text: ')' })
        return new Sql(parts)
    },
    join: (fragments: readonly Sql[], separator: Sql = comma): Sql => {
        const parts: Part[] = []
        fragments.forEach((fragment, index) => {
            if (index > 0) parts.push({ kind: 'sql', sql: separator })
            parts.push({ kind: 'sql', sql: fragment })
        })
        return new Sql(parts)
    },
    raw: <T extends string>(text: Literal<T>): Sql => new Sql([{ kind: 'text', text: String(text) }]),
    empty: new Sql([]),
})

/** Builds an `Sql` from trusted framework text (grammars). Not exported from the module. */
export function trusted(text: string): Sql {
    return new Sql([{ kind: 'text', text }])
}

/** A bound value as an `Sql` fragment. */
export function bound(value: unknown): Sql {
    return new Sql([{ kind: 'value', value }])
}

/** An identifier as an `Sql` fragment, without the checks of `sql.identifier` repeated by callers. */
export function identifier(name: string): Sql {
    return new Sql([{ kind: 'identifier', name }])
}
