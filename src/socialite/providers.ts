// How each provider signs users in: its endpoints, the scopes it asks for, and how its answer becomes a user. GitHub,
// Google, Microsoft, Facebook, X, LinkedIn, GitLab, Bitbucket and Slack are built in; `socialite.oauth2()` and
// `socialite.oidc()` describe any other.
import { createHmac } from 'node:crypto'
import { config, type OAuthClientConfig } from '../config/index.ts'
import type { Frozen } from '../support/index.ts'
import { MimarError } from '../errors/index.ts'
import { ProviderError } from './errors.ts'
import { absoluteUrl, type Discovery, getJson, getObject, type IssuedTokens, isObject } from './flow.ts'
import type { SocialUserData } from './user.ts'

/** Where a provider's sign-in happens. */
export interface Endpoints {
    /** Where the user approves the application. It may carry query parameters of its own (a tenant). */
    readonly authorize: string
    /** Where the callback's code is traded for tokens. */
    readonly token: string
}

/** What a provider's description is given while a sign-in runs. */
export interface ProviderContext {
    /** The name the provider is registered under: `github`. */
    readonly name: string
    readonly client: Frozen<OAuthClientConfig>
    /** An OpenID Connect provider's discovery document, read once an hour per issuer. */
    discover(issuer: string): Promise<Discovery>
}

/** How one provider signs users in. */
export interface ProviderSpec {
    /** The provider's name for people, in messages: `GitHub`. */
    readonly label: string | null
    /** Asked for on every sign-in. */
    readonly scopes: readonly string[]
    /** OpenID Connect: the sign-in sends a nonce, and the ID token is checked. */
    readonly openId: boolean
    /** Whether the sign-in sends a PKCE challenge, and the exchange its verifier. */
    readonly pkce: boolean
    /** Whether the exchange authenticates with a Basic header instead of the secret in the form. */
    readonly basicAuth: boolean
    endpoints(context: ProviderContext): Promise<Endpoints>
    /** The issuers an ID token with these claims may come from. */
    issuers(claims: Readonly<Record<string, unknown>>, context: ProviderContext): Promise<readonly string[]>
    /** The user, from the tokens and, for OpenID Connect, the ID token's checked claims. */
    user(issued: IssuedTokens, claims: Readonly<Record<string, unknown>> | null, context: ProviderContext): Promise<SocialUserData>
}

export const providerSpec = Symbol('providerSpec')

/**
 * How a provider signs users in. Made by `socialite.oauth2()` or `socialite.oidc()`; an `app.socialite().extend()`
 * factory returns one. The state, PKCE and nonce checks are the framework's, whatever the provider.
 */
export class SocialiteProvider {
    readonly #spec: ProviderSpec

    constructor(spec: ProviderSpec) {
        this.#spec = spec
    }

    get [providerSpec](): ProviderSpec {
        return this.#spec
    }
}

const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null)

/** OpenID Connect's `email_verified`, which some providers send as a string. */
const verified = (value: unknown): boolean => value === true || value === 'true'

/** The standard OpenID Connect claims as a user. */
function standardUser(claims: Readonly<Record<string, unknown>>): SocialUserData {
    return {
        id: text(claims.sub) ?? '',
        nickname: text(claims.preferred_username) ?? text(claims.nickname),
        name: text(claims.name),
        email: text(claims.email),
        emailVerified: verified(claims.email_verified),
        avatar: text(claims.picture),
        raw: claims,
    }
}

function scopeList(scopes: readonly string[] | undefined, fallback: readonly string[], helper: string): readonly string[] {
    const list = scopes ?? fallback
    if (!Array.isArray(list) || list.some((scope) => typeof scope !== 'string' || scope.trim() === '' || /\s/.test(scope))) {
        throw new MimarError(
            'E_SOCIALITE_INVALID_SCOPE',
            `${helper} takes its scopes as a list of names without spaces: ['openid', 'email'].`,
        )
    }
    return Object.freeze([...list])
}

/** Options of `socialite.oauth2()`. */
export interface OAuth2ProviderOptions {
    /** Where the provider asks the user to approve the application. It may carry query parameters of its own. */
    readonly authorizeUrl: string
    /** Where the callback's code is traded for tokens. */
    readonly tokenUrl: string
    /** Asked for on every sign-in. */
    readonly scopes?: readonly string[]
    /** The provider's name for people, in messages: `Discord`. Default: the name it is registered under. */
    readonly label?: string
    /**
     * Whether to send a PKCE challenge (S256). Default true. Set false only for a provider that refuses PKCE: the state
     * still ties the callback to the browser, but a code stolen from a callback URL could be used in another sign-in.
     */
    readonly pkce?: boolean
    /** Whether the token exchange sends the client ID and secret in an `Authorization: Basic` header. Default false. */
    readonly basicAuth?: boolean
    /**
     * Reads the user from the provider's API with the access token. Set `emailVerified` only from a field in which the
     * provider says the user owns the address.
     */
    readonly user: (token: string) => Promise<SocialUserData>
}

