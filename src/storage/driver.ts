// The contract between a disk and the place its files live. Drivers receive paths already checked and normalized
// (relative, `/`-separated, no `.` or `..`; `''` is the root folder), so containment never depends on a driver.
import type { StorageDiskConfig } from '../config/index.ts'
import type { Clock, Frozen } from '../support/index.ts'

/** What a disk knows about a file. */
export interface DiskStat {
    readonly size: number
    readonly lastModified: Temporal.Instant
    /** The type recorded when the file was written, or null when the disk keeps none. */
    readonly contentType: string | null
}

/** The bytes from `start` to `end`, both included, as in an HTTP Range header. */
export interface ByteRange {
    readonly start: number
    readonly end: number
}

/** A file being read: its metadata, and its body (only the range asked for). */
export interface DiskRead {
    readonly stat: DiskStat
    readonly body: ReadableStream<Uint8Array>
}

/** What a disk holds in one folder: the files and folders directly in it, or everything below it. */
export interface DiskListing {
    readonly files: readonly string[]
    readonly directories: readonly string[]
}

/** Options of a presigned or signed URL. */
export interface TemporaryUrlOptions {
    /** Downloads the file under this name instead of showing it. */
    readonly download?: string
}

/** A URL a browser can upload a file to directly, and the headers it must send. */
export interface TemporaryUploadUrl {
    readonly url: string
    readonly headers: Readonly<Record<string, string>>
}

/** Where a disk keeps files. `app.storage().extend(name, factory)` registers one. */
export interface DiskDriver {
    /** Writes the whole file, replacing one that exists. A reader never sees a partly written file. */
    put(path: string, body: Uint8Array | ReadableStream<Uint8Array>, options: { readonly contentType: string }): Promise<void>
    /** Opens a file, or the range of it, for reading; null when it does not exist. */
    read(path: string, range?: ByteRange): Promise<DiskRead | null>
    /** The file's metadata, or null when it does not exist. */
    stat(path: string): Promise<DiskStat | null>
    /** Removes a file. A missing file is not an error. */
    delete(path: string): Promise<void>
    /** Copies a file; false when `from` does not exist. */
    copy(from: string, to: string): Promise<boolean>
    /** Moves a file; false when `from` does not exist. */
    move(from: string, to: string): Promise<boolean>
    /** The files and folders in `directory`, sorted, as paths from the root; everything below it with `recursive`. */
    list(directory: string, recursive: boolean): Promise<DiskListing>
    makeDirectory(path: string): Promise<void>
    /** Removes a folder and everything in it. A missing folder is not an error. */
    deleteDirectory(path: string): Promise<void>
    /** The public URL of a file, or null when the disk has none. */
    url(path: string): string | null
    /** A URL that reads the file until `expires`; absent when the disk makes none itself. */
    temporaryUrl?(path: string, expires: Temporal.Instant, options: TemporaryUrlOptions): Promise<string>
    /** A URL a browser can upload the file to until `expires`; absent when the disk cannot. */
    temporaryUploadUrl?(path: string, expires: Temporal.Instant, options: { readonly contentType?: string }): Promise<TemporaryUploadUrl>
    /** The file's place on this machine, for disks that keep files in a folder. */
    localPath?(path: string): Promise<string>
}

/** A disk's settings, as `config/storage.ts` gives them. A driver reads its own from the rest. */
export type DiskConfig = Frozen<StorageDiskConfig>

/** What a driver's factory receives. */
export interface DiskContext {
    /** The disk's name: `local`, `public`, `s3`… */
    readonly name: string
    readonly config: DiskConfig
    /** The application's folder, which a relative `root` starts from. */
    readonly basePath: string
    readonly clock: Clock
}

/** Builds a driver for a disk: `app.storage().extend('dropbox', (context) => new DropboxDisk(context.config))`. */
export type DiskDriverFactory = (context: DiskContext) => DiskDriver
