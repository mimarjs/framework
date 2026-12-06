// Database rules (`unique`, `exists`) without a database: a model class answers them under a shared symbol, so this
// module imports the model layer's types only, and validation works where no database driver is installed.
import { MimarError } from '../errors/index.ts'
import type { AnyModel, Query } from '../model/index.ts'

/** The key a model class answers database rules under. `mimarjs/model` implements it on every model. */
export const presenceKey: unique symbol = Symbol.for('mimar.presence')

/** What narrows the rows a database rule looks at. */
export interface PresenceOptions {
    /** A row, or its key, that does not count: the row being updated, for `unique`. */
    readonly ignore?: unknown
    /** Narrows the query: `(query) => query.where('teamId', team.id)`. */
    readonly constrain?: ((query: never) => unknown) | undefined
}

/** A model's answer for one of its columns. */
export interface Presence {
    /** The column's property. */
    readonly column: string
    /** Whether a row holds `value` in the column, among the rows the options leave. Joins the ambient transaction. */
    exists(value: unknown, options: PresenceOptions): Promise<boolean>
}

/** A class that answers database rules: every model. */
export interface PresenceSource {
    /** The answer for `column` (default: the primary key). Throws when the model has no such column. */
    [presenceKey](column: string | undefined, helper: string): Presence
}

/** The options of `unique()`. */
export interface UniqueOptions<M extends AnyModel> {
    /** A row, or its key, that may hold the value: the row a profile form updates. */
    readonly ignore?: InstanceType<M> | number | string | bigint | null | undefined
    /** Narrows the rows that count: `(query) => query.where('teamId', team.id)`. */
    readonly where?: (query: Query<M>) => Query<M>
}

/** The model's answer for a rule, or an error naming the mistake. Runs when the rule is declared. */
export function presenceOf(model: unknown, column: unknown, helper: string): Presence {
    const answer = typeof model === 'function' ? (model as Partial<PresenceSource>)[presenceKey] : undefined
    if (typeof answer !== 'function') {
        throw new MimarError(
            'E_INVALID_RULE',
            `${helper} takes a model class first: v.string().${helper.replace('()', '')}(User, 'email'). Database rules are answered by models.`,
        )
    }
    if (column !== undefined && (typeof column !== 'string' || column === '')) {
        throw new MimarError('E_INVALID_RULE', `${helper} takes the name of a column second, or nothing for the primary key.`)
    }
    return answer.call(model, column, helper)
}
