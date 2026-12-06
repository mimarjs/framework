import type { Clock } from '../support/index.ts';
import type { ByteRange, DiskDriver, DiskListing, DiskRead, DiskStat } from './driver.ts';
export declare class MemoryDisk implements DiskDriver {
    #private;
    constructor(options: {
        readonly clock: Clock;
        readonly url?: string | null;
    });
    /** The bytes of a file, or null: for assertions, without awaiting. */
    contents(path: string): Uint8Array | null;
    /** What `list()` gives, without awaiting. */
    listing(directory: string, recursive: boolean): DiskListing;
    put(path: string, body: Uint8Array | ReadableStream<Uint8Array>, options: {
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
}
