/**
 * Loads the request's session, makes it available to `session`, `flash`, `old()` and `back()`, and saves it before the
 * response is written. In the `web` group by default.
 */
export declare const startSession: import("../http/middleware.ts").MiddlewareFactory<[]>;
