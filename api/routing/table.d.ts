import type { StartupProblem } from '../errors/index.ts';
import { type Handler, type MatchResult, type Method, type ResolvedRoute, type RouteMatcher } from '../http/index.ts';
import type { RouteDefinition } from './router.ts';
/** One row of `route:list`. */
export interface RouteListing {
    readonly methods: readonly Method[];
    readonly path: string;
    readonly handler: string;
    readonly middleware: readonly string[];
    readonly group: 'web' | 'api' | null;
    readonly source: string;
}
export declare class RouteTable implements RouteMatcher {
    #private;
    constructor(definitions: readonly RouteDefinition[], fallback?: RouteDefinition | null, appUrl?: string);
    /** Problems found while compiling: conflicting routes, a handler on two paths. Reported at boot. */
    problems(): readonly StartupProblem[];
    /** The application's base URL, for absolute URLs outside a request. */
    get appUrl(): string;
    fallback(): ResolvedRoute | null;
    /** Every route, in the order it was registered, without the fallback. */
    all(): readonly ResolvedRoute[];
    match(method: Method, path: string, _host: string): MatchResult;
    /** The routes for `route:list`, sorted by path. */
    list(): RouteListing[];
    /** The routes `route()` can link to, in the order they were registered: what `mimar types` writes for the browser. */
    linkable(): readonly {
        readonly methods: readonly Method[];
        readonly path: string;
        readonly handler: Handler<never>;
    }[];
    /** The route `handler` is registered on, for URL generation. */
    routeOf(handler: Handler<any>, helper: string): RouteDefinition;
}
/** Explains a route table to a person: the handlers registered, for messages. */
export declare function describeHandlers(table: RouteTable): string;
