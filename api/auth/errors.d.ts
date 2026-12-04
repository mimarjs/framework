import { MimarError } from '../errors/index.ts';
import { type Handler, type HttpRequest, type HttpResponse } from '../http/index.ts';
/** The session key that holds where a guest was going when they were sent to sign in. */
export declare const intendedKey = "_intended";
/** Whether the request wants JSON rather than a page. */
export declare function wantsJson(request: HttpRequest<unknown>): boolean;
/** The path of a page of `auth.pages`, which takes no route parameters. */
export declare function pagePath(handler: Handler<any>): string;
/**
 * Thrown when a signed-in user is needed and there is none. JSON clients get 401; a browser is sent to the login page of
 * `auth.pages` and, after signing in, back to the page it asked for (`auth.redirectIntended()`). Without `auth.pages` it
 * is a 401 page.
 */
export declare class AuthenticationError extends MimarError {
    constructor(message?: string);
    render(request: HttpRequest<unknown>): HttpResponse | null;
}
