// Where server-side sessions are kept. The `cookie` driver needs no store: the session travels in its cookie.
import { randomUUID } from 'node:crypto'
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { MimarError } from '../errors/index.ts'
import type { Clock } from '../support/index.ts'
import { type SessionData, sessionIdPattern } from './session.ts'

/** A place to keep sessions. Implement it to add a driver: `app.session().extend('name', (context) => new MyStore())`. */
export interface SessionStore {
    /** The session's values, or null when there is none or it has expired. */
    read(id: string): Promise<SessionData | null>
    write(id: string, data: SessionData, expiresAt: Temporal.Instant): Promise<void>
    destroy(id: string): Promise<void>
    /**
     * Runs `work` while no other process saves the same session. Optional: saves within one process are always
     * serialized. A store shared by several processes (files, a database, Redis) implements it.
     */
    lock?<R>(id: string, work: () => Promise<R>): Promise<R>
    /** Removes expired sessions; returns how many. */
    prune?(): Promise<number>
}

/** Sessions in this process's memory, for tests. They are lost on restart and not shared between processes. */
export class MemorySessionStore implements SessionStore {
    readonly #sessions = new Map<string, { json: string; expiresAt: Temporal.Instant }>()
    readonly #clock: Clock

    constructor(clock: Clock) {
        this.#clock = clock
    }

    async read(id: string): Promise<SessionData | null> {
        const record = this.#sessions.get(id)
        if (record === undefined) return null
        if (Temporal.Instant.compare(record.expiresAt, this.#clock.now()) <= 0) {
            this.#sessions.delete(id)
            return null
        }
        return JSON.parse(record.json) as SessionData
    }

    async write(id: string, data: SessionData, expiresAt: Temporal.Instant): Promise<void> {
        this.#sessions.set(id, { json: JSON.stringify(data), expiresAt })
    }

    async destroy(id: string): Promise<void> {
        this.#sessions.delete(id)
    }

    async prune(): Promise<number> {
        const now = this.#clock.now()
        let removed = 0
        for (const [id, record] of this.#sessions) {
            if (Temporal.Instant.compare(record.expiresAt, now) <= 0) {
                this.#sessions.delete(id)
                removed++
            }
        }
        return removed
    }
}

const lockTimeout = 10_000
const staleLock = 30_000

/**
 * Whether opening a lock file failed because another request holds it. On Windows a lock file that its holder is
 * deleting cannot be opened until the delete completes, and the open fails with EPERM (or EACCES) instead of EEXIST.
 */
function lockTaken(error: unknown): boolean {
    const code = (error as NodeJS.ErrnoException).code
    return code === 'EEXIST' || (process.platform === 'win32' && (code === 'EPERM' || code === 'EACCES'))
}

/**
 * Runs a file operation, again a few times on Windows while it fails with EPERM, EACCES or EBUSY: there a session file
 * that another request holds open to read refuses to be replaced, and one being replaced refuses to be read, for a moment.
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

/** One file per session in a folder (storage/framework/sessions). Saves from several processes are serialized with lock files. */
export class FileSessionStore implements SessionStore {
    readonly #directory: string
    readonly #clock: Clock

    constructor(directory: string, clock: Clock) {
        this.#directory = directory
        this.#clock = clock
    }

    #path(id: string): string {
        // Ids come from cookies: only the exact format is ever joined into a path.
        if (!sessionIdPattern.test(id)) throw new MimarError('E_INVALID_SESSION_ID', 'A session id is 40 characters from newSessionId().')
        return join(this.#directory, id)
    }

    async read(id: string): Promise<SessionData | null> {
        let text: string
        try {
            text = await retryOnWindows(() => readFile(this.#path(id), 'utf8'))
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
            throw error
        }
        let record: { expiresAt?: unknown; data?: unknown }
        try {
            record = JSON.parse(text)
        } catch {
            return null
        }
        if (typeof record.expiresAt !== 'number' || record.data === null || typeof record.data !== 'object') return null
        if (record.expiresAt <= this.#clock.now().epochMilliseconds) return null
        return record.data as SessionData
    }

    async write(id: string, data: SessionData, expiresAt: Temporal.Instant): Promise<void> {
        const path = this.#path(id)
        await mkdir(this.#directory, { recursive: true })
        // Written next to the target and renamed, so a reader never sees half a file.
        const temporary = `${path}.${randomUUID()}.tmp`
        await writeFile(temporary, JSON.stringify({ expiresAt: expiresAt.epochMilliseconds, data }), { mode: 0o600 })
        try {
            await retryOnWindows(() => rename(temporary, path))
        } catch (error) {
            await rm(temporary, { force: true })
            throw error
        }
    }

    async destroy(id: string): Promise<void> {
        await rm(this.#path(id), { force: true })
    }

    async lock<R>(id: string, work: () => Promise<R>): Promise<R> {
        const path = `${this.#path(id)}.lock`
        await mkdir(this.#directory, { recursive: true })
        const started = performance.now()
        for (;;) {
            try {
                const handle = await open(path, 'wx')
                await handle.close()
                break
            } catch (error) {
                if (!lockTaken(error)) throw error
                const age = await stat(path).then(
                    (info) => performance.timeOrigin + performance.now() - info.mtimeMs,
                    () => 0,
                )
                if (age > staleLock) await rm(path, { force: true })
                else if (performance.now() - started > lockTimeout) {
                    throw new MimarError(
                        'E_SESSION_LOCKED',
                        `The session could not be saved: another request held its lock for more than ${lockTimeout / 1000} seconds.`,
                    )
                } else await wait(5)
            }
        }
        try {
            return await work()
        } finally {
            await rm(path, { force: true })
        }
    }

    async prune(): Promise<number> {
        let names: string[]
        try {
            names = await readdir(this.#directory)
        } catch {
            return 0
        }
        let removed = 0
        for (const name of names) {
            if (!sessionIdPattern.test(name)) continue
            if ((await this.read(name)) === null) {
                await rm(join(this.#directory, name), { force: true })
                removed++
            }
        }
        return removed
    }
}
