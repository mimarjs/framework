// Sessions in a cache store, as the `redis` driver keeps them: one entry per session, which the store expires at the
// time the manager gives, and the cache's lock to serialize saves from several processes. The entry holds its expiry
// too, checked against the application's clock, since a store such as Redis expires entries by its own clock.
import { type Cache, LockTimeoutError } from '../cache/index.ts'
import { MimarError } from '../errors/index.ts'
import type { Clock } from '../support/index.ts'
import type { SessionData } from './session.ts'
import type { SessionStore } from './stores.ts'

/** How long a save waits for another process's save of the same session. */
const lockWait = '10s'

interface Entry {
    /** Epoch milliseconds, from the application's clock. */
    readonly expiresAt: number
    readonly data: SessionData
}

export class CacheSessionStore implements SessionStore {
    readonly #cache: () => Cache
    readonly #clock: Clock

    /** `cache` is called on each use, so its store is chosen on first use. */
    constructor(options: { cache: () => Cache; clock: Clock }) {
        this.#cache = options.cache
        this.#clock = options.clock
    }

    async read(id: string): Promise<SessionData | null> {
        const entry = await this.#cache().get<Entry>(id)
        if (entry === null || typeof entry !== 'object' || typeof entry.expiresAt !== 'number') return null
        if (entry.data === null || typeof entry.data !== 'object' || Array.isArray(entry.data)) return null
        return entry.expiresAt > this.#clock.now().epochMilliseconds ? entry.data : null
    }

    async write(id: string, data: SessionData, expiresAt: Temporal.Instant): Promise<void> {
        const ttl = expiresAt.epochMilliseconds - this.#clock.now().epochMilliseconds
        if (ttl <= 0) await this.#cache().forget(id)
        else await this.#cache().put(id, { expiresAt: expiresAt.epochMilliseconds, data } satisfies Entry, `${ttl}ms`)
    }

    async destroy(id: string): Promise<void> {
        await this.#cache().forget(id)
    }

    async lock<R>(id: string, work: () => Promise<R>): Promise<R> {
        try {
            return await this.#cache().lock(id, '30s').block(lockWait, work)
        } catch (error) {
            if (!(error instanceof LockTimeoutError)) throw error
            throw new MimarError(
                'E_SESSION_LOCKED',
                'The session could not be saved: another request held its lock for more than 10 seconds.',
            )
        }
    }
}
