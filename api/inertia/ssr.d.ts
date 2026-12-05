/** A page rendered on the server: tags for `<head>`, and the markup that takes the place of the page's mount element. */
export interface RenderedPage {
    readonly head: readonly string[];
    readonly body: string;
}
export interface ServerRenderingSettings {
    /** INERTIA_SSR. */
    readonly enabled: boolean;
    /** INERTIA_SSR_WORKERS. */
    readonly workers: number;
    /** INERTIA_SSR_TIMEOUT, in milliseconds. */
    readonly timeoutMs: number;
    /** INERTIA_SSR_BUNDLE, from the project root; null for the first of `bundleCandidates` that exists. */
    readonly bundle: string | null;
    readonly basePath: string;
    /** Vite's development server, while it runs (the hot file's URL). */
    readonly hotUrl: () => string | null;
    readonly report: (error: unknown) => void;
}
/** Where `vite build --ssr` writes the bundle, in the order they are looked for. */
export declare const bundleCandidates: readonly string[];
/** The path Inertia's Vite plugin, and the `mimar()` plugin, serve renders at. */
export declare const developmentEndpoint = "/__inertia_ssr";
/** Renders pages on the server, through Vite's development server or the pool. One per application. */
export declare class ServerRenderer {
    #private;
    constructor(settings: ServerRenderingSettings);
    get enabled(): boolean;
    /** The rendered page, or null when the browser should render it: a failure is reported first. */
    render(page: unknown, component: string): Promise<RenderedPage | null>;
    /** Stops the render workers. */
    close(): Promise<void>;
}
/**
 * Up to `size` worker threads, each with the bundle loaded, rendering one page at a time. Threads start when pages wait
 * for one. A page that waits longer than the timeout for a thread is not rendered; a render that outlasts it has its
 * thread stopped. A thread that stops is replaced by the next page that needs one. A bundle that cannot load fails
 * every render after it.
 */
export declare class RenderPool {
    #private;
    /** `bundle` is its absolute path; `name` how messages call it. */
    constructor(bundle: string, name: string, size: number, timeoutMs: number);
    /** The threads running now: for tests. */
    get threads(): number;
    render(page: unknown, component: string): Promise<RenderedPage | null>;
    close(): Promise<void>;
}
