import { MimarError } from '../errors/index.ts';
/** The column type families the codecs know. */
export type ValueFamily = 'instant' | 'date' | 'time' | 'boolean' | 'json' | 'integer' | 'decimal' | 'binary' | 'text' | 'unknown';
/** Thrown when a value cannot be bound. */
export declare class UnbindableValueError extends MimarError {
    constructor(position: number, what: string, fix: string);
}
/** Thrown when a stored value cannot be read as its column's type (text that is not JSON in a JSON column). */
export declare class UnreadableValueError extends MimarError {
    constructor(column: string, family: ValueFamily, value: unknown, cause: unknown);
}
/** Converts one result value, naming the column when it cannot be read. */
export declare function readColumn(column: string, value: unknown, family: ValueFamily): unknown;
/** `2026-12-04 10:00:00.123456`: UTC, microseconds, the same width for every value so text comparison orders them. */
export declare function formatInstant(instant: Temporal.Instant): string;
/** Reads a timestamp written by any of the three databases: with or without `T`, a zone, or fractional seconds. */
export declare function parseInstant(text: string): Temporal.Instant;
/**
 * The ISO form `Temporal.Instant#toString()` gives for a timestamp the databases write in UTC
 * (`2026-12-04 10:00:00.1234+00`: a space or `T`, up to nine fractional digits, no zone or `Z`, `+00`, `+00:00`), or
 * null for any other text. Trailing zeros of the fraction are dropped, as Temporal drops them.
 */
export declare function isoInstantText(text: string): string | null;
/**
 * Reads a timestamp the database wrote. The usual UTC text becomes an instant that is parsed when it is first used;
 * any other text is parsed now (and throws when it is not a time).
 */
export declare function readInstant(text: string): Temporal.Instant;
export type BindStyle = {
    /** How a boolean is sent: as itself, or as 1 and 0. */
    readonly booleans: 'native' | 'integer';
    /** How a bigint is sent: as itself, or as decimal text. */
    readonly bigints: 'native' | 'text';
    /** How an instant is sent: the shared text form, or ISO 8601 with `Z`. */
    readonly instants: 'text' | 'iso';
    /** How bytes are sent. */
    readonly binary: 'uint8array' | 'buffer';
};
/** Converts one bound value for a driver. */
export declare function bindValue(value: unknown, position: number, style: BindStyle): unknown;
/** The family of a column from its declared type name (`timestamp(6)`, `TINYINT(1)`, `jsonb`, `INTEGER`). */
export declare function familyOf(declared: string | null | undefined): ValueFamily;
/** Converts one result value of a known family. Values of another shape (a NULL, an expression) pass through. */
export declare function readValue(value: unknown, family: ValueFamily): unknown;
/** A bigint that fits in a number becomes one; a larger one stays a bigint. */
export declare function safeInteger(value: unknown): unknown;
