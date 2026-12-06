// The local driver: files in a folder on this machine. Writes go to a temporary file in the same folder and are renamed
// into place, so a reader sees the old file or the new one, never half of one. Every path is checked again after
// symbolic links are resolved, so a link inside the disk cannot lead a read or a write outside it.
import { randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { copyFile, mkdir, open, readdir, realpath, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join, sep } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ByteRange, DiskDriver, DiskListing, DiskRead, DiskStat } from './driver.ts'
import { StorageError } from './errors.ts'
import { UnsafePathError } from './path.ts'

export interface LocalDiskOptions {
    /** The folder, absolute. */
    readonly root: string
    /** Where the files can be read publicly, or null. */
    readonly url?: string | null
}

const temporaryName = /^\..+\.[0-9a-f-]{36}\.tmp$/

function code(error: unknown): string | undefined {
    return (error as NodeJS.ErrnoException | null)?.code
}

/** The real path of `path`: its deepest existing ancestor with links resolved, and the rest as written. */
async function settle(path: string): Promise<string> {
    const rest: string[] = []
    let current = path
    for (;;) {
        try {
            return join(await realpath(current), ...rest.reverse())
        } catch (error) {
            if (code(error) !== 'ENOENT' && code(error) !== 'ENOTDIR') throw error
            const parent = dirname(current)
            if (parent === current) return path
            rest.push(basename(current))
            current = parent
        }
    }
}

/** Percent-encodes each segment of a path for a URL. */
export function urlPath(path: string): string {
    return path
        .split('/')
        .map((segment) => encodeURIComponent(segment))
        .join('/')
}

export class LocalDisk implements DiskDriver {
    readonly root: string
    readonly #url: string | null

    constructor(options: LocalDiskOptions) {
        this.root = options.root
        this.#url = options.url ?? null
    }

