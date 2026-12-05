import { MimarError } from '../errors/index.ts';
import { type Html } from '../view/index.ts';
export interface ViteOptions {
    /** The application's public directory, as an absolute path. */
    readonly publicPath: string;
    /** Where the development server writes its URL, as an absolute path. */
    readonly hotFile: string;
    /** The build output inside the public directory, as Vite's `build.outDir` names it. */
    readonly buildDirectory: string;
    /** A prefix for built assets' URLs, such as a CDN. */
    readonly assetUrl: string | null;
    /**
     * Whether every render checks for the hot file and a newer manifest. On in debug mode, so starting the development
     * server or building again takes effect at once; off otherwise, where both are read once.
     */
    readonly watch: boolean;
}
/** The build manifest cannot be read. */
export declare class ViteManifestNotFoundError extends MimarError {
    readonly path: string;
    constructor(path: string);
}
/** An entry point or asset that the build manifest does not list. */
export declare class ViteEntryNotFoundError extends MimarError {
    readonly entry: string;
    constructor(entry: string);
}
/** Reads the hot file and the manifest, and renders tags from them. One per application. */
export declare class Vite {
    #private;
    constructor(options: ViteOptions);
    /** The development server's URL while it runs, or `null`. */
    hotUrl(): string | null;
    /** The tags that load `entries`, with their stylesheets and the modules they import. */
    tags(entries: readonly string[], nonce: string | null): Html;
    /** The URL of a file Vite processed, such as an image an entry imports. */
    asset(path: string): string;
    /** React Fast Refresh's preamble while the development server runs; nothing otherwise. Goes before the tags. */
    reactRefresh(nonce: string | null): Html;
    /** A hash of the build manifest, which changes with every build; `null` while the development server runs. */
    manifestHash(): string | null;
    /** The request's nonce for the Content-Security-Policy header, made on first use, or `nonce` when given. */
    useCspNonce(request: object, nonce?: string): string;
    cspNonce(request: object | undefined): string | null;
}
/**
 * The tags that load entry points and everything they need: `vite('resources/css/app.css', 'resources/js/app.tsx')`.
 * They point at the development server while it runs, and at the build otherwise.
 */
export declare const vite: {
    (...entries: string[]): Html;
    /** The URL of a file Vite processed: `vite.asset('resources/images/logo.svg')`. */
    asset(path: string): string;
    /**
     * A nonce for this request, added to every tag `vite()` renders: put it in the Content-Security-Policy header. Made
     * on first use; pass one to use your own.
     */
    useCspNonce(nonce?: string): string;
    /** This request's nonce, for inline scripts of your own, or `null` when none was made. */
    cspNonce(): string | null;
    /** Whether the development server is running. */
    isRunningHot(): boolean;
    /** A hash of the build manifest, which changes with every build: an asset version. `null` while running hot. */
    manifestHash(): string | null;
};
/** React Fast Refresh's preamble, before `vite()`'s tags, in a layout whose HTML Vite does not serve. */
export declare function viteReactRefresh(): Html;
