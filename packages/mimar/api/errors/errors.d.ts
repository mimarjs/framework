export interface MimarErrorOptions {
    /** The HTTP status the error renders as. Without one, an error renders as 500. */
    status?: number;
    /** Values logged with the error. Never shown to the user. */
    context?: Record<string, unknown>;
    cause?: unknown;
}
/**
 * The base of every error the framework throws. `code` is stable across versions (`E_ROUTE_CONFLICT`), so tools and
 * tests can match on it; the message says what is wrong, where, and what to do.
 */
export declare class MimarError extends Error {
    readonly code: string;
    status?: number;
    context?: Record<string, unknown>;
    constructor(code: string, message: string, options?: MimarErrorOptions);
}
/** An error that is answered with an HTTP status: what `abort()` throws. */
export declare class HttpError extends MimarError {
    readonly headers: Readonly<Record<string, string>>;
    /** `code` defaults to `E_HTTP_<status>`; subclasses name their own (`E_TOKEN_MISMATCH`). */
    constructor(status: number, message?: string, headers?: Record<string, string>, code?: string);
}
/** Stops the request with an HTTP error status: `abort(404)`, `abort(403, 'Only the author can do that.')`. */
export declare function abort(status: number, message?: string, headers?: Record<string, string>): never;
/** Aborts with `status` when `condition` is truthy. */
export declare function abortIf(condition: unknown, status: number, message?: string): asserts condition is false | null | undefined | 0 | '';
/** Aborts with `status` unless `condition` is truthy. */
export declare function abortUnless(condition: unknown, status: number, message?: string): asserts condition;
/** One problem found while starting the application. */
export interface StartupProblem {
    readonly code: string;
    readonly message: string;
    readonly file?: string;
    readonly fix?: string;
}
/** Every problem found while starting, reported together. */
export declare class StartupError extends MimarError {
    readonly problems: readonly StartupProblem[];
    constructor(problems: readonly StartupProblem[]);
}
