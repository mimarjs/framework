import type { Plugin } from 'vite';
export interface MimarViteOptions {
    /**
     * The server's files, as globs from the project root. A change to one restarts the server (under
     * `node --watch main.ts`), and the browser reloads once it is back. Browser code under `resources/js` is Vite's own.
     */
    watch?: readonly string[];
    /** The health route to poll: the application's `health('/up')`. */
    health?: string;
    /** The server's address. Default: SERVER_HOST and SERVER_PORT from the environment or `.env`, as the server reads them. */
    url?: string;
    /** How long to wait for the old server to stop. A change that restarts nothing reloads after it. Default 1000 ms. */
    stopWindow?: number;
    /** How long to wait for the new server to answer before reloading anyway. Default 30 000 ms. */
    startTimeout?: number;
    /**
     * The files whose change writes `.mimar/routes.ts` again (`mimar types`, run with the application's main.ts), as
     * globs from the project root. It is also written when the development server starts. `false` turns it off.
     */
    types?: readonly string[] | false;
    /**
     * The server-rendering entry, from the project root: its default export renders a page object to
     * `{ head, body }`. While the development server runs, the application has first visits rendered by it, at
     * `/__inertia_ssr`. Default: the first of `resources/js/ssr.tsx`, `ssr.ts`, `ssr.jsx` and `ssr.js` that exists.
     * `false` turns the endpoint off. With Inertia's own Vite plugin in the config, that plugin serves the endpoint.
     */
    ssr?: string | false;
}
/** The server's files: a change to one of them restarts the server. */
export declare const serverFiles: readonly string[];
/** The files that decide the routes: a change to one of them writes the browser's generated routes again. */
export declare const routeFiles: readonly string[];
/** Where the server-rendering entry is looked for, in this order. */
export declare const ssrEntries: readonly string[];
/**
 * The Vite plugin, beside laravel-vite-plugin in vite.config.ts:
 *
 * ```ts
 * plugins: [laravel({ input: ['resources/css/app.css', 'resources/js/app.tsx'] }), mimar(), react()]
 * ```
 */
export declare function mimar(options?: MimarViteOptions): Plugin;
