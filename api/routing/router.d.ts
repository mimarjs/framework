import { type Handler, type Limits, type Method, type Middleware } from '../http/index.ts';
import { type DurationInput } from '../support/index.ts';
import { type PathParams } from './paths.ts';
import type { HeadData } from '../view/index.ts';
/** A test a parameter must pass for the route to match. */
export interface Constraint {
    readonly name: string;
    test(value: string): boolean;
}
/** Parameter constraints: `.where('post', where.number)`. */
export declare const where: Readonly<{
    number: Constraint;
    uuid: Constraint;
    ulid: Constraint;
    in: (...values: string[]) => Constraint;
    matches: (pattern: RegExp) => Constraint;
}>;
export interface GroupOptions {
    prefix?: string;
    middleware?: readonly Middleware[];
    without?: readonly unknown[];
    where?: Readonly<Record<string, Constraint>>;
    limits?: Partial<Limits>;
    timeout?: DurationInput | false;
}
/** One route as recorded: what the table compiles. */
export interface RouteDefinition {
    methods: Method[];
    path: string;
    handler: Handler<any>;
    kind: 'handler' | 'mount' | 'node';
    middleware: Middleware[];
    without: unknown[];
    where: Record<string, Constraint>;
    limits: Limits;
    timeout: DurationInput | false;
    group: 'web' | 'api' | null;
    source: string;
    /** The handler serves its path and everything below it (mount, static). */
    prefixMatch: boolean;
    /** Whether `route()` may link to this handler. Redirects and static folders are not link targets. */
    linkable: boolean;
    /** Data other modules attach to the route (`head`). */
    meta: Record<string, unknown>;
}
/** The fluent object a route registration returns. */
export interface Route {
    middleware(...middleware: Middleware[]): Route;
    without(...factories: unknown[]): Route;
    where(parameter: string, constraint: Constraint): Route;
    limits(limits: Partial<Limits>): Route;
    timeout(limit: DurationInput | false): Route;
    /** The page's head metadata, under the application's defaults and above `head.merge()`. */
    head(data: HeadData): Route;
}
type Snake<S extends string> = S extends `${infer Head}-${infer Tail}` ? `${Head}_${Snake<Tail>}` : S;
/** A resource's parameter: its last segment without a final "s", in snake case (`/blog-posts` → `blog_post`). */
type ParameterName<P extends string> = P extends `${string}/${infer Last}` ? ParameterName<Last> : P extends `${infer Base}s` ? Snake<Base> : Snake<P>;
/** The seven resource actions. `show`, `edit`, `update` and `destroy` receive the resource's parameter. */
export type ResourceHandlers<P extends string, N extends string> = {
    index?: Handler<PathParams<P>>;
    create?: Handler<PathParams<P>>;
    store?: Handler<PathParams<P>>;
    show?: Handler<PathParams<P> & {
        [K in N]: string;
    }>;
    edit?: Handler<PathParams<P> & {
        [K in N]: string;
    }>;
    update?: Handler<PathParams<P> & {
        [K in N]: string;
    }>;
    destroy?: Handler<PathParams<P> & {
        [K in N]: string;
    }>;
};
export type SingletonHandlers<P extends string> = {
    show?: Handler<PathParams<P>>;
    create?: Handler<PathParams<P>>;
    store?: Handler<PathParams<P>>;
    edit?: Handler<PathParams<P>>;
    update?: Handler<PathParams<P>>;
    destroy?: Handler<PathParams<P>>;
};
export interface Router {
    get<const P extends string>(path: P, handler: Handler<PathParams<P>>): Route;
    post<const P extends string>(path: P, handler: Handler<PathParams<P>>): Route;
    put<const P extends string>(path: P, handler: Handler<PathParams<P>>): Route;
    patch<const P extends string>(path: P, handler: Handler<PathParams<P>>): Route;
    delete<const P extends string>(path: P, handler: Handler<PathParams<P>>): Route;
    options<const P extends string>(path: P, handler: Handler<PathParams<P>>): Route;
    match<const P extends string>(methods: readonly Method[], path: P, handler: Handler<PathParams<P>>): Route;
    any<const P extends string>(path: P, handler: Handler<PathParams<P>>): Route;
    resource<const P extends string, const N extends string = ParameterName<P>>(path: P, handlers: ResourceHandlers<P, NoInfer<N>>, options?: {
        parameter?: N;
    }): void;
    singleton<const P extends string>(path: P, handlers: SingletonHandlers<P>): void;
    group(options: GroupOptions, routes: (route: Router) => void): void;
    redirect(from: string, to: string, status?: 301 | 302 | 307 | 308): Route;
    fallback(handler: Handler): Route;
    /** Mounts a web-standard handler (Hono, auth libraries, MCP servers) at `path` and everything below it. */
    mount(path: string, handler: (request: Request) => Response | Promise<Response>): Route;
    /** Serves the files of `directory` under `path`. */
    static(path: string, directory: string, options?: {
        maxAge?: number;
        immutable?: boolean;
    }): Route;
}
/** Records the routes of one route file. */
export declare class RouterRecorder implements Router {
    #private;
    constructor(group: 'web' | 'api' | null, prefix?: string, definitions?: RouteDefinition[]);
    get definitions(): readonly RouteDefinition[];
    get fallbackDefinition(): RouteDefinition | null;
    get<const P extends string>(path: P, handler: Handler<PathParams<P>>): Route;
    post<const P extends string>(path: P, handler: Handler<PathParams<P>>): Route;
    put<const P extends string>(path: P, handler: Handler<PathParams<P>>): Route;
    patch<const P extends string>(path: P, handler: Handler<PathParams<P>>): Route;
    delete<const P extends string>(path: P, handler: Handler<PathParams<P>>): Route;
    options<const P extends string>(path: P, handler: Handler<PathParams<P>>): Route;
    match<const P extends string>(methods: readonly Method[], path: P, handler: Handler<PathParams<P>>): Route;
    any<const P extends string>(path: P, handler: Handler<PathParams<P>>): Route;
    resource<const P extends string, const N extends string = ParameterName<P>>(path: P, handlers: ResourceHandlers<P, NoInfer<N>>, options?: {
        parameter?: N;
    }): void;
    singleton<const P extends string>(path: P, handlers: SingletonHandlers<P>): void;
    group(options: GroupOptions, routes: (route: Router) => void): void;
    redirect(from: string, to: string, status?: 301 | 302 | 307 | 308): Route;
    fallback(handler: Handler): Route;
    mount(path: string, handler: (request: Request) => Response | Promise<Response>): Route;
    static(path: string, directory: string, options?: {
        maxAge?: number;
        immutable?: boolean;
    }): Route;
}
export {};
