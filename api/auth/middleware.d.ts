import { type HttpRequest, type Middleware } from '../http/index.ts';
import { type AuthUser } from './auth.ts';
/**
 * Reads the signed-in user for the request: from the session, else from a "remember me" cookie. In the web group, after
 * startSession(), once `withAuth((auth) => auth.session(User))` is set up.
 */
export declare const startAuth: import("../http/middleware.ts").MiddlewareFactory<[]>;
/** Lets only signed-in users through. A guest gets 401, or the login page of `auth.pages`. */
export declare const authenticate: import("../http/middleware.ts").MiddlewareFactory<[]>;
/** Lets only guests through: a signed-in user is sent to the home page of `auth.pages`, or to `/`. */
export declare const guest: import("../http/middleware.ts").MiddlewareFactory<[]>;
/**
 * Lets through users whose email address is verified (`emailVerifiedAt` is set). Others get 403, or the
 * verificationNotice page of `auth.pages`, and come back to the page they asked for once verified
 * (`auth.redirectIntended()`); a guest gets AuthenticationError.
 */
export declare const verified: import("../http/middleware.ts").MiddlewareFactory<[]>;
/**
 * Lets a signed-in user through when they confirmed their password (`auth.confirmPassword()`) within
 * AUTH_PASSWORD_TIMEOUT. Others get 423, or the confirmPassword page of `auth.pages`, and come back to the page they
 * asked for once confirmed (`auth.redirectIntended()`); a guest gets AuthenticationError. For pages that change how a
 * user signs in, such as two-factor settings.
 */
export declare const confirmPassword: import("../http/middleware.ts").MiddlewareFactory<[]>;
/** Finds the user a request authenticates as (by its bearer token), or null for a guest. */
export type AuthResolver = (request: HttpRequest<unknown>) => AuthUser | null | Promise<AuthUser | null>;
/**
 * Authenticates each request with `resolve`, for routes without a session (an API with tokens). When it returns a user,
 * that user is signed in for this request only. Put it before `authenticate()`:
 * `route.group({ middleware: [apiToken, authenticate()] }, …)`.
 */
export declare function authVia(resolve: AuthResolver): Middleware;
