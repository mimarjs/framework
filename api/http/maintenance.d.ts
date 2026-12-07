/** What `mimar down` writes to storage/framework/down. */
export interface MaintenanceState {
    /** When the application went down, in epoch milliseconds. */
    readonly time: number;
    /** Visiting /<secret> lets the browser in while the application is down. */
    readonly secret: string | null;
    /** Seconds, for the Retry-After header. */
    readonly retry: number | null;
}
/** The maintenance state in `file`, or null when the application is up. */
export declare function readMaintenance(file: string): MaintenanceState | null;
/**
 * An application's maintenance mode, kept in the file `mimar down` writes (Laravel's `FileBasedMaintenanceMode`).
 * Requests ask it whether the application is down, and it reads the file at most once a second: a server notices
 * `mimar down` run in another process within a second, and `activate()` or `deactivate()` in its own process at once.
 */
export declare class MaintenanceMode {
    #private;
    readonly file: string;
    constructor(file: string);
    /** Whether the application is down. */
    active(): boolean;
    /** What `mimar down` wrote, or null when the application is up. */
    data(): MaintenanceState | null;
    /** Takes the application down. */
    activate(state: MaintenanceState): void;
    /** Brings the application back up. */
    deactivate(): void;
}
/**
 * Answers 503 while the application is down (the file `mimar down` writes exists), except for paths in `except` and for
 * browsers that visited /<secret>. The health route is answered before this runs. Given the application's
 * `MaintenanceMode`, `down` and `up` in the same process take effect at once; given a file, within a second.
 */
export declare const maintenance: import("./middleware.ts").MiddlewareFactory<[options: ({
    mode: MaintenanceMode;
} | {
    file: string;
}) & {
    except?: readonly string[];
}]>;
/**
 * Lets an HTML form send PUT, PATCH or DELETE: a POST with `_method` in its urlencoded body (`methodField()`) or in
 * its query string (for multipart forms) is routed as that method.
 */
export declare const spoofMethod: import("./middleware.ts").MiddlewareFactory<[]>;
