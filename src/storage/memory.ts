// The memory driver: files in a map, for `storage.fake()` and for tests of code that takes a disk.
import type { Clock } from '../support/index.ts'
import type { ByteRange, DiskDriver, DiskListing, DiskRead, DiskStat } from './driver.ts'
import { urlPath } from './local.ts'

interface MemoryFile {
    readonly bytes: Uint8Array
    readonly contentType: string
    readonly lastModified: Temporal.Instant
}

function parents(path: string): string[] {
    const segments = path.split('/')
    return segments.slice(0, -1).map((_, index) => segments.slice(0, index + 1).join('/'))
}

function within(directory: string, path: string): boolean {
    return directory === '' || path.startsWith(`${directory}/`)
}

export class MemoryDisk implements DiskDriver {
    readonly #files = new Map<string, MemoryFile>()
    readonly #directories = new Set<string>()
    readonly #clock: Clock
    readonly #url: string | null

    constructor(options: { readonly clock: Clock; readonly url?: string | null }) {
        this.#clock = options.clock
        this.#url = options.url ?? null
    }

    /** The bytes of a file, or null: for assertions, without awaiting. */
    contents(path: string): Uint8Array | null {
        return this.#files.get(path)?.bytes ?? null
    }

    /** What `list()` gives, without awaiting. */
    listing(directory: string, recursive: boolean): DiskListing {
        const files = [...this.#files.keys()].filter(
            (path) => within(directory, path) && (recursive || !path.slice(directory === '' ? 0 : directory.length + 1).includes('/')),
        )
        const all = new Set(this.#directories)
        for (const path of this.#files.keys()) for (const parent of parents(path)) all.add(parent)
        const directories = [...all].filter(
            (path) => within(directory, path) && (recursive || !path.slice(directory === '' ? 0 : directory.length + 1).includes('/')),
        )
        return { files: files.sort(), directories: directories.sort() }
    }

    async put(path: string, body: Uint8Array | ReadableStream<Uint8Array>, options: { readonly contentType: string }): Promise<void> {
        const bytes = body instanceof Uint8Array ? new Uint8Array(body) : new Uint8Array(await new Response(body).arrayBuffer())
        this.#files.set(path, { bytes, contentType: options.contentType, lastModified: this.#clock.now() })
    }

    async read(path: string, range?: ByteRange): Promise<DiskRead | null> {
        const file = this.#files.get(path)
        if (file === undefined) return null
        const bytes = range === undefined ? file.bytes : file.bytes.subarray(range.start, range.end + 1)
        return {
            stat: { size: file.bytes.byteLength, lastModified: file.lastModified, contentType: file.contentType },
            body: new Blob([bytes as Uint8Array<ArrayBuffer>]).stream(),
        }
    }

    async stat(path: string): Promise<DiskStat | null> {
        const file = this.#files.get(path)
        return file === undefined ? null : { size: file.bytes.byteLength, lastModified: file.lastModified, contentType: file.contentType }
    }

    async delete(path: string): Promise<void> {
        this.#files.delete(path)
    }

    async copy(from: string, to: string): Promise<boolean> {
        const file = this.#files.get(from)
        if (file === undefined) return false
        this.#files.set(to, { ...file, lastModified: this.#clock.now() })
        return true
    }

    async move(from: string, to: string): Promise<boolean> {
        const file = this.#files.get(from)
        if (file === undefined) return false
        this.#files.delete(from)
        this.#files.set(to, file)
        return true
    }

    async list(directory: string, recursive: boolean): Promise<DiskListing> {
        return this.listing(directory, recursive)
    }

    async makeDirectory(path: string): Promise<void> {
        if (path === '') return
        this.#directories.add(path)
        for (const parent of parents(path)) this.#directories.add(parent)
    }

    async deleteDirectory(path: string): Promise<void> {
        for (const file of [...this.#files.keys()]) if (within(path, file)) this.#files.delete(file)
        for (const folder of [...this.#directories]) if (folder === path || within(path, folder)) this.#directories.delete(folder)
    }

    url(path: string): string | null {
        return this.#url === null ? null : `${this.#url.replace(/\/+$/, '')}/${urlPath(path)}`
    }
}
