import type { AnyModel, Query } from '../model/index.ts';
/** The key a model class answers database rules under. `mimarjs/model` implements it on every model. */
export declare const presenceKey: unique symbol;
/** What narrows the rows a database rule looks at. */
export interface PresenceOptions {
    /** A row, or its key, that does not count: the row being updated, for `unique`. */
    readonly ignore?: unknown;
    /** Narrows the query: `(query) => query.where('teamId', team.id)`. */
    readonly constrain?: ((query: never) => unknown) | undefined;
}
/** A model's answer for one of its columns. */
export interface Presence {
    /** The column's property. */
    readonly column: string;
    /** Whether a row holds `value` in the column, among the rows the options leave. Joins the ambient transaction. */
    exists(value: unknown, options: PresenceOptions): Promise<boolean>;
}
/** A class that answers database rules: every model. */
export interface PresenceSource {
    /** The answer for `column` (default: the primary key). Throws when the model has no such column. */
    [presenceKey](column: string | undefined, helper: string): Presence;
}
/** The options of `unique()`. */
export interface UniqueOptions<M extends AnyModel> {
    /** A row, or its key, that may hold the value: the row a profile form updates. */
    readonly ignore?: InstanceType<M> | number | string | bigint | null | undefined;
    /** Narrows the rows that count: `(query) => query.where('teamId', team.id)`. */
    readonly where?: (query: Query<M>) => Query<M>;
}
/** The model's answer for a rule, or an error naming the mistake. Runs when the rule is declared. */
export declare function presenceOf(model: unknown, column: unknown, helper: string): Presence;
