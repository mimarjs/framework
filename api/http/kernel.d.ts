import diagnostics from 'node:diagnostics_channel';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { type LogManager } from '../log/index.ts';
import { type ScopeApplication } from '../scope/index.ts';
import { type BodySource, HttpRequest } from './request.ts';
import { HttpResponse } from './response.ts';
import { type Middleware, type RouteMatcher } from './types.ts';
/** The request as the kernel receives it from a Node server, `app.fetch` or the test client. */
export interface IncomingRequest {
    method: string;
    /** Path and query, as sent: `/posts?page=2`. */
    target: string;
    headers: Headers;
    remoteAddress: string;
    /**
     * False when the caller did not say who sent the request (`fetch()` without an address): `remoteAddress` is then a
     * stand-in, and is never trusted as a proxy.
     */
    peerKnown?: boolean;
    /** Whether the connection itself was TLS. */
    encrypted: boolean;
    body: BodySource;
    raw: IncomingMessage | null;
    /** Aborted when the client goes away. */
    signal?: AbortSignal;
    /** Values for the request's scope, set before any middleware runs: a test's signed-in user. */
    slots?: readonly [symbol, unknown][];
}
/** A check the health route runs: `check.database()`, or your own with `check('billing', …)` from mimarjs/health. */
export interface HealthCheck {
    /** The name the health route lists when the check fails. */
    readonly name: string;
    /** How long the check may take, in milliseconds: 2,000 when omitted. */
    readonly timeout?: number;
    /** Throws when what it checks is unwell. `signal` is aborted when the check runs out of time. */
    run(signal: AbortSignal): Promise<void>;
}
export interface ErrorHandling {
    /** The application's renderers (`exceptions.render`); null when none applies. */
    render(error: unknown, request: HttpRequest<unknown>): Promise<HttpResponse | null>;
    /** The HTML page for an error status: the application's error pages, or the debug page. Null for the built-in page. */
    page?(status: number, message: string, error: unknown, request: HttpRequest<unknown>): Promise<HttpResponse | null>;
    /** Records an error (log and report hooks); the kernel calls it for 5xx and status-less errors. */
    report(error: unknown, context: Record<string, unknown>): void;
    debug: boolean;
}
export interface KernelOptions {
    app: ScopeApplication;
    matcher: RouteMatcher;
    middleware: {
        global: readonly Middleware[];
        web: readonly Middleware[];
        api: readonly Middleware[];
    };
    errors: ErrorHandling;
    trustedProxies: readonly string[];
    /** The configured URL (APP_URL), for requests that carry no usable Host. */
    appUrl: string;
    health?: {
        path: string;
        checks: readonly HealthCheck[];
    } | null;
    /** Serves files from this folder when no route matches a GET or HEAD (the `public/` folder). */
    publicDirectory?: string | null;
    /** Answers a GET or HEAD no route or public file matched, or gives null: the files of storage disks. */
    files?: ((request: HttpRequest, path: string) => Promise<HttpResponse | null>) | null;
    log?: LogManager | null;
}
/** Publishes start, end and error events for every request: `mimar:http.request`. */
export declare const httpRequestChannel: diagnostics.TracingChannel<{
    request: HttpRequest<unknown>;
    response?: HttpResponse;
}, {
    request: HttpRequest<unknown>;
    response?: HttpResponse;
}>;
export declare class HttpKernel {
    #private;
    constructor(options: KernelOptions);
    /** How many requests are being handled now. */
    get inFlight(): number;
    /** Waits until every request in flight has finished (graceful shutdown). */
    drain(): Promise<void>;
    /** A Node request listener. */
    readonly listener: (incoming: IncomingMessage, outgoing: ServerResponse) => void;
    /**
     * Handles a web-standard Request: for `app.fetch`, other runtimes and in-process tests. `remoteAddress` is the
     * connecting peer: without it, `request.ip` reads 127.0.0.1 and no forwarded header is believed, whatever
     * TRUSTED_PROXIES says. `slots` are scope values the request starts with (the test harness's signed-in user).
     */
    fetch(request: Request, remoteAddress?: string, options?: {
        slots?: readonly [symbol, unknown][];
    }): Promise<Response>;
}
