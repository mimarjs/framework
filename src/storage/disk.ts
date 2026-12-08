// A disk as the application uses it: `storage.disk('s3').put(path, contents)`. Every path is checked here before the
// driver sees it; responses with Range, downloads, URLs and temporary URLs are built here for every driver.
import diagnostics from 'node:diagnostics_channel'
import { createReadStream } from 'node:fs'
import { extname } from 'node:path'
import { Readable } from 'node:stream'
import { HttpResponse, requestSlot, signUrl, UploadedFile } from '../http/index.ts'
import { refuseOutsideStep } from '../scope/index.ts'
import type { DurationInput, Frozen } from '../support/index.ts'
import type { Clock } from '../support/index.ts'
import { milliseconds } from '../time/index.ts'
import type { DiskConfig, DiskDriver, DiskStat, TemporaryUploadUrl } from './driver.ts'
import { FileNotFoundError, StorageError } from './errors.ts'
import { urlPath } from './local.ts'
import { mimeTypeOf } from './mime.ts'
import { directoryPath, filePath, joinPath, UnsafePathError } from './path.ts'

/** What `mimar:storage.operation` publishes for each operation on a disk. */
export interface StorageOperationEvent {
    readonly disk: string
    /** `put`, `get`, `delete`, `copy`, `list`… */
    readonly operation: string
    readonly path: string
}

/** Traces every operation on a disk: subscribe with `diagnostics.tracingChannel('mimar:storage.operation')`. */
export const storageOperationChannel = diagnostics.tracingChannel<StorageOperationEvent>('mimar:storage.operation')

/** What a file can be written from. */
export type FileContents = string | Uint8Array | Blob | ReadableStream<Uint8Array>

/** Options of `put()` and the other writes. */
export interface PutOptions {
    /** The file's type. Default: from the path's extension. */
    readonly contentType?: string
}

/** Options of `response()`. */
export interface FileResponseOptions {
    /** Downloads the file under this name instead of showing it. */
    readonly download?: string
    /** More headers for the response, such as `cache-control`. */
    readonly headers?: Readonly<Record<string, string>>
}

export interface DiskOptions {
    readonly name: string
    readonly driver: DiskDriver
    readonly config: Frozen<DiskConfig>
    readonly clock: Clock
    /** The application's URL, which signed temporary URLs start from. */
    readonly appUrl: string
}

/**
 * Types a browser may run script in: served from a disk, they are sandboxed so an uploaded page cannot act as the site.
 * Every XML type counts (`text/xml`, `image/svg+xml`, `application/atom+xml`…): a browser reads any of them as a document
 * and runs the XHTML scripts in it. A browser reads a list of types (`text/plain, text/html`) by its last valid one, so
 * each is checked.
 */
function scriptable(type: string): boolean {
    return type.split(',').some((part) => /^text\/html\b|[/+]xml\b/i.test(part.trim()))
}