    /** The absolute path of `path`, refused when it, or a link on the way to it, leads outside the root. */
    async #inside(path: string): Promise<string> {
        if (process.platform === 'win32' && path.includes(':')) {
            throw new UnsafePathError(path, 'a colon on Windows names a hidden stream of a file')
        }
        const target = path === '' ? this.root : join(this.root, ...path.split('/'))
        const [root, real] = await Promise.all([settle(this.root), settle(target)])
        if (real !== root && !real.startsWith(root.endsWith(sep) ? root : `${root}${sep}`)) {
            throw new UnsafePathError(path, 'it leads through a symbolic link to outside the disk')
        }
        return target
    }

    async #writeAtomically(target: string, write: (temporary: string) => Promise<void>): Promise<void> {
        await mkdir(dirname(target), { recursive: true })
        const temporary = join(dirname(target), `.${basename(target)}.${randomUUID()}.tmp`)
        try {
            await write(temporary)
            await rename(temporary, target)
        } catch (error) {
            await unlink(temporary).catch(() => {})
            if (code(error) === 'EISDIR' || code(error) === 'EPERM') {
                throw new StorageError('E_STORAGE_IS_DIRECTORY', `${target} is a folder, so a file cannot be written there.`, {
                    cause: error,
                })
            }
            throw error
        }
    }

    async put(path: string, body: Uint8Array | ReadableStream<Uint8Array>, _options: { readonly contentType: string }): Promise<void> {
        const target = await this.#inside(path)
        await this.#writeAtomically(target, async (temporary) => {
            // The folder may have been swapped for a link while it was made.
            await this.#inside(path)
            if (body instanceof Uint8Array) await writeFile(temporary, body, { flag: 'wx' })
            else
                await pipeline(
                    Readable.fromWeb(body as import('node:stream/web').ReadableStream<Uint8Array>),
                    createWriteStream(temporary, { flags: 'wx' }),
                )
        })
    }

    async read(path: string, range?: ByteRange): Promise<DiskRead | null> {
        const target = await this.#inside(path)
        let handle: Awaited<ReturnType<typeof open>>
        try {
            handle = await open(target, 'r')
        } catch (error) {
            if (code(error) === 'ENOENT' || code(error) === 'ENOTDIR' || code(error) === 'EISDIR') return null
            throw error
        }
        const stats = await handle.stat()
        if (!stats.isFile()) {
            await handle.close()
            return null
        }
        const stream = handle.createReadStream(range === undefined ? {} : { start: range.start, end: range.end })
        return {
            stat: { size: stats.size, lastModified: Temporal.Instant.fromEpochMilliseconds(Math.trunc(stats.mtimeMs)), contentType: null },
            body: Readable.toWeb(stream) as unknown as ReadableStream<Uint8Array>,
        }
    }

    async stat(path: string): Promise<DiskStat | null> {
        const target = await this.#inside(path)
        try {
            const stats = await stat(target)
            if (!stats.isFile()) return null
            return { size: stats.size, lastModified: Temporal.Instant.fromEpochMilliseconds(Math.trunc(stats.mtimeMs)), contentType: null }
        } catch (error) {
            if (code(error) === 'ENOENT' || code(error) === 'ENOTDIR') return null
            throw error
        }
    }

    async delete(path: string): Promise<void> {
        const target = await this.#inside(path)
        try {
            await unlink(target)
        } catch (error) {
            if (code(error) === 'ENOENT' || code(error) === 'ENOTDIR') return
            if (code(error) === 'EISDIR' || code(error) === 'EPERM') {
                throw new StorageError('E_STORAGE_IS_DIRECTORY', `${path} is a folder. Remove it with deleteDirectory().`, { cause: error })
            }
            throw error
        }
    }

    async copy(from: string, to: string): Promise<boolean> {
        const [source, target] = await Promise.all([this.#inside(from), this.#inside(to)])
        if ((await this.stat(from)) === null) return false
        await this.#writeAtomically(target, (temporary) => copyFile(source, temporary))
        return true
    }

    async move(from: string, to: string): Promise<boolean> {
        const [source, target] = await Promise.all([this.#inside(from), this.#inside(to)])
        if ((await this.stat(from)) === null) return false
        await mkdir(dirname(target), { recursive: true })
        await rename(source, target)
        return true
    }

    async list(directory: string, recursive: boolean): Promise<DiskListing> {
        const folder = await this.#inside(directory)
        const files: string[] = []
        const directories: string[] = []
        const walk = async (absolute: string, relative: string) => {
            let entries: import('node:fs').Dirent[]
            try {
                entries = await readdir(absolute, { withFileTypes: true })
            } catch (error) {
                if (code(error) === 'ENOENT' || code(error) === 'ENOTDIR') return
                throw error
            }
            for (const entry of entries) {
                const path = relative === '' ? entry.name : `${relative}/${entry.name}`
                // Links are neither files nor folders here: a listing never follows one out of the disk.
                if (entry.isFile() && !temporaryName.test(entry.name)) files.push(path)
                else if (entry.isDirectory()) {
                    directories.push(path)
                    if (recursive) await walk(join(absolute, entry.name), path)
                }
            }
        }
        await walk(folder, directory)
        return { files: files.sort(), directories: directories.sort() }
    }

    async makeDirectory(path: string): Promise<void> {
        await mkdir(await this.#inside(path), { recursive: true })
    }

    async deleteDirectory(path: string): Promise<void> {
        const folder = await this.#inside(path)
        if (path !== '') {
            await rm(folder, { recursive: true, force: true })
            return
        }
        // The root stays; what is in it goes.
        let entries: string[]
        try {
            entries = await readdir(folder)
        } catch (error) {
            if (code(error) === 'ENOENT') return
            throw error
        }
        await Promise.all(entries.map((entry) => rm(join(folder, entry), { recursive: true, force: true })))
    }

    url(path: string): string | null {
        return this.#url === null ? null : `${this.#url.replace(/\/+$/, '')}/${urlPath(path)}`
    }

    localPath(path: string): Promise<string> {
        return this.#inside(path)
    }
}
