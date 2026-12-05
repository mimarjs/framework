import { HttpError, MimarError } from '../errors/index.ts';
import { type Handler, type HttpRequest, type HttpResponse } from '../http/index.ts';
/** The session key that holds where a guest was going when they were sent to sign in. */
export declare const intendedKey = "_intended";
/** Whether the request wants JSON rather than a page. */
export declare function wantsJson(request: HttpRequest<unknown>): boolean;
/** The path of a page of `auth.pages`, which takes no route parameters. */
export declare function pagePath(handler: Handler<any>): string;
/** Keeps the page a GET asked for, so `auth.redirectIntended()` goes back to it once the user has signed in or verified. */
export declare function rememberIntended(request: HttpRequest<unknown>): void;
/**
 * Thrown when a signed-in user is needed and there is none. JSON clients get 401; a browser is sent to the login page of
 * `auth.pages` and, after signing in, back to the page it asked for (`auth.redirectIntended()`). Without `auth.pages` it
 * is a 401 page.
 */
export declare class AuthenticationError extends MimarError {
    constructor(message?: string);
    render(request: HttpRequest<unknown>): HttpResponse | null;
}
/**
 * Thrown by `authorize()` when the signed-in user may not: 403 with the ability's message (or "This action is
 * unauthorized."), or a plain 404 for `denyAsNotFound()`, so the response does not confirm the record exists.
 */
export declare class AuthorizationError extends HttpError {
    /** The decision that denied. */
    readonly decision: {
        readonly allowed: boolean;
        readonly message?: string;
        readonly status?: 403 | 404;
    };
    constructor(decision?: {
        readonly allowed: boolean;
        readonly message?: string;
        readonly status?: 403 | 404;
    });
}
/**
 * Thrown by `verification.verify()` when a correctly signed link belongs to another user, or to an address the user no
 * longer has: 403.
 */
export declare class InvalidVerificationLinkError extends HttpError {
    constructor();
}
