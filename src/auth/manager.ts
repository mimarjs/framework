// The session guard as `withAuth()` set it up: the user model, the column users sign in with, the pages the
// framework redirects to, and the "remember me" cookie.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { Cache, MemoryCacheStore } from '../cache/index.ts'
import type { AuthConfig, SessionConfig } from '../config/index.ts'
import { MimarError } from '../errors/index.ts'
import { type Hasher, Password, type PasswordHash } from '../hash/index.ts'
import type { Handler } from '../http/index.ts'
import { describeModel, displayName, isModel, type RuntimeModel } from '../model/index.ts'
import { report } from '../scope/index.ts'
import type { Clock } from '../support/index.ts'
import { ResetTokens } from './tokens.ts'

/** The handlers the framework redirects to. */
export interface AuthPages {
    /** Where a guest goes when a page needs a signed-in user. */
    readonly login: Handler<any>
    /** Where a signed-in user goes from a guest-only page (the login form). */
    readonly home: Handler<any>
    /** Where `verified()` sends a user whose email address is not verified. */
    readonly verificationNotice?: Handler<any> | undefined
    /** Where `confirmPassword()` sends a user to type their password again. */
    readonly confirmPassword?: Handler<any> | undefined
}

/** The one session guard: which model signs in, and with which columns. */
export interface SessionGuard {
    readonly model: RuntimeModel
    /** The primary key's property: `id`. */
    readonly key: string
    /** The primary key's column: `id`. */
    readonly keyColumn: string
    /** The property users sign in with: `email`. */
    readonly username: string
    /** The `rememberToken` property's column, when the model has one: "remember me" works only then. */
    readonly rememberColumn: string | null
    /** Whether the model has `emailVerifiedAt`, which `verified()` reads. */
    readonly verifiable: boolean
    /** Whether the model has an `email` column, which password resets and verification use. */
    readonly hasEmail: boolean
}

/** What the password reset mail receives. */
export interface ResetPasswordMailData {
    /** The reset page, with the token and the address: built on APP_URL, never on the request's host. */
    readonly url: string
    readonly token: string
    readonly email: string
    /** The user's `name`, when the model has one. */
    readonly name: string | null
    /** How long the link works (AUTH_RESET_EXPIRES). */
    readonly minutes: number
}

/** What the email verification mail receives. */
export interface VerifyEmailMailData {
    /** The signed verification link, built on APP_URL. */
    readonly url: string
    readonly email: string
    readonly name: string | null
    /** How long the link works (AUTH_VERIFY_EXPIRES). */
    readonly minutes: number
}

/** Sends one of the auth mails to a user: the framework's mailable, or the one `auth.mail()` gave. */
export interface AuthMailer {
    (kind: 'reset', user: object, data: ResetPasswordMailData): Promise<void>
    (kind: 'verify', user: object, data: VerifyEmailMailData): Promise<void>
}

export interface AuthManagerOptions {
    readonly guard: SessionGuard | null
    readonly pages: AuthPages | null
    readonly config: AuthConfig
    readonly session: SessionConfig
    /** The application's clock, for reset tokens. */
    readonly clock: Clock
    /**
     * The cache that keeps reset tokens: the application passes its default store, or `memory` when that is `null`.
     * Without one, tokens are kept in this manager's memory.
     */
    readonly cache?: () => Cache
    /** APP_URL: links in mail are built on it, so a forged Host header cannot change where they point. */
    readonly appUrl: string
    /** Sends the reset and verification mails. */
    readonly mail: AuthMailer
}

export class AuthManager {
    readonly guard: SessionGuard | null
    readonly pages: AuthPages | null
    readonly config: AuthConfig
    readonly session: SessionConfig
    readonly appUrl: string
    readonly mail: AuthMailer
    /** The application's clock. */
    readonly clock: Clock
    /** The store reset tokens and two-factor steps are kept in: the default cache store, or this manager's memory. */
    readonly cache: () => Cache
    /** Password reset tokens. */
    readonly resetTokens: ResetTokens
    /** A hash of a random password per hasher, checked when no user matches, at the cost real hashes take. */
    readonly #dummy = new WeakMap<Hasher, Promise<PasswordHash>>()
    /** The users whose stored password was reported as unreadable: one entry per such account, which the table bounds. */
    readonly #unreadable = new Set<string>()

    constructor(options: AuthManagerOptions) {
        this.guard = options.guard
        this.pages = options.pages
        this.config = options.config
        this.session = options.session
        this.appUrl = options.appUrl
        this.mail = options.mail
        this.clock = options.clock
        let cache = options.cache
        if (cache === undefined) {
            const own = new Cache({
                name: 'memory',
                store: new MemoryCacheStore(options.clock),
                prefix: '',
                clock: options.clock,
                shared: false,
            })
            cache = () => own
        }
        this.cache = cache
        this.resetTokens = new ResetTokens({ clock: options.clock, cache })
    }

