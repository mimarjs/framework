import { type Html } from './html.ts';
export interface OpenGraph {
    type?: string;
    title?: string;
    description?: string;
    image?: string;
    url?: string;
    siteName?: string;
}
export interface HeadData {
    title?: string;
    /** How the title is shown, `%s` standing for it: `'%s · Acme'`. */
    titleTemplate?: string;
    description?: string;
    /** `true` for this page's URL on APP_URL (its origin and the page's path, without the query string), or the URL itself. */
    canonical?: boolean | string;
    robots?: string;
    og?: OpenGraph;
    twitter?: {
        card?: 'summary' | 'summary_large_image';
        site?: string;
        creator?: string;
    };
    /** Other meta tags. */
    meta?: readonly ({
        name: string;
        content: string;
    } | {
        property: string;
        content: string;
    })[];
}
/** Holds the defaults and each request's additions. One per application. */
export declare class HeadManager {
    #private;
    /** Application-wide defaults (a provider calls this through `app.head().defaults()`). */
    defaults(data: HeadData): void;
    merge(request: object, data: HeadData): void;
    /** The head data for a request: defaults, then the route's, then the request's own. */
    resolve(request: {
        route: {
            meta: Readonly<Record<string, unknown>>;
        } | null;
        url: URL;
    } | undefined): HeadData;
}
/** Renders the page's head tags: `<head>${head()}</head>`. */
export declare const head: {
    (): Html;
    /** Adds to this request's head data: `head.merge({ title: post.title, description: post.excerpt })`. */
    merge(data: HeadData): void;
    /** The head data this request would render. */
    data(): HeadData;
    /**
     * The head tags followed by `markup`, such as the tags of a page rendered on the server. A title, a meta tag of the
     * same name or property, or a canonical link in `markup` replaces the one `head()` would render.
     */
    with(markup: Html): Html;
};
