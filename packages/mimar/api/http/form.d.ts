/** Parses a form body into nested objects and lists, within `maxFields` and `maxDepth`. */
export declare function parseForm(body: string, options: {
    maxFields: number;
    maxDepth: number;
}): Record<string, unknown>;
/** Builds nested objects and lists from named values: `tags[]`, `meta[title]`, `items[0][name]`. */
export declare function buildForm(entries: Iterable<readonly [string, unknown]>, options: {
    maxFields: number;
    maxDepth: number;
}): Record<string, unknown>;
