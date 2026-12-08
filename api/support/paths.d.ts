/**
 * Whether a decoded path names a hidden file or folder: a segment that starts with a dot (`.env`, `.git/config`,
 * `css/.secret`), other than `.well-known`. Backslashes count as separators too.
 */
export declare function isHiddenPath(path: string): boolean;
