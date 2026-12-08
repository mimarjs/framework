import diagnostics from 'node:diagnostics_channel';
import { HttpResponse, UploadedFile } from '../http/index.ts';
import type { DurationInput, Frozen } from '../support/index.ts';
import type { Clock } from '../support/index.ts';
import type { DiskConfig, DiskDriver, TemporaryUploadUrl } from './driver.ts';
/** What `mimar:storage.operation` publishes for each operation on a disk. */
export interface StorageOperationEvent {
    readonly disk: string;
    /** `put`, `get`, `delete`, `copy`, `list`… */
    readonly operation: string;
    readonly path: string;
}
/** Traces every operation on a disk: subscribe with `diagnostics.tracingChannel('mimar:storage.operation')`. */
export declare const storageOperationChannel: diagnostics.TracingChannel<StorageOperationEvent, StorageOperationEvent>;
/** What a file can be written from. */
export type FileContents = string | Uint8Array | Blob | ReadableStream<Uint8Array>;
/** Options of `put()` and the other writes. */
export interface PutOptions {
    /** The file's type. Default: from the path's extension. */
    readonly contentType?: string;
}
/** Options of `response()`. */
export interface FileResponseOptions {
    /** Downloads the file under this name instead of showing it. */
    readonly download?: string;
    /** More headers for the response, such as `cache-control`. */
    readonly headers?: Readonly<Record<string, string>>;
}
export interface DiskOptions {
    readonly name: string;
    readonly driver: DiskDriver;
    readonly config: Frozen<DiskConfig>;
    readonly clock: Clock;
    /** The application's URL, which signed temporary URLs start from. */
    readonly appUrl: string;
}
/** The single range of a Range header, `'unsatisfiable'`, or null to send the whole file (no header, several ranges, or nonsense). */
export declare function parseRange(header: string | null | undefined, size: number): {
    start: number;
    end: number;
} | 'unsatisfiable' | null;
/** An instant as an HTTP date: `Wed, 21 Oct 2015 07:28:00 GMT`. */
export declare function toHttpDate(instant: Temporal.Instant): string;
export declare class Disk {
    #private;
    readonly name: string;
    readonly driver: DiskDriver;
    readonly config: Frozen<DiskConfig>;
    constructor(options: DiskOptions);
    /** Writes a file, replacing one that exists: `await disk.put('reports/2026.csv', csv)`. Throws when it cannot. */
    put(path: string, contents: FileContents, options?: PutOptions): Promise<void>;
    /** Writes a stream to a file, in constant memory. */
    writeStream(path: string, stream: ReadableStream<Uint8Array>, options?: PutOptions): Promise<void>;
    /**
     * Stores a file under a new random name in `directory` and gives its path. An uploaded file keeps the extension of
     * its detected type; a file on this machine (a path) keeps its own extension.
     */
    putFile(directory: string, file: UploadedFile | string, options?: PutOptions): Promise<string>;
    /** Stores a file in `directory` under `name` and gives its path. */
    putFileAs(directory: string, file: UploadedFile | string, name: string, options?: PutOptions): Promise<string>;
    /** The file's bytes, or null when it does not exist. */
    get(path: string): Promise<Uint8Array | null>;
    /** The file's bytes; `FileNotFoundError` (404) when it does not exist. */
    getOrFail(path: string): Promise<Uint8Array>;
    /** The file as UTF-8 text, or null. */
    text(path: string): Promise<string | null>;
    /** The file parsed as JSON, or null when it does not exist. `T` says what it holds; it is not checked. */
    json<T = unknown>(path: string): Promise<T | null>;
    /** The file as it arrives, or null: for large files, and for the bytes of `range` only. */
    readStream(path: string, range?: {
        readonly start: number;
        readonly end: number;
    }): Promise<ReadableStream<Uint8Array> | null>;
    /** Whether the file exists. */
    exists(path: string): Promise<boolean>;
    /** Whether the file does not exist. */
    missing(path: string): Promise<boolean>;
    /** Removes files. A missing file is not an error. */
    delete(paths: string | readonly string[]): Promise<void>;
    /** Copies a file, replacing `to`; `FileNotFoundError` when `from` does not exist. */
    copy(from: string, to: string): Promise<void>;
    /** Moves a file, replacing `to`; `FileNotFoundError` when `from` does not exist. */
    move(from: string, to: string): Promise<void>;
    /** The file's size in bytes. */
    size(path: string): Promise<number>;
    /** When the file was last written. */
    lastModified(path: string): Promise<Temporal.Instant>;
    /** The file's type: the one it was written with, or else from its extension. */
    mimeType(path: string): Promise<string>;
    /** The files directly in a folder (default the root), as paths from the root. */
    files(directory?: string): Promise<string[]>;
    /** Every file below a folder. */
    allFiles(directory?: string): Promise<string[]>;
    /** The folders directly in a folder. */
    directories(directory?: string): Promise<string[]>;
    /** Every folder below a folder. */
    allDirectories(directory?: string): Promise<string[]>;
    /** Makes a folder. On S3, where folders are only prefixes, it writes an empty marker. */
    makeDirectory(path: string): Promise<void>;
    /**
     * Removes a folder and everything in it. The root (`''`, `.`, `./`) is refused: a folder name built from data that
     * turns out empty must not empty the whole disk.
     */
    deleteDirectory(path: string): Promise<void>;
    /** The file's public URL. A disk whose files are private has none: give a temporary URL instead. */
    url(path: string): string;
    /**
     * A URL that reads the file until it expires: `await disk.temporaryUrl(path, '15 minutes')`. S3 presigns it; a
     * local disk with `serve: 'signed'` signs a URL the application answers.
     */
    temporaryUrl(path: string, expiresIn: DurationInput, options?: {
        readonly download?: string;
    }): Promise<string>;
    /** A URL a browser can upload the file to directly until it expires, and the headers it must send. S3 only. */
    temporaryUploadUrl(path: string, expiresIn: DurationInput, options?: {
        readonly contentType?: string;
    }): Promise<TemporaryUploadUrl>;
    /** The file's place on this machine, for a library that needs a path. Local disks only. */
    path(path: string): Promise<string>;
    /**
     * A response that sends the file, shown in the browser: `return storage.disk('public').response(path)`. It answers
     * a Range request with the part asked for (206), so video and audio can seek. `FileNotFoundError` (404) when missing.
     */
    response(path: string, options?: FileResponseOptions): Promise<HttpResponse<null>>;
    /** A response that downloads the file, named `name` (default the file's own name). */
    download(path: string, name?: string, headers?: Readonly<Record<string, string>>): Promise<HttpResponse<null>>;
}
