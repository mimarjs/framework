import type { Sql } from '../sql.ts';
/** The comparison operators. A closed set: anything else is a run-time error and a type error. */
export type Operator = '=' | '!=' | '<' | '<=' | '>' | '>=' | 'like' | 'not like' | 'ilike';
export declare const operators: readonly Operator[];
export type Conjunction = 'and' | 'or';
export type DatePart = 'date' | 'year' | 'month' | 'day' | 'time';
/** The keys (strings) and array indexes (numbers) after a JSON column: `'preferences->languages[0]'`. */
export type JsonPath = readonly (string | number)[];
export type AggregateFunction = 'count' | 'sum' | 'avg' | 'min' | 'max';
/** A query used inside another: `whereIn('id', subquery)`, `whereExists(…)`, `joinSub(…)`. */
export declare class Subquery {
    readonly state: QueryState;
    constructor(state: QueryState);
}
export type Where = {
    readonly type: 'basic';
    readonly boolean: Conjunction;
    readonly column: string;
    readonly operator: Operator;
    readonly value: unknown;
} | {
    readonly type: 'null';
    readonly boolean: Conjunction;
    readonly column: string;
    readonly not: boolean;
} | {
    readonly type: 'in';
    readonly boolean: Conjunction;
    readonly column: string;
    readonly values: readonly unknown[] | Subquery;
    readonly not: boolean;
} | {
    readonly type: 'between';
    readonly boolean: Conjunction;
    readonly column: string;
    readonly low: unknown;
    readonly high: unknown;
    readonly not: boolean;
} | {
    readonly type: 'column';
    readonly boolean: Conjunction;
    readonly first: string;
    readonly operator: Operator;
    readonly second: string;
} | {
    readonly type: 'date';
    readonly boolean: Conjunction;
    readonly part: DatePart;
    readonly column: string;
    readonly operator: Operator;
    readonly value: unknown;
} | {
    readonly type: 'like';
    readonly boolean: Conjunction;
    readonly column: string;
    readonly pattern: string;
    readonly caseSensitive: boolean;
    readonly not: boolean;
} | {
    readonly type: 'fullText';
    readonly boolean: Conjunction;
    readonly columns: readonly string[];
    readonly terms: string;
    readonly language: string;
    readonly mode: 'natural' | 'boolean';
} | {
    readonly type: 'jsonContains';
    readonly boolean: Conjunction;
    readonly column: string;
    readonly path: JsonPath;
    readonly value: unknown;
    readonly not: boolean;
} | {
    readonly type: 'jsonLength';
    readonly boolean: Conjunction;
    readonly column: string;
    readonly path: JsonPath;
    readonly operator: Operator;
    readonly value: number;
} | {
    readonly type: 'exists';
    readonly boolean: Conjunction;
    readonly query: Subquery;
    readonly not: boolean;
}
/** The one value a subquery reads, compared: `(select count(*) from comments where …) >= 3`. */
 | {
    readonly type: 'subquery';
    readonly boolean: Conjunction;
    readonly query: Subquery;
    readonly operator: Operator;
    readonly value: unknown;
} | {
    readonly type: 'raw';
    readonly boolean: Conjunction;
    readonly sql: Sql;
} | {
    readonly type: 'group';
    readonly boolean: Conjunction;
    readonly wheres: readonly Where[];
    readonly not: boolean;
};
export type SelectItem = {
    readonly type: 'column';
    readonly name: string;
} | {
    readonly type: 'raw';
    readonly sql: Sql;
}
/** The one value a subquery reads, as a column: `(select count(*) from comments where …) as comments_count`. */
 | {
    readonly type: 'subquery';
    readonly query: Subquery;
    readonly alias: string;
};
export type From = {
    readonly type: 'table';
    readonly name: string;
} | {
    readonly type: 'query';
    readonly query: Subquery;
    readonly alias: string;
};
export interface Join {
    readonly type: 'inner' | 'left' | 'cross';
    readonly table: From;
    readonly conditions: readonly Where[];
}
export type Order = {
    readonly type: 'column';
    readonly column: string;
    readonly direction: 'asc' | 'desc';
} | {
    readonly type: 'raw';
    readonly sql: Sql;
} | {
    readonly type: 'random';
};
export interface Lock {
    readonly mode: 'update' | 'share';
    readonly skipLocked: boolean;
    readonly noWait: boolean;
}
export interface Union {
    readonly query: Subquery;
    readonly all: boolean;
}
export interface QueryState {
    readonly from: From | null;
    readonly columns: readonly SelectItem[];
    readonly distinct: boolean;
    readonly joins: readonly Join[];
    readonly wheres: readonly Where[];
    readonly groups: readonly (string | Sql)[];
    readonly havings: readonly Where[];
    readonly orders: readonly Order[];
    readonly limit: number | null;
    readonly offset: number | null;
    readonly lock: Lock | null;
    /** Applied to the combined result: the orders, limit and offset above then belong to the whole union. */
    readonly unions: readonly Union[];
    /** `.all()` was called: `update()` and `delete()` may change every row. */
    readonly unscoped: boolean;
}
export declare const emptyState: QueryState;
/** One row's values for an insert or an update: a value is bound, an `Sql` fragment is written as it is. */
export type Values = Readonly<Record<string, unknown>>;
export interface InsertOptions {
    /** Skips rows that would break a unique index. */
    readonly ignore?: boolean;
    /** The column whose generated value the statement returns, where the database can (`insertGetId`). */
    readonly returning?: string;
}
/** `title as heading` as its two parts; the alias is undefined when there is none. */
export declare function splitAlias(name: string): readonly [string, string | undefined];
/** The name a column has in a result row: `posts.title` is `title`, `title as heading` is `heading`. */
export declare function resultName(name: string): string;
/** `preferences->languages[0]` as the column and its JSON path. */
export declare function parseJsonPath(path: string): {
    readonly column: string;
    readonly path: JsonPath;
};
