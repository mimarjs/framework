/** The folders discovery walks, relative to the application root. */
export interface DiscoveryOptions {
    config?: string | false;
    models?: string | false;
    jobs?: string | false;
    events?: string | false;
    listeners?: string | false;
    commands?: string | false;
    workflows?: string | false;
    features?: string | false;
    /** Migrations are only listed at boot, never imported by discovery: a migration's file is imported when it runs. */
    migrations?: string | false;
    seeders?: string | false;
}
export declare const defaultDiscovery: Readonly<Required<DiscoveryOptions>>;
/** One export found by discovery, with where it came from. */
export interface Discovered {
    readonly value: unknown;
    /** `app/console/commands/publish-post.ts publishPost`, for messages and `mimar about`. */
    readonly source: string;
}
/** Imports every `.ts` file in `folder` (sorted by path, so the order is the same on every system) and lists its exports. */
export declare function discover(basePath: string, folder: string): Promise<Discovered[]>;
