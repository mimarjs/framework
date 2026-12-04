/**
 * Joins names for a message: `a, b and c`. After `limit` names the rest are counted: `a, b, … and 12 more`.
 * Names are written as given; callers add backticks when the names are identifiers.
 */
export declare function formatList(names: readonly string[], limit?: number): string;
/** Shortens text from a request or a config file before it appears in a message, so messages stay readable. */
export declare function truncate(text: string, length?: number): string;
