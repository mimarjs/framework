import { HttpError, MimarError } from '../errors/index.ts';
/** A file that does not exist: `getOrFail()`, and metadata of a missing file. Answered with 404. */
export declare class FileNotFoundError extends HttpError {
    /** The path on the disk. */
    readonly path: string;
    /** The disk's name. */
    readonly disk: string;
    constructor(disk: string, path: string);
}
/** A disk that cannot do what was asked: an S3 error, a URL for a disk without one, a driver failure. */
export declare class StorageError extends MimarError {
    constructor(code: string, message: string, options?: {
        cause?: unknown;
    });
}
