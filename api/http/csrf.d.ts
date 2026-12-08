import { HttpError } from '../errors/index.ts';
/** The CSRF check failed: the form is older than the session, or the request did not come from this site. 419. */
export declare class TokenMismatchError extends HttpError {
    constructor();
}
export interface CsrfOptions {
    /** Paths that are never checked, such as webhooks: `['/webhooks/*']`. */
    except?: readonly string[];
    /** Trust only the browser's Sec-Fetch-Site header: a request without it fails, whatever token it carries. */
    originOnly?: boolean;
}
/**
 * Protects the session from requests other sites make the browser send:
 *
 * 1. GET, HEAD and OPTIONS pass.
 * 2. A request the browser marks `Sec-Fetch-Site: same-origin` passes.
 * 3. Any other request carries the session's token: the `_token` form field, the X-CSRF-TOKEN header, or the
 *    X-XSRF-TOKEN header (the XSRF-TOKEN cookie this middleware sets, which Axios-style clients send back). A request
 *    the browser marks `cross-site` or `same-site` carries it in a header: its body is not read.
 * 4. Otherwise it fails with TokenMismatchError, 419.
 *
 * In the web group, after startSession().
 */
export declare const csrf: import("./middleware.ts").MiddlewareFactory<[options?: CsrfOptions | undefined]>;
