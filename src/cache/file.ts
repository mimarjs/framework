// The `file` cache store: one file per entry under storage/framework/cache, shared by the processes of one machine.
// Writes go to a temporary file renamed into place, so a reader never sees half an entry. Changes that read first
// (add, increment, locks) hold a per-key lock file while they read and write.
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { MimarError } from '../errors/index.ts'
import type { Clock } from '../support/index.ts'
import { type CacheStore, storedInteger } from './store.ts'

/** How long a change waits for another process's lock file on the same key. */
const mutexTimeout = 10_000
/** A lock file older than this was left by a process that died while holding it. */
const staleMutex = 30_000

interface FileEntry {
    key: string
    value: string
    expires: number | null
}

interface FileLock {
    name: string
    owner: string
    expires: number
}

function hashed(text: string): string {
    return createHash('sha256').update(text).digest('hex')
}

/**
 * Runs a file operation, again a few times on Windows while it fails with EPERM, EACCES or EBUSY: there a file that
 * another caller is deleting, or holds open while it is replaced, refuses access for a moment.
 */
async function retryOnWindows<T>(operation: () => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
        try {
            return await operation()
        } catch (error) {
            const code = (error as NodeJS.ErrnoException).code
            const transient = process.platform === 'win32' && (code === 'EPERM' || code === 'EACCES' || code === 'EBUSY')
            if (!transient || attempt === 10) throw error
            await wait(attempt * 5)
        }
    }
}

async function readJson<T>(path: string): Promise<T | null> {
    try {
        return JSON.parse(await retryOnWindows(() => readFile(path, 'utf8'))) as T
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code === 'ENOENT' || error instanceof SyntaxError) return null
        throw error
    }
}

async function writeJson(path: string, value: unknown): Promise<void> {
    await mkdir(dirname(path), { recursive: true })
    const temporary = `${path}.${randomUUID()}.tmp`
    await writeFile(temporary, JSON.stringify(value), { mode: 0o600 })
    await retryOnWindows(() => rename(temporary, path))
}

/** Every file under `directory`, recursively; none when it does not exist. */
async function filesUnder(directory: string): Promise<string[]> {
    try {
        const entries = await readdir(directory, { recursive: true, withFileTypes: true })
        return entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name))
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
        throw error
    }
}

/**
 * Whether opening a lock file failed because someone else holds it. On Windows a lock file that its holder is deleting
 * cannot be opened until the delete completes, and the open fails with EPERM (or EACCES) instead of EEXIST.
 */
function lockTaken(error: unknown): boolean {
    const code = (error as NodeJS.ErrnoException).code
    return code === 'EEXIST' || (process.platform === 'win32' && (code === 'EPERM' || code === 'EACCES'))
}

export class FileCacheStore implements CacheStore {
    readonly #directory: string
    readonly #clock: Clock

    constructor(directory: string, clock: Clock) {
        this.#directory = directory
        this.#clock = clock
    }

