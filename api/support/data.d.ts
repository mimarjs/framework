/**
 * Objects that are not plain data but can say what they are, for the refusal's message. Model instances implement
 * it, so a model in a cached value or a job payload is named as one.
 */
export declare const plainDataKey: unique symbol;
/** What an object implementing `plainDataKey` says it is: a model, with its class name. */
export interface PlainDataDescription {
    readonly kind: 'model';
    readonly name: string;
}
/** Thrown by `encodePlainData`; the caller turns it into its own message (a cache value, a job payload). */
export declare class NotPlainDataError extends Error {
    /** Where the value is, such as `post` or `items[2].author`; '' for the value itself. */
    readonly path: string;
    /** What was found there, for a sentence: `a Map`, `a function`, `a bigint`. */
    readonly found: string;
    /** Set when the value is a model instance: its class name. */
    readonly model: string | null;
    constructor(path: string, found: string, model?: string | null);
}
/**
 * Encodes plain data as text: `null`, booleans, finite numbers, strings, arrays, objects made by `{}`, and `Temporal`
 * values. Keys whose value is `undefined` are left out and `undefined` array items become `null`, as in JSON.
 * Anything else throws NotPlainDataError naming where it is.
 */
export declare function encodePlainData(value: unknown): string;
/** Reads text written by `encodePlainData`, with its `Temporal` values revived. */
export declare function decodePlainData(text: string): unknown;
