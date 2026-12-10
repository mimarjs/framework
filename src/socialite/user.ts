// The user a provider signed in: who they are there, and the token to call its API as them.

/** What a provider says about a user: what an `oauth2()` provider's `user` function returns, and what `fake()` takes. */
export interface SocialUserData {
    /** The user's ID at the provider. It never changes, unlike the email address. */
    readonly id: string | number
    /** The username, such as a GitHub login. */
    readonly nickname?: string | null | undefined
    readonly name?: string | null | undefined
    readonly email?: string | null | undefined
    /** Whether the provider says the user owns `email`. Set it only from a field in which the provider says so. */
    readonly emailVerified?: boolean | undefined
    /** The URL of the user's picture. */
    readonly avatar?: string | null | undefined
    /** Everything the provider said about the user. */
    readonly raw?: Readonly<Record<string, unknown>> | undefined
}

/** The tokens a sign-in was given. */
export interface SocialToken {
    /** The access token, for calling the provider's API as the user. */
    readonly token: string
    readonly refreshToken?: string | null | undefined
    /** Seconds until `token` expires, when the provider says. */
    readonly expiresIn?: number | null | undefined
    /** The scopes the user granted. */
    readonly approvedScopes?: readonly string[] | undefined
}

/** A faked sign-in's user for `socialite.fake()`: the user's details, and optionally the tokens. */
export type FakeSocialUser = SocialUserData & Partial<SocialToken>

const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null)

/**
 * The user `socialite.driver('github').user()` returns. Look a returning user up by `provider` and `id`, which stay
 * the same when they change their address at the provider. `token` and `refreshToken` are left out of JSON, so a user
 * passed to a page or a log does not carry them.
 */
export class SocialUser {
    /** The provider the user signed in with: `github`, `google`… */
    readonly provider: string
    readonly id: string
    readonly nickname: string | null
    readonly name: string | null
    /** The email address, whether or not the provider verified it. Link accounts by `verifiedEmail()` only. */
    readonly email: string | null
    /** Whether the provider says the user owns `email`. */
    readonly emailVerified: boolean
    readonly avatar: string | null
    readonly token: string
    readonly refreshToken: string | null
    /** Seconds until `token` expires, when the provider says. */
    readonly expiresIn: number | null
    readonly approvedScopes: readonly string[]
    /** Everything the provider said about the user: the ID token's claims, or the profile its API returned. */
    readonly raw: Readonly<Record<string, unknown>>

    constructor(provider: string, data: SocialUserData, token: SocialToken) {
        this.provider = provider
        this.id = String(data.id)
        this.nickname = text(data.nickname)
        this.name = text(data.name)
        this.email = text(data.email)
        this.emailVerified = data.emailVerified === true && this.email !== null
        this.avatar = text(data.avatar)
        this.token = token.token
        this.refreshToken = text(token.refreshToken)
        this.expiresIn = typeof token.expiresIn === 'number' && Number.isFinite(token.expiresIn) ? token.expiresIn : null
        this.approvedScopes = Object.freeze([...(token.approvedScopes ?? [])])
        this.raw = Object.freeze({ ...(data.raw ?? {}) })
        Object.freeze(this)
    }

    /**
     * The email address when the provider verified it, else null. Link a sign-in to an existing account only by this: an
     * unverified address could be anyone's.
     */
    verifiedEmail(): string | null {
        return this.emailVerified ? this.email : null
    }

    toJSON(): Record<string, unknown> {
        const { token: _token, refreshToken: _refreshToken, ...rest } = this
        return { ...rest }
    }
}
