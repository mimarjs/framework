import { HttpError, MimarError } from '../errors/index.ts';
/**
 * Thrown by `user()` when the callback does not belong to a sign-in this session started: a callback URL opened again,
 * one from another browser, or one whose session expired. 403.
 */
export declare class InvalidStateError extends HttpError {
    constructor();
}
/** Thrown by `user()` when the user declined at the provider. 403; most applications send them back to the login page. */
export declare class AccessDeniedError extends HttpError {
    /** The provider the user declined at. */
    readonly provider: string;
    constructor(provider: string);
}
/**
 * Thrown when a provider fails: it cannot be reached, refuses the token exchange, or answers with something that does
 * not check out. 502 and reported; the message, which says why, goes to the log and not to the visitor.
 */
export declare class ProviderError extends MimarError {
    /** The provider that failed. */
    readonly provider: string;
    constructor(provider: string, message: string, options?: {
        cause?: unknown;
    });
}
