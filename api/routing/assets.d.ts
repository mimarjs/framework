import { type HttpRequest, type HttpResponse } from '../http/index.ts';
export interface VendorAssetsOptions {
    /** The folders each provider serves, by its name, searched in order. */
    readonly folders: ReadonlyMap<string, readonly string[]>;
    /** The application's public folder: its `vendor/<name>/<file>` is served in place of the package's file. */
    readonly publicDirectory: string | null;
    /** ASSET_URL: links point there instead of at the application. */
    readonly assetUrl: string | null;
    /** Hash a file again for every link, so that a rebuilt file gets a new link (APP_DEBUG). */
    readonly watch: boolean;
}
/** The files packages serve, for one application. */
export declare class VendorAssets {
    #private;
    constructor(options: VendorAssetsOptions);
    /** The names of the providers that serve files. */
    names(): string[];
    /** Answers a GET or HEAD for `/vendor/<name>/<file>` from the package's folders, or gives null. */
    serve(request: HttpRequest, path: string): HttpResponse | null;
    /** The link to a package's file: `/vendor/billing/portal.js?id=3f2a…`, under ASSET_URL when it is set. */
    url(name: string, path: string): string;
}
/**
 * The link to a file a package serves under /vendor/<name>/, with a hash of its content:
 * `vendorAsset('billing', 'portal.css')` gives `/vendor/billing/portal.css?id=3f2a…`.
 */
export declare function vendorAsset(name: string, path: string): string;
