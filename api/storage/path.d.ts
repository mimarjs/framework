import { MimarError } from '../errors/index.ts';
/** A path a disk refuses: it could leave the disk's root, or no disk can store it. */
export declare class UnsafePathError extends MimarError {
    constructor(path: string, reason: string);
}
/** A file's path on a disk: `reports/2026.csv`. `.` segments and repeated slashes are dropped. */
export declare function filePath(path: string): string;
/** A folder's path on a disk: `reports`, or `''` for the disk's root. */
export declare function directoryPath(path: string): string;
/** The path joined with a file name, both checked: `joinPath('avatars', 'a.png')`. */
export declare function joinPath(directory: string, name: string): string;
