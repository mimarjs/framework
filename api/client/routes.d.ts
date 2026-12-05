import type { RouteArgs } from '../routing/index.ts';
/** What a generated route gives Inertia's `<Link href>` and `<Form action>`: the URL and its method. */
export interface RouteTarget<M extends string> {
    readonly url: string;
    readonly method: M;
}
/**
 * A route for browser code, typed from its handler `H`: `routes.posts.show({ post: 42 })` is `{ url, method }`,
 * `routes.posts.show.url({ post: 42 }, { tab: 'comments' })` the URL, with the same arguments as the server's `route()`.
 */
export interface ClientRoute<H, M extends string> {
    (...args: RouteArgs<H>): RouteTarget<M>;
    /** The method: `'get'`, `'post'`, `'put'`, `'patch'` or `'delete'`. */
    readonly method: M;
    /** The route's path: `/posts/{post}`. */
    readonly path: string;
    /** The URL, with the parameters filled in and the query after them. */
    url(...args: RouteArgs<H>): string;
}
/** A route for browser code. `.mimar/routes.ts` is made of these; there is no need to call it yourself. */
export declare function clientRoute<H, M extends string>(method: M, path: string): ClientRoute<H, M>;
