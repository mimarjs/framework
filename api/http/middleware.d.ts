import type { HttpRequest } from './request.ts';
import { HttpResponse } from './response.ts';
import type { Middleware } from './types.ts';
declare const factoryTag: unique symbol;
/** A middleware factory made by `defineMiddleware`: call it with options to get the middleware. */
export type MiddlewareFactory<A extends unknown[] = unknown[]> = ((...options: A) => Middleware) & {
    readonly [factoryTag]: true;
    readonly label: string;
};
/**
 * Defines configurable middleware. The returned factory tags every middleware it makes, so `.without(factory)`,
 * `stack.replace(factory, …)` and `route:list` can recognise it whatever its options.
 */
export declare function defineMiddleware<A extends unknown[]>(make: (...options: A) => Middleware, label?: string): MiddlewareFactory<A>;
/** The factory a middleware was made by, if any. */
export declare function factoryOf(middleware: Middleware): unknown;
/** Whether `middleware` is `target`, or was made by the factory `target`. */
export declare function isMiddleware(middleware: Middleware, target: unknown): boolean;
/** The name `route:list` shows for a middleware. */
export declare function middlewareName(middleware: Middleware): string;
type Target = Middleware | MiddlewareFactory<never[]>;
/** An ordered list of middleware that the application and providers adjust before boot finishes. */
export declare class MiddlewareStack {
    #private;
    constructor(name: string, items?: readonly Middleware[]);
    append(...middleware: Middleware[]): this;
    prepend(...middleware: Middleware[]): this;
    remove(target: Target): this;
    replace(target: Target, replacement: Middleware): this;
    before(target: Target, ...middleware: Middleware[]): this;
    after(target: Target, ...middleware: Middleware[]): this;
    has(target: Target): boolean;
    list(): readonly Middleware[];
}
/** What `.withMiddleware((middleware) => …)` and `app.middleware()` receive. */
export declare class MiddlewareConfig {
    readonly global: MiddlewareStack;
    readonly web: MiddlewareStack;
    readonly api: MiddlewareStack;
    constructor(defaults?: {
        global?: readonly Middleware[];
        web?: readonly Middleware[];
        api?: readonly Middleware[];
    });
}
/**
 * Composes middleware around a final step. Built once per route, not per request. With `rescue`, an error thrown by a
 * middleware becomes a response right there, so the middleware around it (the session, cookies) still sees a response:
 * `next` never throws.
 */
export declare function compose(stack: readonly Middleware[], last: (request: HttpRequest) => Promise<HttpResponse>, rescue?: (error: unknown, request: HttpRequest) => Promise<HttpResponse>): (request: HttpRequest) => Promise<HttpResponse>;
/**
 * The headers `securityHeaders()` sets with its defaults, minus HSTS. Answers made before the global stack runs (the
 * health route, a 501 for an unknown method, a 400 for a malformed request) carry them as they are.
 */
export declare const fixedSecurityHeaders: Readonly<Record<string, string>>;
/** Sets the headers every response should carry: nosniff, a referrer policy, frame protection, and HSTS on https. */
export declare const securityHeaders: MiddlewareFactory<[options?: {
    hsts?: boolean;
    frameOptions?: 'DENY' | 'SAMEORIGIN' | false;
} | undefined]>;
/**
 * Answers 400 for a request to a host not in `hosts`: `example.com` is that host only, `*.example.com` its subdomains
 * (not `example.com` itself). The default global stack lists APP_URL's host and its subdomains, outside local and testing.
 */
export declare const trustHosts: MiddlewareFactory<[hosts: readonly string[]]>;
export interface CorsOptions {
    /** Paths CORS applies to, with `*` wildcards. Default: `/api/*`. */
    paths?: readonly string[];
    /** Allowed origins; `*` allows any. Default: any. */
    origins?: readonly string[];
    methods?: readonly string[];
    headers?: readonly string[];
    exposedHeaders?: readonly string[];
    credentials?: boolean;
    maxAge?: number;
}
/**
 * Cross-origin resource sharing, including preflight requests. With a list of origins, every answer on the CORS paths
 * says `Vary: Origin`, refusals and requests without an Origin included: the answer depends on that header.
 */
export declare const cors: MiddlewareFactory<[options?: CorsOptions | undefined]>;
/** Answers 403 unless the URL carries a valid signature (from `signedRoute` or `temporarySignedRoute`). */
export declare const validateSignature: MiddlewareFactory<[]>;
export {};