    /** The "remember me" cookie's name: the session cookie's, with `-remember`. */
    get rememberCookie(): string {
        return `${this.session.cookie}-remember`
    }

    requireGuard(helper: string): SessionGuard {
        if (this.guard !== null) return this.guard
        throw new MimarError(
            'E_AUTH_NOT_CONFIGURED',
            `${helper} needs the session guard. Set it up in bootstrap/app.ts: .withAuth((auth) => auth.session(User)).`,
        )
    }

    /**
     * A hash of a random password, made once with the current cost preset. `attempt()` checks against it when no user
     * matches, so an unknown email takes as long as a wrong password.
     */
    dummyHash(hasher: Hasher): Promise<PasswordHash> {
        let hash = this.#dummy.get(hasher)
        if (hash === undefined) {
            hash = hasher.make(new Password(randomBytes(16).toString('hex')))
            this.#dummy.set(hasher, hash)
        }
        return hash
    }

    /**
     * Reports, once per user, a stored password the hasher cannot read (empty, a placeholder, another algorithm's hash):
     * nobody can sign in to that account with a password until it gets a new one.
     */
    reportUnreadableHash(guard: SessionGuard, id: string | number, cause: unknown): void {
        const key = `${typeof id}:${id}`
        if (this.#unreadable.has(key)) return
        this.#unreadable.add(key)
        report(
            new MimarError(
                'E_INVALID_HASH',
                `${guard.model.name} ${id} cannot sign in with a password: its stored password is not an Argon2 hash (it is empty, a placeholder, or another algorithm's, such as an imported bcrypt hash). Signing in fails as for a wrong password. Give the account a new password: a password reset link, or auth.updatePassword().`,
                { cause, context: { user: id } },
            ),
        )
    }
}

/**
 * A short digest of a password hash, kept in the session and the "remember me" cookie: a new password ends both. A user
 * without a password (one who signed up through a social login provider) has the digest of an empty hash, so setting a
 * password ends their sessions too.
 */
export function passwordDigest(hash: unknown): string {
    return createHash('sha256')
        .update(typeof hash === 'string' ? hash : '')
        .digest('base64url')
        .slice(0, 22)
}

export function sameText(a: string, b: string): boolean {
    const left = Buffer.from(a)
    const right = Buffer.from(b)
    return left.length === right.length && timingSafeEqual(left, right)
}

/** A new "remember me" token: 60 random characters. */
export function newRememberToken(): string {
    return randomBytes(45).toString('base64url')
}

/** What the users table keeps of a "remember me" token: its SHA-256, in hex. The cookie holds the token itself. */
export function rememberTokenHash(token: string): string {
    return createHash('sha256').update(token).digest('hex')
}

export type GuardResult =
    | { readonly guard: SessionGuard; readonly problems: readonly string[] }
    | { readonly guard: null; readonly problems: readonly string[] }

/** The guard for `auth.session(User, { username })`, or the problems that stop it. */
export function sessionGuard(model: unknown, username = 'email'): GuardResult {
    if (!isModel(model)) {
        return { guard: null, problems: ['auth.session() takes the user model: auth.session(User).'] }
    }
    const name = displayName(model)
    let description: ReturnType<typeof describeModel>
    try {
        description = describeModel(model)
    } catch (error) {
        return { guard: null, problems: [`auth.session(${name}): ${(error as Error).message}`] }
    }
    const column = (property: string) => description.columns.find((item) => item.property === property)
    const problems: string[] = []
    if (column('password')?.type !== 'password') {
        problems.push(
            `auth.session(${name}): ${name} has no password column, so nobody can sign in. Declare it: password: column.password().`,
        )
    }
    if (column(username) === undefined) {
        problems.push(
            username === 'email'
                ? `auth.session(${name}): ${name} has no email column to sign in with. Declare it, or name another: auth.session(${name}, { username: 'username' }).`
                : `auth.session(${name}): ${name} has no "${username}" column to sign in with.`,
        )
    }
    if (problems.length > 0) return { guard: null, problems }
    return {
        guard: Object.freeze({
            model,
            key: description.primaryKey,
            keyColumn: column(description.primaryKey)?.column ?? description.primaryKey,
            username,
            rememberColumn: column('rememberToken')?.column ?? null,
            verifiable: column('emailVerifiedAt') !== undefined,
            hasEmail: column('email') !== undefined,
        }),
        problems: [],
    }
}
