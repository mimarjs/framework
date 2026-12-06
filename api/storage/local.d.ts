import type { ByteRange, DiskDriver, DiskListing, DiskRead, DiskStat } from './driver.ts';
export interface LocalDiskOptions {
    /** The folder, absolute. */
    readonly root: string;
    /** Where the files can be read publicly, or null. */
    readonly url?: string | null;
}
/** Percent-encodes each segment of a path for a URL. */
export declare function urlPath(path: string): string;
export declare class LocalDisk implements DiskDriver {
    #private;
    readonly root: string;
    constructor(options: LocalDiskOptions);
    put(path: string, body: Uint8Array | ReadableStream<Uint8Array>, _options: {
        readonly contentType: string;
    }): Promise<void>;
    read(path: string, range?: ByteRange): Promise<DiskRead | null>;
    stat(path: string): Promise<DiskStat | null>;
    delete(path: string): Promise<void>;
    copy(from: string, to: string): Promise<boolean>;
    move(from: string, to: string): Promise<boolean>;
    list(directory: string, recursive: boolean): Promise<DiskListing>;
    makeDirectory(path: string): Promise<void>;
    deleteDirectory(path: string): Promise<void>;
    url(path: string): string | null;
    localPath(path: string): Promise<string>;
}
