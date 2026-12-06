import type { DiskDriver } from '../../storage/index.ts';
export interface DiskConformanceOptions {
    /** Whether the driver records the type a file was written with (S3 does; a folder on disk does not). */
    keepsContentType?: boolean;
    /** How large the streamed file is, in bytes. Default 3 MB: larger than one chunk of any stream. */
    streamSize?: number;
}
/** Runs the disk driver conformance suite: `testDiskDriver('dropbox', () => new DropboxDisk(…))`. */
export declare function testDiskDriver(name: string, factory: () => DiskDriver | Promise<DiskDriver>, options?: DiskConformanceOptions): void;