function contentDisposition(kind: 'inline' | 'attachment', name: string): string {
    const plain = name.replace(/[^\x20-\x7e]|["\\]/g, '_')
    return `${kind}; filename="${plain}"; filename*=UTF-8''${encodeURIComponent(name)}`
}

/** The single range of a Range header, `'unsatisfiable'`, or null to send the whole file (no header, several ranges, or nonsense). */
export function parseRange(header: string | null | undefined, size: number): { start: number; end: number } | 'unsatisfiable' | null {
    const match = header === null || header === undefined ? null : /^bytes=(\d*)-(\d*)$/.exec(header.trim())
    if (match === null || (match[1] === '' && match[2] === '')) return null
    if (match[1] === '') {
        const suffix = Number(match[2])
        if (suffix === 0 || size === 0) return 'unsatisfiable'
        return { start: Math.max(0, size - suffix), end: size - 1 }
    }
    const start = Number(match[1])
    const end = match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1)
    if (start >= size) return 'unsatisfiable'
    if (end < start) return null
    return { start, end }
}

const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** An instant as an HTTP date: `Wed, 21 Oct 2015 07:28:00 GMT`. */
export function toHttpDate(instant: Temporal.Instant): string {
    const time = instant.toZonedDateTimeISO('UTC')
    const two = (value: number) => String(value).padStart(2, '0')
    return `${weekdays[time.dayOfWeek - 1]}, ${two(time.day)} ${monthNames[time.month - 1]} ${time.year} ${two(time.hour)}:${two(time.minute)}:${two(time.second)} GMT`
}

export class Disk {
    readonly name: string
    readonly driver: DiskDriver
    readonly config: Frozen<DiskConfig>
    readonly #clock: Clock
    readonly #appUrl: string

    constructor(options: DiskOptions) {
        this.name = options.name
        this.driver = options.driver
        this.config = options.config
        this.#clock = options.clock
        this.#appUrl = options.appUrl
    }

    #trace<T>(operation: string, path: string, work: () => Promise<T>): Promise<T> {
        refuseOutsideStep(`used the disk "${this.name}"`)
        if (!storageOperationChannel.hasSubscribers) return work()
        return storageOperationChannel.tracePromise(work, { disk: this.name, operation, path })
    }

    async #write(path: string, contents: FileContents, options: PutOptions): Promise<void> {
        const body =
            typeof contents === 'string' ? new TextEncoder().encode(contents) : contents instanceof Blob ? contents.stream() : contents
        const contentType = options.contentType ?? (contents instanceof Blob && contents.type !== '' ? contents.type : mimeTypeOf(path))
        await this.driver.put(path, body, { contentType })
    }

    /** Writes a file, replacing one that exists: `await disk.put('reports/2026.csv', csv)`. Throws when it cannot. */
    async put(path: string, contents: FileContents, options: PutOptions = {}): Promise<void> {
        const file = filePath(path)
        return this.#trace('put', file, () => this.#write(file, contents, options))
    }

    /** Writes a stream to a file, in constant memory. */
    async writeStream(path: string, stream: ReadableStream<Uint8Array>, options: PutOptions = {}): Promise<void> {
        return this.put(path, stream, options)
    }

    /**
     * Stores a file under a new random name in `directory` and gives its path. An uploaded file keeps the extension of
     * its detected type; a file on this machine (a path) keeps its own extension.
     */
    async putFile(directory: string, file: UploadedFile | string, options: PutOptions = {}): Promise<string> {
        const extension = file instanceof UploadedFile ? file.extension : extname(file).slice(1).toLowerCase()
        return this.putFileAs(directory, file, extension === '' ? crypto.randomUUID() : `${crypto.randomUUID()}.${extension}`, options)
    }

    /** Stores a file in `directory` under `name` and gives its path. */
    async putFileAs(directory: string, file: UploadedFile | string, name: string, options: PutOptions = {}): Promise<string> {
        const path = joinPath(directory, name)
        const source = file instanceof UploadedFile ? file.path : file
        const contentType = options.contentType ?? (file instanceof UploadedFile ? file.mimeType : mimeTypeOf(path))
        return this.#trace('put', path, async () => {
            const stream = Readable.toWeb(createReadStream(source)) as unknown as ReadableStream<Uint8Array>
            await this.driver.put(path, stream, { contentType })
            return path
        })
    }

    /** The file's bytes, or null when it does not exist. */
    async get(path: string): Promise<Uint8Array | null> {
        const file = filePath(path)
        return this.#trace('get', file, async () => {
            const read = await this.driver.read(file)
            return read === null ? null : new Uint8Array(await new Response(read.body).arrayBuffer())
        })
    }

    /** The file's bytes; `FileNotFoundError` (404) when it does not exist. */
    async getOrFail(path: string): Promise<Uint8Array> {
        const bytes = await this.get(path)
        if (bytes === null) throw new FileNotFoundError(this.name, filePath(path))
        return bytes
    }

    /** The file as UTF-8 text, or null. */
    async text(path: string): Promise<string | null> {
        const bytes = await this.get(path)
        return bytes === null ? null : new TextDecoder().decode(bytes)
    }

    /** The file parsed as JSON, or null when it does not exist. `T` says what it holds; it is not checked. */
    async json<T = unknown>(path: string): Promise<T | null> {
        const text = await this.text(path)
        if (text === null) return null
        try {
            return JSON.parse(text) as T
        } catch (error) {
            throw new StorageError(
                'E_STORAGE_INVALID_JSON',
                `The file ${filePath(path)} on the ${this.name} disk is not JSON: ${(error as Error).message}`,
            )
        }
    }

    /** The file as it arrives, or null: for large files, and for the bytes of `range` only. */
    async readStream(path: string, range?: { readonly start: number; readonly end: number }): Promise<ReadableStream<Uint8Array> | null> {
        const file = filePath(path)
        return this.#trace('readStream', file, async () => (await this.driver.read(file, range))?.body ?? null)
    }

    /** Whether the file exists. */
    async exists(path: string): Promise<boolean> {
        const file = filePath(path)
        return this.#trace('exists', file, async () => (await this.driver.stat(file)) !== null)
    }

    /** Whether the file does not exist. */
    async missing(path: string): Promise<boolean> {
        return !(await this.exists(path))
    }

    /** Removes files. A missing file is not an error. */
    async delete(paths: string | readonly string[]): Promise<void> {
        for (const path of typeof paths === 'string' ? [paths] : paths) {
            const file = filePath(path)
            await this.#trace('delete', file, () => this.driver.delete(file))
        }
    }

    /** Copies a file, replacing `to`; `FileNotFoundError` when `from` does not exist. */
    async copy(from: string, to: string): Promise<void> {
        const [source, target] = [filePath(from), filePath(to)]
        return this.#trace('copy', source, async () => {
            if (!(await this.driver.copy(source, target))) throw new FileNotFoundError(this.name, source)
        })
    }

    /** Moves a file, replacing `to`; `FileNotFoundError` when `from` does not exist. */
    async move(from: string, to: string): Promise<void> {
        const [source, target] = [filePath(from), filePath(to)]
        return this.#trace('move', source, async () => {
            if (!(await this.driver.move(source, target))) throw new FileNotFoundError(this.name, source)
        })
    }

    async #stat(path: string): Promise<DiskStat> {
        const file = filePath(path)
        const stat = await this.#trace('stat', file, () => this.driver.stat(file))
        if (stat === null) throw new FileNotFoundError(this.name, file)
        return stat
    }

    /** The file's size in bytes. */
    async size(path: string): Promise<number> {
        return (await this.#stat(path)).size
    }

    /** When the file was last written. */
    async lastModified(path: string): Promise<Temporal.Instant> {
        return (await this.#stat(path)).lastModified
    }

    /** The file's type: the one it was written with, or else from its extension. */
    async mimeType(path: string): Promise<string> {
        return (await this.#stat(path)).contentType ?? mimeTypeOf(filePath(path))
    }

    #list(directory: string, recursive: boolean) {
        const folder = directoryPath(directory)
        return this.#trace('list', folder, () => this.driver.list(folder, recursive))
    }

    /** The files directly in a folder (default the root), as paths from the root. */
    async files(directory = ''): Promise<string[]> {
        return [...(await this.#list(directory, false)).files]
    }

    /** Every file below a folder. */
    async allFiles(directory = ''): Promise<string[]> {
        return [...(await this.#list(directory, true)).files]
    }

    /** The folders directly in a folder. */
    async directories(directory = ''): Promise<string[]> {
        return [...(await this.#list(directory, false)).directories]
    }

    /** Every folder below a folder. */
    async allDirectories(directory = ''): Promise<string[]> {
        return [...(await this.#list(directory, true)).directories]
    }

    /** Makes a folder. On S3, where folders are only prefixes, it writes an empty marker. */
    async makeDirectory(path: string): Promise<void> {
        const folder = directoryPath(path)
        return this.#trace('makeDirectory', folder, () => this.driver.makeDirectory(folder))
    }

    /**
     * Removes a folder and everything in it. The root (`''`, `.`, `./`) is refused: a folder name built from data that
     * turns out empty must not empty the whole disk.
     */
    async deleteDirectory(path: string): Promise<void> {
        const folder = directoryPath(path)
        if (folder === '') throw new UnsafePathError(path, 'it names the root of the disk, and deleteDirectory() removes a folder in it')
        return this.#trace('deleteDirectory', folder, () => this.driver.deleteDirectory(folder))
    }

    /** The file's public URL. A disk whose files are private has none: give a temporary URL instead. */
    url(path: string): string {
        const url = this.driver.url(filePath(path))
        if (url === null) {
            throw new StorageError(
                'E_STORAGE_URL',
                `The ${this.name} disk has no public URL: its files are private. Give a temporary URL with temporaryUrl(path, '15 minutes'), or keep public files on a disk with a url.`,
            )
        }
        return url
    }

    /**
     * A URL that reads the file until it expires: `await disk.temporaryUrl(path, '15 minutes')`. S3 presigns it; a
     * local disk with `serve: 'signed'` signs a URL the application answers.
     */
    async temporaryUrl(path: string, expiresIn: DurationInput, options: { readonly download?: string } = {}): Promise<string> {
        const file = filePath(path)
        const expires = this.#clock.now().add({ milliseconds: milliseconds(expiresIn) })
        if (this.driver.temporaryUrl !== undefined) return this.driver.temporaryUrl(file, expires, options)
        if (this.config.serve !== 'signed' && this.config.serve !== 'public') {
            throw new StorageError(
                'E_STORAGE_TEMPORARY_URL',
                `The ${this.name} disk cannot make temporary URLs: its driver makes none, and the application does not serve its files. Set serve: 'signed' in its settings.`,
            )
        }
        const url = new URL(`/_storage/${encodeURIComponent(this.name)}/${urlPath(file)}`, this.#appUrl)
        if (options.download !== undefined) url.searchParams.set('download', options.download)
        return signUrl(url, expires).href
    }

    /** A URL a browser can upload the file to directly until it expires, and the headers it must send. S3 only. */
    async temporaryUploadUrl(
        path: string,
        expiresIn: DurationInput,
        options: { readonly contentType?: string } = {},
    ): Promise<TemporaryUploadUrl> {
        const file = filePath(path)
        if (this.driver.temporaryUploadUrl === undefined) {
            throw new StorageError(
                'E_STORAGE_TEMPORARY_URL',
                `The ${this.name} disk cannot make upload URLs: only disks whose driver presigns them (s3) can. Upload through the application instead.`,
            )
        }
        return this.driver.temporaryUploadUrl(file, this.#clock.now().add({ milliseconds: milliseconds(expiresIn) }), options)
    }

    /** The file's place on this machine, for a library that needs a path. Local disks only. */
    async path(path: string): Promise<string> {
        const file = filePath(path)
        if (this.driver.localPath === undefined) {
            throw new StorageError(
                'E_STORAGE_PATH',
                `The ${this.name} disk keeps no files on this machine, so its files have no local path. Read them with readStream().`,
            )
        }
        return this.driver.localPath(file)
    }

    /**
     * A response that sends the file, shown in the browser: `return storage.disk('public').response(path)`. It answers
     * a Range request with the part asked for (206), so video and audio can seek. `FileNotFoundError` (404) when missing.
     */
    async response(path: string, options: FileResponseOptions = {}): Promise<HttpResponse<null>> {
        const file = filePath(path)
        const stat = await this.#stat(file)
        const range = parseRange(requestSlot.get()?.header('range'), stat.size)
        if (range === 'unsatisfiable') {
            return new HttpResponse(416, { kind: 'empty' }, { 'content-range': `bytes */${stat.size}`, 'accept-ranges': 'bytes' })
        }
        const type = stat.contentType ?? mimeTypeOf(file)
        const headers: Record<string, string> = {
            'content-type': type,
            'content-length': String(range === null ? stat.size : range.end - range.start + 1),
            'accept-ranges': 'bytes',
            'last-modified': toHttpDate(stat.lastModified),
            'x-content-type-options': 'nosniff',
            'content-disposition':
                options.download === undefined
                    ? contentDisposition('inline', file.slice(file.lastIndexOf('/') + 1))
                    : contentDisposition('attachment', options.download),
        }
        if (scriptable(type)) headers['content-security-policy'] = 'sandbox'
        if (range !== null) headers['content-range'] = `bytes ${range.start}-${range.end}/${stat.size}`
        const driver = this.driver
        const produce = async (write: (chunk: Uint8Array) => Promise<void>) => {
            const read = await driver.read(file, range ?? undefined)
            if (read === null) return
            // A client that leaves makes write() fail, which cancels the read.
            for await (const chunk of read.body) await write(chunk)
        }
        return new HttpResponse(range === null ? 200 : 206, { kind: 'stream', produce }, { ...headers, ...options.headers })
    }

    /** A response that downloads the file, named `name` (default the file's own name). */
    async download(path: string, name?: string, headers?: Readonly<Record<string, string>>): Promise<HttpResponse<null>> {
        const file = filePath(path)
        return this.response(file, {
            download: name ?? file.slice(file.lastIndexOf('/') + 1),
            ...(headers === undefined ? {} : { headers }),
        })
    }
}
