import type { HttpResponse, UploadedFile } from '../http/index.ts';
import type { DurationInput } from '../support/index.ts';
import type { Disk, FileContents, FileResponseOptions, PutOptions } from './disk.ts';
import type { TemporaryUploadUrl } from './driver.ts';
import type { FakeDisk } from './fake.ts';
export declare const storage: Readonly<{
    /** A disk by name: `storage.disk('s3')`. Without a name, the default disk (FILESYSTEM_DISK). */
    disk: (name?: string) => Disk;
    /** Replaces a disk (default the default one) with an empty one in memory for the rest of the test. */
    fake: (name?: string) => FakeDisk;
    /** Writes a file: `await storage.put('reports/2026.csv', csv)`. */
    put: (path: string, contents: FileContents, options?: PutOptions) => Promise<void>;
    /** Writes a stream to a file, in constant memory. */
    writeStream: (path: string, stream: ReadableStream<Uint8Array>, options?: PutOptions) => Promise<void>;
    /** Stores a file under a new random name in `directory`; gives its path. */
    putFile: (directory: string, file: UploadedFile | string, options?: PutOptions) => Promise<string>;
    /** Stores a file in `directory` under `name`; gives its path. */
    putFileAs: (directory: string, file: UploadedFile | string, name: string, options?: PutOptions) => Promise<string>;
    /** The file's bytes, or null. */
    get: (path: string) => Promise<Uint8Array | null>;
    /** The file's bytes; `FileNotFoundError` (404) when it does not exist. */
    getOrFail: (path: string) => Promise<Uint8Array>;
    /** The file as text, or null. */
    text: (path: string) => Promise<string | null>;
    /** The file parsed as JSON, or null. */
    json: <T = unknown>(path: string) => Promise<T | null>;
    /** The file as it arrives, or null. */
    readStream: (path: string, range?: {
        readonly start: number;
        readonly end: number;
    }) => Promise<ReadableStream<Uint8Array> | null>;
    /** Whether the file exists. */
    exists: (path: string) => Promise<boolean>;
    /** Whether the file does not exist. */
    missing: (path: string) => Promise<boolean>;
    /** Removes files; a missing one is not an error. */
    delete: (paths: string | readonly string[]) => Promise<void>;
    /** Copies a file. */
    copy: (from: string, to: string) => Promise<void>;
    /** Moves a file. */
    move: (from: string, to: string) => Promise<void>;
    /** The file's size in bytes. */
    size: (path: string) => Promise<number>;
    /** When the file was last written. */
    lastModified: (path: string) => Promise<Temporal.Instant>;
    /** The file's type. */
    mimeType: (path: string) => Promise<string>;
    /** The files directly in a folder. */
    files: (directory?: string) => Promise<string[]>;
    /** Every file below a folder. */
    allFiles: (directory?: string) => Promise<string[]>;
    /** The folders directly in a folder. */
    directories: (directory?: string) => Promise<string[]>;
    /** Every folder below a folder. */
    allDirectories: (directory?: string) => Promise<string[]>;
    /** Makes a folder. */
    makeDirectory: (path: string) => Promise<void>;
    /** Removes a folder and everything in it. */
    deleteDirectory: (path: string) => Promise<void>;
    /** The file's public URL. */
    url: (path: string) => string;
    /** A URL that reads the file until it expires: `await storage.temporaryUrl(path, '15 minutes')`. */
    temporaryUrl: (path: string, expiresIn: DurationInput, options?: {
        readonly download?: string;
    }) => Promise<string>;
    /** A URL a browser can upload the file to directly until it expires (S3). */
    temporaryUploadUrl: (path: string, expiresIn: DurationInput, options?: {
        readonly contentType?: string;
    }) => Promise<TemporaryUploadUrl>;
    /** The file's place on this machine (local disks). */
    path: (path: string) => Promise<string>;
    /** A response that shows the file, answering Range requests. */
    response: (path: string, options?: FileResponseOptions) => Promise<HttpResponse<null>>;
    /** A response that downloads the file. */
    download: (path: string, name?: string, headers?: Readonly<Record<string, string>>) => Promise<HttpResponse<null>>;
}>;
