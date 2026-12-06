import { type AwsCredentials } from '../aws/index.ts';
import type { Clock } from '../support/index.ts';
import type { ByteRange, DiskConfig, DiskDriver, DiskListing, DiskRead, DiskStat, TemporaryUploadUrl, TemporaryUrlOptions } from './driver.ts';
export interface S3DiskOptions {
    /** The disk's name, for messages. */
    readonly name: string;
    readonly bucket: string;
    readonly region: string;
    readonly credentials: AwsCredentials;
    /** An S3-compatible service's URL; default AWS's own for the region. */
    readonly endpoint?: string | null;
    /** Puts the bucket in the path (`https://host/bucket/key`), as most S3-compatible services need. */
    readonly usePathStyleEndpoint?: boolean;
    /** Where the files can be read publicly, such as a CDN; default the bucket's own URL. */
    readonly url?: string | null;
    /** A folder inside the bucket that the disk keeps its files in. */
    readonly root?: string;
    readonly clock: Clock;
    /** The size of each part of a multipart upload, and the largest file sent in one request. Default 8 MB. */
    readonly partSize?: number;
}
/** An HTTP date (`Wed, 21 Oct 2015 07:28:00 GMT`) as an instant, or null. */
export declare function parseHttpDate(value: string | null): Temporal.Instant | null;
export declare function escapeXml(text: string): string;
export declare class S3Disk implements DiskDriver {
    #private;
    constructor(options: S3DiskOptions);
    /** What is missing from a disk's settings for the s3 driver, or null. */
    static problem(name: string, config: DiskConfig): string | null;
    /** Builds the driver from a disk's settings, as `FILESYSTEM_DISK=s3` and the default `s3` disk do. */
    static fromConfig(name: string, config: DiskConfig, clock: Clock): S3Disk;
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
    temporaryUrl(path: string, expires: Temporal.Instant, options: TemporaryUrlOptions): Promise<string>;
    temporaryUploadUrl(path: string, expires: Temporal.Instant, options: {
        readonly contentType?: string;
    }): Promise<TemporaryUploadUrl>;
}
