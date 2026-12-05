// Password reset tokens: random 32-byte values of which only the SHA-256 is kept, keyed by a hash of the email, for
// AUTH_RESET_EXPIRES. A new token replaces the earlier one, and none is made within a minute of the last. They are kept
// in the application's memory until the cache arrives: a link works on the process that sent it, until it restarts.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { Clock } from '../support/index.ts'

/** How long after one reset link the next can be sent. */
const throttle = 60_000

function digest(text: string): string {
    return createHash('sha256').update(text).digest('hex')
}

interface Entry {
    readonly hash: string
    readonly createdAt: number
}

/** A new reset token: 32 random bytes, as URL-safe text. */
export function newResetToken(): string {
    return randomBytes(32).toString('base64url')
}

export class ResetTokens {
    readonly #clock: Clock
    readonly #entries = new Map<string, Entry>()

    constructor(clock: Clock) {
        this.#clock = clock
    }

    /**
     * Keeps `token` as the one reset token for `email`, replacing an earlier one. Returns false, keeping nothing, when a
     * token was made for the address less than a minute ago.
     */
    store(email: string, token: string, lifetime: number): boolean {
        const now = this.#clock.now().epochMilliseconds
        for (const [key, entry] of this.#entries) if (now - entry.createdAt >= lifetime) this.#entries.delete(key)
        const key = digest(email)
        const existing = this.#entries.get(key)
        if (existing !== undefined && now - existing.createdAt < throttle) return false
        this.#entries.set(key, { hash: digest(token), createdAt: now })
        return true
    }

    /** Whether `token` is the current token for `email` and has not expired. */
    check(email: string, token: string, lifetime: number): boolean {
        const entry = this.#entries.get(digest(email))
        const given = Buffer.from(digest(token))
        if (entry === undefined || this.#clock.now().epochMilliseconds - entry.createdAt >= lifetime) return false
        return timingSafeEqual(Buffer.from(entry.hash), given)
    }

    /** Forgets the token for `email`: it has been used. */
    delete(email: string): void {
        this.#entries.delete(digest(email))
    }
}
