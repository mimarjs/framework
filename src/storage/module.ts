// `storage`: the default disk of the current application (FILESYSTEM_DISK), the other disks by name, and the test fake.
import type { HttpResponse, UploadedFile } from '../http/index.ts'
import { currentApplication } from '../scope/index.ts'
import type { DurationInput } from '../support/index.ts'
import type { Disk, FileContents, FileResponseOptions, PutOptions } from './disk.ts'
import type { TemporaryUploadUrl } from './driver.ts'
import type { FakeDisk } from './fake.ts'
import { StorageManager } from './manager.ts'

function manager(helper: string): StorageManager {
    return currentApplication(helper).resolve(StorageManager)
}

function current(helper: string): Disk {
    return manager(helper).disk()
}

export const storage = Object.freeze({
    /** A disk by name: `storage.disk('s3')`. Without a name, the default disk (FILESYSTEM_DISK). */
    disk: (name?: string): Disk => manager('storage.disk()').disk(name),
    /** Replaces a disk (default the default one) with an empty one in memory for the rest of the test. */
    fake: (name?: string): FakeDisk => manager('storage.fake()').fake(name),

    /** Writes a file: `await storage.put('reports/2026.csv', csv)`. */
    put: (path: string, contents: FileContents, options?: PutOptions): Promise<void> =>
        current('storage.put()').put(path, contents, options),
    /** Writes a stream to a file, in constant memory. */
    writeStream: (path: string, stream: ReadableStream<Uint8Array>, options?: PutOptions): Promise<void> =>
        current('storage.writeStream()').writeStream(path, stream, options),
    /** Stores a file under a new random name in `directory`; gives its path. */
    putFile: (directory: string, file: UploadedFile | string, options?: PutOptions): Promise<string> =>
        current('storage.putFile()').putFile(directory, file, options),
    /** Stores a file in `directory` under `name`; gives its path. */
    putFileAs: (directory: string, file: UploadedFile | string, name: string, options?: PutOptions): Promise<string> =>
        current('storage.putFileAs()').putFileAs(directory, file, name, options),
    /** The file's bytes, or null. */
    get: (path: string): Promise<Uint8Array | null> => current('storage.get()').get(path),
    /** The file's bytes; `FileNotFoundError` (404) when it does not exist. */
    getOrFail: (path: string): Promise<Uint8Array> => current('storage.getOrFail()').getOrFail(path),
    /** The file as text, or null. */
    text: (path: string): Promise<string | null> => current('storage.text()').text(path),
    /** The file parsed as JSON, or null. */
    json: <T = unknown>(path: string): Promise<T | null> => current('storage.json()').json<T>(path),
    /** The file as it arrives, or null. */
    readStream: (path: string, range?: { readonly start: number; readonly end: number }): Promise<ReadableStream<Uint8Array> | null> =>
        current('storage.readStream()').readStream(path, range),
    /** Whether the file exists. */
    exists: (path: string): Promise<boolean> => current('storage.exists()').exists(path),
    /** Whether the file does not exist. */
    missing: (path: string): Promise<boolean> => current('storage.missing()').missing(path),
    /** Removes files; a missing one is not an error. */
    delete: (paths: string | readonly string[]): Promise<void> => current('storage.delete()').delete(paths),
    /** Copies a file. */
    copy: (from: string, to: string): Promise<void> => current('storage.copy()').copy(from, to),
    /** Moves a file. */
    move: (from: string, to: string): Promise<void> => current('storage.move()').move(from, to),
    /** The file's size in bytes. */
    size: (path: string): Promise<number> => current('storage.size()').size(path),
    /** When the file was last written. */
    lastModified: (path: string): Promise<Temporal.Instant> => current('storage.lastModified()').lastModified(path),
    /** The file's type. */
    mimeType: (path: string): Promise<string> => current('storage.mimeType()').mimeType(path),
    /** The files directly in a folder. */
    files: (directory?: string): Promise<string[]> => current('storage.files()').files(directory),
    /** Every file below a folder. */
    allFiles: (directory?: string): Promise<string[]> => current('storage.allFiles()').allFiles(directory),
    /** The folders directly in a folder. */
    directories: (directory?: string): Promise<string[]> => current('storage.directories()').directories(directory),
    /** Every folder below a folder. */
    allDirectories: (directory?: string): Promise<string[]> => current('storage.allDirectories()').allDirectories(directory),
    /** Makes a folder. */
    makeDirectory: (path: string): Promise<void> => current('storage.makeDirectory()').makeDirectory(path),
    /** Removes a folder and everything in it. */
    deleteDirectory: (path: string): Promise<void> => current('storage.deleteDirectory()').deleteDirectory(path),
    /** The file's public URL. */
    url: (path: string): string => current('storage.url()').url(path),
    /** A URL that reads the file until it expires: `await storage.temporaryUrl(path, '15 minutes')`. */
    temporaryUrl: (path: string, expiresIn: DurationInput, options?: { readonly download?: string }): Promise<string> =>
        current('storage.temporaryUrl()').temporaryUrl(path, expiresIn, options),
    /** A URL a browser can upload the file to directly until it expires (S3). */
    temporaryUploadUrl: (
        path: string,
        expiresIn: DurationInput,
        options?: { readonly contentType?: string },
    ): Promise<TemporaryUploadUrl> => current('storage.temporaryUploadUrl()').temporaryUploadUrl(path, expiresIn, options),
    /** The file's place on this machine (local disks). */
    path: (path: string): Promise<string> => current('storage.path()').path(path),
    /** A response that shows the file, answering Range requests. */
    response: (path: string, options?: FileResponseOptions): Promise<HttpResponse<null>> =>
        current('storage.response()').response(path, options),
    /** A response that downloads the file. */
    download: (path: string, name?: string, headers?: Readonly<Record<string, string>>): Promise<HttpResponse<null>> =>
        current('storage.download()').download(path, name, headers),
})
