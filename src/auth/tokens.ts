// Password reset tokens: random 32-byte values of which only the SHA-256 is kept, keyed by a hash of the email, for
// AUTH_RESET_EXPIRES. They live in the application's default cache store (`memory` when that is `null`), so a link
// works on every process that shares the store, and after a restart unless the store is kept in memory. A new token
// replaces the earlier one, and none is made within a minute of the last.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { Cache } from '../cache/index.ts'
import type { Clock } from '../support/index.ts'

/** How long after one reset link the next can be sent. */
const throttle = '1 minute'

function digest(text: string): string {
    return createHash('sha256').update(text).digest('hex')
}

interface Entry {
    readonly hash: string
    /** Epoch milliseconds, from the application's clock. */
    readonly createdAt: number
}

/** A new reset token: 32 random bytes, as URL-safe text. */
export function newResetToken(): string {
    return randomBytes(32).toString('base64url')
}

export class ResetTokens {
    readonly #clock: Clock
    readonly #cache: () => Cache

    /** `cache` is called on each use, so the store is chosen on first use. */
    constructor(options: { clock: Clock; cache: () => Cache }) {
        this.#clock = options.clock
        this.#cache = options.cache
    }

    #key(email: string): string {
        return `mimar:password-reset:${digest(email)}`
    }

    /**
     * Keeps `token` as the one reset token for `email`, replacing an earlier one. Returns false, keeping nothing, when a
     * token was made for the address less than a minute ago.
     */
    async store(email: string, token: string, lifetime: number): Promise<boolean> {
        const cache = this.#cache()
        if (!(await cache.add(`mimar:password-reset-sent:${digest(email)}`, true, throttle))) return false
        const entry: Entry = { hash: digest(token), createdAt: this.#clock.now().epochMilliseconds }
        await cache.put(this.#key(email), entry, `${lifetime}ms`)
        return true
    }

    /** Whether `token` is the current token for `email` and has not expired. */
    async check(email: string, token: string, lifetime: number): Promise<boolean> {
        const entry = await this.#cache().get<Entry>(this.#key(email))
        // The age is checked as well as the cache's expiry: a store such as Redis expires entries by its own clock.
        if (entry === null || typeof entry.hash !== 'string' || this.#clock.now().epochMilliseconds - entry.createdAt >= lifetime)
            return false
        const stored = Buffer.from(entry.hash)
        const given = Buffer.from(digest(token))
        // A hash of another length (a cache entry written by something else) does not match.
        return stored.length === given.length && timingSafeEqual(stored, given)
    }

    /** Forgets the token for `email`; true for the one caller that removed it, so a token is used once. */
    use(email: string): Promise<boolean> {
        return this.#cache().forget(this.#key(email))
    }
}