/** An OAuth 2.0 provider: one that is not OpenID Connect, whose user comes from its own API. */
export function oauth2Provider(options: OAuth2ProviderOptions): SocialiteProvider {
    const authorize = absoluteUrl(options?.authorizeUrl, 'The authorizeUrl of socialite.oauth2()').href
    const token = absoluteUrl(options.tokenUrl, 'The tokenUrl of socialite.oauth2()').href
    if (typeof options.user !== 'function') {
        throw new MimarError(
            'E_SOCIALITE_INVALID_PROVIDER',
            "socialite.oauth2() needs a user function that reads the user with the access token: user: (token) => http.withToken(token).get('https://…/me').",
        )
    }
    for (const option of ['pkce', 'basicAuth'] as const) {
        if (options[option] !== undefined && typeof options[option] !== 'boolean') {
            throw new MimarError('E_SOCIALITE_INVALID_PROVIDER', `The ${option} option of socialite.oauth2() is true or false.`)
        }
    }
    const read = options.user
    return new SocialiteProvider({
        label: options.label ?? null,
        scopes: scopeList(options.scopes, [], 'socialite.oauth2()'),
        openId: false,
        pkce: options.pkce ?? true,
        basicAuth: options.basicAuth ?? false,
        endpoints: async () => ({ authorize, token }),
        issuers: async () => [],
        user: (issued) => read(issued.accessToken),
    })
}

/** Options of `socialite.oidc()`. */
export interface OidcProviderOptions {
    /** The issuer, exactly as the provider writes it: `https://gitlab.com`. Its discovery document names the endpoints. */
    readonly issuer: string
    /** Asked for on every sign-in. Default `openid`, `profile` and `email`. */
    readonly scopes?: readonly string[]
    /** The provider's name for people, in messages: `GitLab`. Default: the name it is registered under. */
    readonly label?: string
}

/**
 * An OpenID Connect provider (GitLab, Okta, Keycloak, Auth0…), set up from its discovery document. The user comes from
 * the ID token's claims, joined by the user info endpoint's when the provider has one.
 */
export function oidcProvider(options: OidcProviderOptions): SocialiteProvider {
    absoluteUrl(options?.issuer, 'The issuer of socialite.oidc()')
    const issuer = options.issuer
    return new SocialiteProvider({
        label: options.label ?? null,
        scopes: scopeList(options.scopes, ['openid', 'profile', 'email'], 'socialite.oidc()'),
        openId: true,
        pkce: true,
        basicAuth: false,
        endpoints: async (context) => {
            const found = await context.discover(issuer)
            return { authorize: found.authorize, token: found.token }
        },
        issuers: async () => [issuer],
        user: async (issued, claims, context) => {
            const found = await context.discover(issuer)
            const label = options.label ?? context.name
            if (found.userInfo === null) return standardUser(claims ?? {})
            const info = await getObject(context.name, label, 'user info endpoint', found.userInfo, issued.accessToken)
            // OpenID Connect Core 5.3.4: user info for another subject than the ID token's is not this user's.
            if (info.sub !== claims?.sub) {
                throw new ProviderError(context.name, `${label}'s user info is for another subject than its ID token.`)
            }
            return standardUser({ ...claims, ...info })
        },
    })
}

/** GitHub: OAuth 2.0, with the user from its API and the verified address from its emails API. */
export const github = new SocialiteProvider({
    label: 'GitHub',
    scopes: ['user:email'],
    openId: false,
    pkce: true,
    basicAuth: false,
    endpoints: async () => ({
        authorize: 'https://github.com/login/oauth/authorize',
        token: 'https://github.com/login/oauth/access_token',
    }),
    issuers: async () => [],
    user: async (issued, _claims, context) => {
        // GitHub refuses API requests without a User-Agent.
        const headers = { accept: 'application/vnd.github+json', 'user-agent': config().app.name || 'Mimar' }
        const profile = await getObject(context.name, 'GitHub', 'user API', 'https://api.github.com/user', issued.accessToken, headers)
        const id = typeof profile.id === 'number' || typeof profile.id === 'string' ? String(profile.id) : ''
        const user = {
            id,
            nickname: text(profile.login),
            name: text(profile.name),
            email: text(profile.email),
            emailVerified: false,
            avatar: text(profile.avatar_url),
            raw: profile,
        }
        // Only the emails API says whether GitHub verified an address; without the scope, the address stays unverified.
        let emails: unknown = null
        try {
            emails = await getJson(context.name, 'GitHub', 'emails API', 'https://api.github.com/user/emails', issued.accessToken, headers)
        } catch (error) {
            if (!(error instanceof ProviderError)) throw error
        }
        const primary = Array.isArray(emails)
            ? (emails as unknown[]).find(
                  (entry): entry is Record<string, unknown> => (entry as { primary?: unknown } | null)?.primary === true,
              )
            : undefined
        if (primary !== undefined && text(primary.email) !== null) {
            return { ...user, email: text(primary.email), emailVerified: primary.verified === true }
        }
        return user
    },
})

