import { MimarError } from '../errors/index.ts'

/** No row of the model has the key, or matches the query. Rendered as 404. */
export class ModelNotFoundError extends MimarError {
    /** The model's name: `Post`. */
    readonly model: string
    /** The keys looked for, when the lookup was by key. */
    readonly ids: readonly unknown[]

    constructor(model: string, ids: readonly unknown[] = [], message?: string) {
        const shown = ids.map((id) => (typeof id === 'string' ? JSON.stringify(id) : String(id))).join(', ')
        super('E_MODEL_NOT_FOUND', message ?? (ids.length === 0 ? `No ${model} matches the query.` : `No ${model} has the key ${shown}.`), {
            status: 404,
            context: { model },
        })
        this.model = model
        this.ids = ids
    }
}

/** A value names a column the model does not declare. */
export class UnknownModelColumnError extends MimarError {
    constructor(model: string, property: string, columns: readonly string[]) {
        super('E_UNKNOWN_MODEL_COLUMN', `${model} has no column "${property}". Its columns are: ${columns.join(', ')}`, {
            context: { model, property },
        })
    }
}

/** A value cannot be written to, or read from, its column: an enum value not in the list, an integer out of range. */
export class InvalidModelValueError extends MimarError {
    constructor(message: string) {
        super('E_INVALID_MODEL_VALUE', message)
    }
}

/** A model class used in a way the framework does not support: `new Post()`, a model with no primary key column. */
export class ModelDefinitionError extends MimarError {
    constructor(message: string) {
        super('E_INVALID_MODEL', message)
    }
}

/** A relationship name the model does not declare: `with('coments')`. */
export class UnknownRelationError extends MimarError {
    constructor(model: string, name: string, relations: readonly string[]) {
        super(
            'E_UNKNOWN_RELATION',
            relations.length === 0
                ? `${model} has no relationship "${name}": it declares none. Declare them in relations(): override relations() { return { user: belongsTo(() => User) } }`
                : `${model} has no relationship "${name}". Its relationships are: ${relations.join(', ')}.`,
            { context: { model, relation: name } },
        )
    }
}

/**
 * A relationship read on a row that did not load it. Thrown in `local` and `testing` only, where rows are wrapped to
 * catch it; in production the property is undefined.
 */
export class RelationNotLoadedError extends MimarError {
    constructor(model: string, name: string, variable: string) {
        super(
            'E_RELATION_NOT_LOADED',
            `${model}.${name} was read but not loaded. Add .with('${name}') to the query, or call ${variable}.load('${name}').`,
            { context: { model, relation: name } },
        )
    }
}
