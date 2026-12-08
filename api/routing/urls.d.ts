import { type Handler, type HttpRequest, type HttpResponse } from '../http/index.ts';
import type { DurationInput } from '../support/index.ts';
/** A model instance works as its own route key: its primary key, or the column its class names in `static routeKey`. */
export type RouteKey = string | number | {
    readonly id: string | number;
};
export type Query = Readonly<Record<string, string | number | boolean | null | undefined | readonly (string | number)[]>>;
type ParamsOf<H> = H extends (request: HttpRequest<infer P>) => unknown ? P : never;
type RouteParams<P> = {
    [K in keyof P]: undefined extends P[K] ? RouteKey | undefined : RouteKey;
};
/** The arguments `route(handler, …)` takes: the parameters are required when the path needs them. */
export type RouteArgs<H> = {} extends ParamsOf<H> ? [params?: RouteParams<ParamsOf<H>>, query?: Query] : [params: RouteParams<ParamsOf<H>>, query?: Query];
/** The path of the route `handler` is registered on: `route(posts.show, { post })` → `/posts/42`. */
export declare function route<H extends Handler<any>>(handler: H, ...args: RouteArgs<H>): string;
/** A redirect to `handler`'s route: 303 after a non-GET request, else 302. */
export declare function redirectRoute<H extends Handler<any>>(handler: H, ...args: RouteArgs<H>): HttpResponse<null>;
/** An absolute URL to `handler`'s route with a signature, for links that must not be changed (unsubscribe links). */
export declare function signedRoute<H extends Handler<any>>(handler: H, ...args: RouteArgs<H>): string;
/** Like `signedRoute`, valid for `lifetime` from now. */
export declare function temporarySignedRoute<H extends Handler<any>>(handler: H, lifetime: DurationInput, ...args: RouteArgs<H>): string;
/** Absolute URLs. */
export declare const url: Readonly<{
    /**
     * `url.to('/pricing')`: from the current request's scheme and host, or APP_URL outside a request. A URL on another
     * site (`//evil.com`, another host or scheme) is refused, so a path taken from input cannot turn into a link elsewhere,
     * and so is any URL that is not http or https (`blob:` has the origin of the page that made it).
     */
    to(path: string): string;
    /** The absolute URL of `handler`'s route. */
    route<H extends Handler<any>>(handler: H, ...args: RouteArgs<H>): string;
    /** The current request's URL. */
    current(): string;
    /** Where the client came from, when that is this site; otherwise `fallback`. */
    previous(fallback?: string): string;
}>;
export {};
