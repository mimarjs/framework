import { MimarError } from '../errors/index.ts';
/** No row of the model has the key, or matches the query. Rendered as 404. */
export declare class ModelNotFoundError extends MimarError {
    /** The model's name: `Post`. */
    readonly model: string;
    /** The keys looked for, when the lookup was by key. */
    readonly ids: readonly unknown[];
    constructor(model: string, ids?: readonly unknown[], message?: string);
}
/** A value names a column the model does not declare. */
export declare class UnknownModelColumnError extends MimarError {
    constructor(model: string, property: string, columns: readonly string[]);
}
/** A value cannot be written to, or read from, its column: an enum value not in the list, an integer out of range. */
export declare class InvalidModelValueError extends MimarError {
    constructor(message: string);
}
/** A model class used in a way the framework does not support: `new Post()`, a model with no primary key column. */
export declare class ModelDefinitionError extends MimarError {
    constructor(message: string);
}
/** A relationship name the model does not declare: `with('coments')`. */
export declare class UnknownRelationError extends MimarError {
    constructor(model: string, name: string, relations: readonly string[]);
}
/**
 * A relationship read on a row that did not load it. Thrown in `local` and `testing` only, where rows are wrapped to
 * catch it; in production the property is undefined.
 */
export declare class RelationNotLoadedError extends MimarError {
    constructor(model: string, name: string, variable: string);
}
