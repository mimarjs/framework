// Paths of files served from a folder.

/**
 * Whether a decoded path names a hidden file or folder: a segment that starts with a dot (`.env`, `.git/config`,
 * `css/.secret`), other than `.well-known`. Backslashes count as separators too.
 */
export function isHiddenPath(path: string): boolean {
    return path.split(/[\\/]/).some((segment) => segment.startsWith('.') && segment !== '.well-known')
}
