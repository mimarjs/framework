// Helpers for error messages and other text the framework writes for people.

/**
 * Joins names for a message: `a, b and c`. After `limit` names the rest are counted: `a, b, … and 12 more`.
 * Names are written as given; callers add backticks when the names are identifiers.
 */
export function formatList(names: readonly string[], limit = 20): string {
    if (names.length === 0) return 'none'
    if (names.length === 1) return names[0]!
    if (names.length <= limit) return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
    return `${names.slice(0, limit).join(', ')} and ${names.length - limit} more`
}

/** Shortens text from a request or a config file before it appears in a message, so messages stay readable. */
export function truncate(text: string, length = 100): string {
    return text.length <= length ? text : `${text.slice(0, length - 1)}…`
}
