import type { ChannelFile } from '../broadcast/index.ts';
import type { HealthCheck } from '../http/index.ts';
import { type RouteDefinition, type Router } from './router.ts';
/** A route file: `export default (route: Router) => { … }`. */
export type RouteFile = (route: Router) => void;
/** A folder of built files a provider serves under /vendor/<its name>/. */
export interface AssetFolder {
    /** The provider that called `assets()`, or null when the application did. */
    readonly provider: string | null;
    /** As given: absolute, or relative to the application's root. */
    readonly directory: string;
}
export interface RoutingOptions {
    /** The provider whose register() is running, if any: package assets are served under its name. */
    readonly provider?: () => string | null;
}
export declare class Routing {
    #private;
    constructor(options?: RoutingOptions);
    /** Browser routes: the `web` middleware group (sessions, CSRF, Inertia). */
    web(file: RouteFile): this;
    /** Stateless routes under `/api` (or `prefix`): the `api` middleware group; errors are always JSON. */
    api(file: RouteFile, options?: {
        prefix?: string;
    }): this;
    /**
     * Who may subscribe to private and presence channels: `routes/channels.ts`. With one, the application answers
     * `POST /broadcasting/auth` in the `web` group.
     */
    channels(file: ChannelFile): this;
    /** Routes with no middleware group and no prefix: webhooks. */
    routes(file: RouteFile): this;
    /** The health route, answered before any middleware. Checks are added together (by the application and packages). */
    health(path: string, checks?: readonly HealthCheck[]): this;
    /**
     * Serves a package's built frontend files under `/vendor/<provider name>/`, from a provider's register():
     * `app.routing().assets(new URL('../dist', import.meta.url))`. Link to them with `vendorAsset(name, file)`. A file in
     * the application's `public/vendor/<provider name>/` is served in place of the package's.
     */
    assets(directory: string | URL): this;
    /** The asset folders, in the order they were added. */
    get assetFolders(): readonly AssetFolder[];
    get healthRoute(): {
        path: string;
        checks: readonly HealthCheck[];
    } | null;
    get channelFiles(): readonly ChannelFile[];
    /** Runs every route file and returns the definitions, in registration order. */
    collect(): {
        definitions: RouteDefinition[];
        fallback: RouteDefinition | null;
    };
}