/** Google: OpenID Connect, with the user from the ID token. */
export const google = new SocialiteProvider({
    label: 'Google',
    scopes: ['openid', 'profile', 'email'],
    openId: true,
    pkce: true,
    basicAuth: false,
    endpoints: async () => ({ authorize: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token' }),
    issuers: async () => ['https://accounts.google.com', 'accounts.google.com'],
    user: async (_issued, claims) => ({ ...standardUser(claims ?? {}), nickname: null }),
})

/** The tenant of personal Microsoft accounts, whose addresses Microsoft verifies. */
const microsoftConsumers = '9188040d-6c67-4c5b-b112-36a304b66dad'

/** A tenant ID, as opposed to `common`, `organizations`, `consumers` or a tenant's domain name. */
const tenantId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Microsoft work, school and personal accounts: OpenID Connect, with the user from the ID token. */
export function microsoft(tenant: string): SocialiteProvider {
    const base = `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0`
    return new SocialiteProvider({
        label: 'Microsoft',
        scopes: ['openid', 'profile', 'email'],
        openId: true,
        pkce: true,
        basicAuth: false,
        endpoints: async () => ({ authorize: `${base}/authorize`, token: `${base}/token` }),
        issuers: async (claims) => {
            const tid = text(claims.tid)
            // An application set up for one tenant by its ID takes that tenant's tokens only.
            if (tid === null || (tenantId.test(tenant) && tid.toLowerCase() !== tenant.toLowerCase())) return []
            return [`https://login.microsoftonline.com/${tid}/v2.0`]
        },
        user: async (_issued, claims) => {
            const values = claims ?? {}
            // A work or school account's address is verified only when the token says so with the xms_edov claim.
            const edov = values.xms_edov === true || values.xms_edov === 'true' || values.xms_edov === '1'
            return {
                id: text(values.oid) ?? '',
                nickname: null,
                name: text(values.name),
                email: text(values.email),
                emailVerified: values.tid === microsoftConsumers || edov,
                avatar: null,
                raw: values,
            }
        },
    })
}

/** The Graph API version Facebook's sign-in uses. */
const graph = 'https://graph.facebook.com/v27.0'

/**
 * Facebook: OAuth 2.0, with the user from the Graph API. Its standard sign-in has no PKCE (Meta documents PKCE only for
 * an OpenID Connect flow it calls a test), so the state alone ties the callback to the browser. The Graph API does not
 * say whether the user's address is verified, so it never is.
 */
export const facebook = new SocialiteProvider({
    label: 'Facebook',
    scopes: ['email'],
    openId: false,
    pkce: false,
    basicAuth: false,
    endpoints: async () => ({ authorize: 'https://www.facebook.com/v27.0/dialog/oauth', token: `${graph}/oauth/access_token` }),
    issuers: async () => [],
    user: async (issued, _claims, context) => {
        const me = new URL(`${graph}/me`)
        me.searchParams.set('fields', 'id,name,email')
        // Proves the token is used by this application, which an app set to "Require App Secret" needs.
        const secret = context.client.clientSecret
        if (secret !== null && secret !== '') {
            me.searchParams.set('appsecret_proof', createHmac('sha256', secret).update(issued.accessToken).digest('hex'))
        }
        const profile = await getObject(context.name, 'Facebook', 'Graph API', me.href, issued.accessToken)
        const id = typeof profile.id === 'string' || typeof profile.id === 'number' ? String(profile.id) : ''
        return {
            id,
            nickname: null,
            name: text(profile.name),
            email: text(profile.email),
            emailVerified: false,
            avatar: id === '' ? null : `${graph}/${encodeURIComponent(id)}/picture?type=large`,
            raw: profile,
        }
    },
})

/** GitLab, on gitlab.com or a self-managed instance: OpenID Connect, set up from the instance's discovery document. */
export function gitlab(host: string): SocialiteProvider {
    const issuer = absoluteUrl(host, 'The GitLab host (GITLAB_HOST)').href.replace(/\/+$/, '')
    return oidcProvider({ issuer, label: 'GitLab' })
}

/**
 * LinkedIn's sign-in with OpenID Connect scopes. The user comes from its user info endpoint. LinkedIn documents neither
 * PKCE nor a nonce for it, so the state alone ties the callback to the browser.
 */
export const linkedinOpenId = new SocialiteProvider({
    label: 'LinkedIn',
    scopes: ['openid', 'profile', 'email'],
    openId: false,
    pkce: false,
    basicAuth: false,
    endpoints: async () => ({
        authorize: 'https://www.linkedin.com/oauth/v2/authorization',
        token: 'https://www.linkedin.com/oauth/v2/accessToken',
    }),
    issuers: async () => [],
    user: async (issued, _claims, context) => {
        const info = await getObject(
            context.name,
            'LinkedIn',
            'user info endpoint',
            'https://api.linkedin.com/v2/userinfo',
            issued.accessToken,
        )
        return { ...standardUser(info), nickname: null }
    },
})

/** Slack's sign-in: OpenID Connect, with the user from the ID token. */
export const slackOpenId = new SocialiteProvider({
    label: 'Slack',
    scopes: ['openid', 'profile', 'email'],
    openId: true,
    pkce: true,
    basicAuth: false,
    endpoints: async () => ({
        authorize: 'https://slack.com/openid/connect/authorize',
        token: 'https://slack.com/api/openid.connect.token',
    }),
    issuers: async () => ['https://slack.com'],
    user: async (_issued, claims) => {
        const values = claims ?? {}
        return { ...standardUser(values), nickname: null, avatar: text(values['https://slack.com/user_image_512']) ?? text(values.picture) }
    },
})

/**
 * Bitbucket Cloud: OAuth 2.0, with the user from its API and the address from its emails API. Its token endpoint takes
 * the client in a Basic header, and it documents no PKCE.
 */
export const bitbucket = new SocialiteProvider({
    label: 'Bitbucket',
    scopes: ['email'],
    openId: false,
    pkce: false,
    basicAuth: true,
    endpoints: async () => ({
        authorize: 'https://bitbucket.org/site/oauth2/authorize',
        token: 'https://bitbucket.org/site/oauth2/access_token',
    }),
    issuers: async () => [],
    user: async (issued, _claims, context) => {
        const profile = await getObject(context.name, 'Bitbucket', 'user API', 'https://api.bitbucket.org/2.0/user', issued.accessToken)
        const links = isObject(profile.links) && isObject(profile.links.avatar) ? profile.links.avatar : {}
        const user = {
            id: text(profile.uuid) ?? '',
            nickname: text(profile.username) ?? text(profile.nickname),
            name: text(profile.display_name),
            email: null,
            emailVerified: false,
            avatar: text(links.href),
            raw: profile,
        }
        // Without the email scope, the emails API refuses and the user has no address.
        let emails: Record<string, unknown> = {}
        try {
            emails = await getObject(
                context.name,
                'Bitbucket',
                'emails API',
                'https://api.bitbucket.org/2.0/user/emails',
                issued.accessToken,
            )
        } catch (error) {
            if (!(error instanceof ProviderError)) throw error
        }
        const values: unknown[] = Array.isArray(emails.values) ? emails.values : []
        const primary = values.find((entry): entry is Record<string, unknown> => isObject(entry) && entry.is_primary === true)
        const address = text(primary?.email)
        return address === null ? user : { ...user, email: address, emailVerified: primary?.is_confirmed === true }
    },
})

/**
 * X: OAuth 2.0 with PKCE, with the user from its API. Its token endpoint takes the client in a Basic header. The address
 * comes only with the `users.email` scope, as X's confirmed address.
 */
export const x = new SocialiteProvider({
    label: 'X',
    scopes: ['users.read', 'tweet.read'],
    openId: false,
    pkce: true,
    basicAuth: true,
    endpoints: async () => ({ authorize: 'https://x.com/i/oauth2/authorize', token: 'https://api.x.com/2/oauth2/token' }),
    issuers: async () => [],
    user: async (issued, _claims, context) => {
        const me = new URL('https://api.x.com/2/users/me')
        const email = issued.scopes.includes('users.email')
        me.searchParams.set('user.fields', email ? 'profile_image_url,confirmed_email' : 'profile_image_url')
        const answer = await getObject(context.name, 'X', 'user API', me.href, issued.accessToken)
        const data = isObject(answer.data) ? answer.data : {}
        const confirmed = text(data.confirmed_email)
        return {
            id: text(data.id) ?? '',
            nickname: text(data.username),
            name: text(data.name),
            email: confirmed,
            emailVerified: confirmed !== null,
            avatar: text(data.profile_image_url),
            raw: data,
        }
    },
})