    #now(): number {
        return this.#clock.now().epochMilliseconds
    }

    #entryPath(key: string): string {
        const hash = hashed(key)
        return join(this.#directory, 'data', hash.slice(0, 2), hash.slice(2, 4), hash)
    }

    #lockPath(name: string): string {
        return join(this.#directory, 'locks', hashed(name))
    }

    async #live(key: string): Promise<FileEntry | null> {
        const entry = await readJson<FileEntry>(this.#entryPath(key))
        if (entry === null || entry.key !== key || typeof entry.value !== 'string') return null
        if (entry.expires !== null && entry.expires <= this.#now()) return null
        return entry
    }

    async #heldLock(name: string): Promise<FileLock | null> {
        const lock = await readJson<FileLock>(this.#lockPath(name))
        if (lock === null || lock.name !== name || lock.expires <= this.#now()) return null
        return lock
    }

    #write(key: string, value: string, ttl: number | null): Promise<void> {
        return writeJson(this.#entryPath(key), { key, value, expires: ttl === null ? null : this.#now() + ttl } satisfies FileEntry)
    }

    /** Runs `work` while this process alone may change the file at `path`. */
    async #exclusive<R>(path: string, work: () => Promise<R>): Promise<R> {
        const mutex = `${path}.lock`
        await mkdir(dirname(path), { recursive: true })
        const started = performance.now()
        for (;;) {
            try {
                await (await open(mutex, 'wx')).close()
                break
            } catch (error) {
                if (!lockTaken(error)) throw error
                const age = await stat(mutex).then(
                    (info) => performance.timeOrigin + performance.now() - info.mtimeMs,
                    () => 0,
                )
                if (age > staleMutex) await rm(mutex, { force: true })
                else if (performance.now() - started > mutexTimeout) {
                    throw new MimarError(
                        'E_CACHE_BUSY',
                        `The file cache could not change an entry: another process held its lock file (${mutex}) for more than ${mutexTimeout / 1000} seconds.`,
                    )
                } else await wait(2)
            }
        }
        try {
            return await work()
        } finally {
            await rm(mutex, { force: true })
        }
    }

    async get(key: string): Promise<string | null> {
        return (await this.#live(key))?.value ?? null
    }

    put(key: string, value: string, ttl: number | null): Promise<void> {
        return this.#exclusive(this.#entryPath(key), () => this.#write(key, value, ttl))
    }

    add(key: string, value: string, ttl: number | null): Promise<boolean> {
        return this.#exclusive(this.#entryPath(key), async () => {
            if ((await this.#live(key)) !== null) return false
            await this.#write(key, value, ttl)
            return true
        })
    }

    increment(key: string, by: number): Promise<number | null> {
        const path = this.#entryPath(key)
        return this.#exclusive(path, async () => {
            const entry = await this.#live(key)
            if (entry === null) {
                await this.#write(key, String(by), null)
                return by
            }
            const current = storedInteger(entry.value)
            if (current === null) return null
            await writeJson(path, { ...entry, value: String(current + by) } satisfies FileEntry)
            return current + by
        })
    }

    forget(key: string): Promise<boolean> {
        const path = this.#entryPath(key)
        return this.#exclusive(path, async () => {
            const live = (await this.#live(key)) !== null
            await rm(path, { force: true })
            return live
        })
    }

    /** Removes the file at `path` if `test` says so of what it holds, while no other process changes it. */
    #removeIf(path: string, test: (record: Record<string, unknown> | null) => boolean): Promise<boolean> {
        return this.#exclusive(path, async () => {
            if (!test(await readJson<Record<string, unknown>>(path))) return false
            await rm(path, { force: true })
            return true
        })
    }

    /** The entry and lock files under `folder`, without the temporary and lock files beside them. */
    async #records(folder: string): Promise<string[]> {
        return (await filesUnder(join(this.#directory, folder))).filter((path) => !path.endsWith('.tmp') && !path.endsWith('.lock'))
    }

    async flush(prefix: string): Promise<void> {
        for (const path of await this.#records('data')) {
            await this.#removeIf(path, (entry) => typeof entry?.key === 'string' && entry.key.startsWith(prefix))
        }
    }

    acquireLock(name: string, owner: string, ttl: number): Promise<boolean> {
        const path = this.#lockPath(name)
        return this.#exclusive(path, async () => {
            const held = await this.#heldLock(name)
            if (held !== null && held.owner !== owner) return false
            await writeJson(path, { name, owner, expires: this.#now() + ttl } satisfies FileLock)
            return true
        })
    }

    refreshLock(name: string, owner: string, ttl: number): Promise<boolean> {
        const path = this.#lockPath(name)
        return this.#exclusive(path, async () => {
            const held = await this.#heldLock(name)
            if (held === null || held.owner !== owner) return false
            await writeJson(path, { name, owner, expires: this.#now() + ttl } satisfies FileLock)
            return true
        })
    }

    releaseLock(name: string, owner: string): Promise<boolean> {
        const path = this.#lockPath(name)
        return this.#exclusive(path, async () => {
            const held = await this.#heldLock(name)
            if (held === null || held.owner !== owner) return false
            await rm(path, { force: true })
            return true
        })
    }

    async lockOwner(name: string): Promise<string | null> {
        return (await this.#heldLock(name))?.owner ?? null
    }

    async prune(): Promise<number> {
        const now = this.#now()
        let removed = 0
        for (const folder of ['data', 'locks']) {
            for (const path of await this.#records(folder)) {
                const expired = (record: Record<string, unknown> | null) => typeof record?.expires === 'number' && record.expires <= now
                if (await this.#removeIf(path, expired)) removed++
            }
        }
        return removed
    }
}
