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
 * Answers 503 while the application is down (the file `mimar down` writes exists), except for paths in `except` and for
 * browsers that visited /<secret>. The health route is answered before this runs.
 */
export declare const maintenance: import("./middleware.ts").MiddlewareFactory<[options: {
    file: string;
    except?: readonly string[];
}]>;
/**
 * Lets an HTML form send PUT, PATCH or DELETE: a POST with `_method` in its urlencoded body (`methodField()`) or in
 * its query string (for multipart forms) is routed as that method.
 */
export declare const spoofMethod: import("./middleware.ts").MiddlewareFactory<[]>;
