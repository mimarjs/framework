import type { InertiaPage } from '../inertia/index.ts';
/** Looks a dotted path up in the props: whether it is there, and its value. */
export declare function lookup(value: unknown, path: string): {
    found: boolean;
    value: unknown;
};
/** An Inertia page, to assert on: `response.assertInertia('Posts/Show', (page) => page.has('post').where('post.title', 'Hello'))`. */
export declare class AssertableInertia {
    #private;
    /** The page object, as the client receives it. */
    readonly page: InertiaPage;
    constructor(page: InertiaPage, label: string);
    /** The page's props, or the value at a dotted path in them. */
    prop<T = unknown>(path?: string): T;
    component(name: string): this;
    url(url: string): this;
    version(version: string): this;
    /** The prop is there; with `length`, it is a list (or object) of that many items. */
    has(path: string, length?: number): this;
    /** The props are all there. */
    hasAll(...paths: string[]): this;
    /** The prop is not there: left out of this response. */
    missing(path: string): this;
    missingAll(...paths: string[]): this;
    /** The prop has this value (as the client receives it: dates as strings), or passes the check. */
    where(path: string, expected: unknown): this;
    /** The props of a deferred group the page lists, which the client loads after it shows. */
    deferred(group: string, props: readonly string[]): this;
    /** `page.flash` has the key, with the value when given. */
    hasFlash(key: string, ...value: [unknown?]): this;
    missingFlash(key: string): this;
}
/** The page object of a response: the JSON of an Inertia visit, or the one a first visit embeds in its HTML. */
export declare function pageOf(text: string, inertia: boolean, label: string): InertiaPage;
