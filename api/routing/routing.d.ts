import type { ChannelFile } from '../broadcast/index.ts';
import type { HealthCheck } from '../http/index.ts';
import { type RouteDefinition, type Router } from './router.ts';
/** A route file: `export default (route: Router) => { … }`. */
export type RouteFile = (route: Router) => void;
export declare class Routing {
    #private;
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
    /** A package's prebuilt frontend files, served under /vendor/<provider name>/. */
    assets(directory: string): this;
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
