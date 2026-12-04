import { MimarError } from '../errors/index.ts';
/** How a database writes placeholders and quotes identifiers. Each grammar provides one. */
export interface SqlDialect {
    /** The placeholder for the parameter at `index` (0-based): `?` or `$1`. */
    placeholder(index: number): string;
    /** One identifier (a table, a column, an alias), quoted. */
    quoteIdentifier(name: string): string;
}
/** A compiled statement: the text and its bound values, in order. */
export interface CompiledSql {
    readonly sql: string;
    readonly bindings: readonly unknown[];
}
type Part = {
    readonly kind: 'text';
    readonly text: string;
} | {
    readonly kind: 'value';
    readonly value: unknown;
} | {
    readonly kind: 'identifier';
    readonly name: string;
} | {
    readonly kind: 'sql';
    readonly sql: Sql;
};
/** Thrown when `sql.list()` is given an empty array. */
export declare class EmptySqlListError extends MimarError {
    constructor();
}
/** Thrown when an identifier is empty or contains a character no database accepts in one. */
export declare class InvalidIdentifierError extends MimarError {
    constructor(name: string);
}
declare const sqlBrand: unique symbol;
/** A fragment of SQL with its bound values. Build one with the `sql` tag. */
export declare class Sql {
    #private;
    readonly [sqlBrand] = true;
    /** Use the `sql` tag; this constructor is for the framework's grammars. */
    constructor(parts: readonly Part[]);
    /** True when the fragment has no text and no values. */
    get isEmpty(): boolean;
    /** Compiles to text and bindings for one database. Placeholders are numbered from `offset`. */
    compile(dialect: SqlDialect, offset?: number): CompiledSql;
    /** The fragment followed by `other`. */
    append(other: Sql): Sql;
    /** For debugging only: the text with `?` placeholders. */
    toString(): string;
}
/** Quotes `table.column` (or `schema.table.column`) segment by segment; `*` stays as it is. */
export declare function quoteQualified(name: string, dialect: SqlDialect): string;
export declare function isSql(value: unknown): value is Sql;
/** A literal string type: `sql.raw()` accepts `'now()'` but not a `string` variable. */
type Literal<T extends string> = string extends T ? never : T;
interface SqlTag {
    (strings: TemplateStringsArray, ...values: readonly unknown[]): Sql;
    /** A table or column name, quoted by the database's grammar. `'posts.id'` is qualified. */
    identifier(name: string): Sql;
    /** `(?, ?, ?)` for each value. An empty array throws: SQL has no empty list. */
    list(values: readonly unknown[]): Sql;
    /** The fragments joined by `separator` (a comma by default). */
    join(fragments: readonly Sql[], separator?: Sql): Sql;
    /** Text inserted as it is. Only a string literal is accepted, so a variable cannot slip in without a visible cast. */
    raw<T extends string>(text: Literal<T>): Sql;
    /** An empty fragment. */
    readonly empty: Sql;
}
/**
 * The raw SQL tag. Interpolated values are bound parameters:
 *
 *     db.select(sql`select * from posts where id = ${id}`)
 */
export declare const sql: SqlTag;
/** Builds an `Sql` from trusted framework text (grammars). Not exported from the module. */
export declare function trusted(text: string): Sql;
/** A bound value as an `Sql` fragment. */
export declare function bound(value: unknown): Sql;
/** An identifier as an `Sql` fragment, without the checks of `sql.identifier` repeated by callers. */
export declare function identifier(name: string): Sql;
export {};
