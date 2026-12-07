/** The folders discovery walks, relative to the application root. */
export interface DiscoveryOptions {
    config?: string | false;
    models?: string | false;
    jobs?: string | false;
    events?: string | false;
    listeners?: string | false;
    commands?: string | false;
    workflows?: string | false;
    /** Feature flags: checked for duplicate names, and kept by `feature:purge --except-defined`. */
    features?: string | false;
    /** Migrations are only listed at boot, never imported by discovery: a migration's file is imported when it runs. */
    migrations?: string | false;
    seeders?: string | false;
    factories?: string | false;
    /** Handler files: checked at boot for inputs that do not say who may send them. */
    handlers?: string | false;
    /** Shared inputs: checked at boot like the handlers. */
    inputs?: string | false;
    /** Mailables: named by their export in messages, and checked for duplicate names. */
    mail?: string | false;
    /** Notifications: named by their export when they have no name, and checked for duplicate names. */
    notifications?: string | false;
    /** The schedule: a file, not a folder. */
    schedule?: string | false;
}
export declare const defaultDiscovery: Readonly<Required<DiscoveryOptions>>;
/** One export found by discovery, with where it came from. */
export interface Discovered {
    readonly value: unknown;
    /** `app/console/commands/publish-post.ts publishPost`, for messages and `mimar about`. */
    readonly source: string;
}
/** One imported file: where it is, and its exports by name. */
export interface DiscoveredModule {
    /** `app/models/post.ts`. */
    readonly file: string;
    readonly exports: Readonly<Record<string, unknown>>;
}
/** Imports every `.ts` file in `folder`, sorted by path so the order is the same on every system. */
export declare function discoverModules(basePath: string, folder: string): Promise<DiscoveredModule[]>;
/** What discovery found, for `mimar about`: a definition's kind, its name, and where it was found. */
export interface Discovery {
    readonly kind: 'command' | 'event' | 'factory' | 'feature' | 'job' | 'listener' | 'mail' | 'model' | 'notification' | 'schedule' | 'seeder' | 'tick' | 'workflow';
    /** The definition's name; a listener's is its event's, a scheduled task's its description. */
    readonly name: string;
    /** The file and export it was found in (`app/jobs/fulfil.ts fulfil`), or `app.add()`. */
    readonly source: string;
}
/** Imports every `.ts` file in `folder` and lists its exports. */
export declare function discover(basePath: string, folder: string): Promise<Discovered[]>;
