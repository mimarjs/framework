// `socialite`: sign users in with GitHub, Google, Microsoft or another OAuth provider, as Laravel Socialite does.
// `socialite.driver('github').redirect()` sends the user to the provider; on the callback, `.user()` checks the answer
// belongs to a sign-in this session started (state, PKCE and, with OpenID Connect, the nonce), trades the code for
// tokens and returns the user.
import { createHash, randomBytes } from 'node:crypto'
import { config } from '../config/index.ts'
import { MimarError } from '../errors/index.ts'
import { currentRequest, type HttpRequest, type HttpResponse } from '../http/index.ts'
import { inertia } from '../inertia/index.ts'
import { currentApplication } from '../scope/index.ts'
import { type Session, sessionSlot } from '../session/index.ts'
import { AccessDeniedError, InvalidStateError, ProviderError } from './errors.ts'
import { checkIdToken, exchange, sameSecret } from './flow.ts'
import { SocialiteManager, type ResolvedProvider } from './manager.ts'
import {
    type OAuth2ProviderOptions,
    type OidcProviderOptions,
    oauth2Provider,
    oidcProvider,
    type ProviderContext,
    type SocialiteProvider,
} from './providers.ts'
import { type FakeSocialUser, SocialUser } from './user.ts'

/** The built-in providers' names, and any other a provider added. */
export type SocialiteProviderName =
    | 'github'
    | 'google'
    | 'microsoft'
    | 'facebook'
    | 'x'
    | 'linkedin-openid'
    | 'gitlab'
    | 'bitbucket'
    | 'slack-openid'
    | (string & {})

/** The query parameters social login sets itself, which `with()` may not. */
const reserved = ['client_id', 'redirect_uri', 'response_type', 'scope', 'state', 'code_challenge', 'code_challenge_method', 'nonce']

/** What the session keeps of a sign-in between the redirect and the callback. */
interface PendingLogin {
    readonly state: string
    readonly verifier: string
    readonly nonce: string | null
    readonly redirect: string
}

interface DriverState {
    readonly stateless: boolean
    /** The scopes asked for in place of the provider's, from `setScopes()`; null keeps the provider's. */
    readonly replaced: readonly string[] | null
    /** Scopes added to them with `scopes()`. */
    readonly added: readonly string[]
    readonly parameters: Readonly<Record<string, string>>
    readonly redirectUrl: string | null
}

const initial: DriverState = Object.freeze({
    stateless: false,
    replaced: null,
    added: [],
    parameters: Object.freeze({}),
    redirectUrl: null,
})

function manager(helper: string): SocialiteManager {
    return currentApplication(helper).resolve(SocialiteManager)
}

/** A random value of 32 bytes, URL-safe: 43 characters, as PKCE's verifier needs at least. */
const secret = (): string => randomBytes(32).toString('base64url')

const sessionKey = (name: string): string => `_socialite.${name}`

function isPendingLogin(value: unknown): value is PendingLogin {
    const login = value as Partial<PendingLogin> | null
    return (
        typeof login === 'object' &&
        login !== null &&
        typeof login.state === 'string' &&
        typeof login.verifier === 'string' &&
        typeof login.redirect === 'string' &&
        (login.nonce === null || typeof login.nonce === 'string')
    )
}

function scopeNames(scopes: string | readonly string[], helper: string): readonly string[] {
    const list = typeof scopes === 'string' ? [scopes] : scopes
    if (!Array.isArray(list) || list.some((scope) => typeof scope !== 'string' || scope.trim() === '' || /\s/.test(scope))) {
        throw new MimarError(
            'E_SOCIALITE_INVALID_SCOPE',
            `${helper} takes a scope or a list of scopes, each a name without spaces: ['repo', 'gist'].`,
        )
    }
    return list
}

/**
 * The callback URL: the configured one, or `/auth/<provider>/callback`. A path is on the current request's site; a full
 * URL must be on that site or on APP_URL's, so the provider never sends a sign-in's code to another site.
 */
function callbackUrl(name: string, given: string | null, request: HttpRequest<unknown>): string {
    const path = given ?? `/auth/${encodeURIComponent(name)}/callback`
    const target = URL.parse(path, request.url.origin)
    const appOrigin = URL.parse(config().app.url)?.origin
    const onSite = target !== null && (target.origin === request.url.origin || target.origin === appOrigin)
    if (target === null || (target.protocol !== 'http:' && target.protocol !== 'https:') || !onSite) {
        throw new MimarError(
            'E_SOCIALITE_REDIRECT_OFF_SITE',
            `The ${name} callback URL ${JSON.stringify(path.slice(0, 100))} is not on this site, so the provider would send the sign-in to another one. Use a path, such as /auth/${name}/callback, or a full URL on APP_URL's host.`,
        )
    }
    target.hash = ''
    return target.href
}

function requireSession(name: string, helper: string): Session {
    const session = sessionSlot.get()
    if (session !== undefined) return session
    throw new MimarError(
        'E_SOCIALITE_NO_SESSION',
        `socialite.driver('${name}').${helper} keeps the sign-in's state in the session, and this route has none. Put the route in routes/web.ts; a route without a session may call stateless(), which gives that check up.`,
    )
}

/**
 * One provider's sign-in: `socialite.driver('github')`. Each modifier returns a new driver, so a configured driver can
 * be kept and used again.
 */
export class SocialiteDriver {
    /** The provider's name: `github`. */
    readonly name: string
    readonly #provider: ResolvedProvider | null
    readonly #state: DriverState

    constructor(name: string, provider: ResolvedProvider | null, state: DriverState = initial) {
        this.name = name
        this.#provider = provider
        this.#state = state
    }

    #with(changes: Partial<DriverState>): SocialiteDriver {
        return new SocialiteDriver(this.name, this.#provider, Object.freeze({ ...this.#state, ...changes }))
    }

    /**
     * Keeps nothing in the session: no state, PKCE or nonce is checked. For a route without a session (an API that
     * signs in a mobile app), and only there: without the state check, someone could sign a visitor in as themselves.
     */
    stateless(): SocialiteDriver {
        return this.#with({ stateless: true })
    }

    /** Asks for these scopes as well as the provider's: `.scopes(['repo'])`. */
    scopes(scopes: string | readonly string[]): SocialiteDriver {
        const added = scopeNames(scopes, 'scopes()')
        return this.#with({ added: Object.freeze([...new Set([...this.#state.added, ...added])]) })
    }

    /** Asks for these scopes in place of the provider's. */
    setScopes(scopes: string | readonly string[]): SocialiteDriver {
        return this.#with({ replaced: Object.freeze([...new Set(scopeNames(scopes, 'setScopes()'))]), added: Object.freeze([]) })
    }

    /** Adds parameters to the provider's authorization URL: `.with({ prompt: 'select_account' })`. */
    with(parameters: Readonly<Record<string, string>>): SocialiteDriver {
        const added: Record<string, string> = {}
        for (const [key, value] of Object.entries(parameters ?? {})) {
            if (reserved.includes(key.toLowerCase())) {
                throw new MimarError(
                    'E_SOCIALITE_RESERVED_PARAMETER',
                    `with() cannot set "${key}": social login sets it itself. Ask for scopes with scopes(), and set the callback with redirectUrl().`,
                )
            }
            if (typeof value !== 'string') {
                throw new MimarError('E_SOCIALITE_INVALID_PARAMETER', `with() takes text values; "${key}" is ${typeof value}.`)
            }
            added[key] = value
        }
        return this.#with({ parameters: Object.freeze({ ...this.#state.parameters, ...added }) })
    }

    /** The callback URL for this sign-in, in place of the configured one: a path, or a full URL on this site. */
    redirectUrl(url: string): SocialiteDriver {
        if (typeof url !== 'string' || url === '') {
            throw new MimarError(
                'E_SOCIALITE_REDIRECT_OFF_SITE',
                'redirectUrl() takes a path, such as /auth/github/callback, or a full URL on this site.',
            )
        }
        return this.#with({ redirectUrl: url })
    }

    #resolved(): ResolvedProvider {
        // A driver made while the provider was faked has none; the fake has gone, so resolve it now.
        return this.#provider ?? manager(`socialite.driver('${this.name}')`).resolve(this.name)
    }

    #context(provider: ResolvedProvider): ProviderContext {
        const socialite = manager(`socialite.driver('${this.name}')`)
        return Object.freeze({
            name: this.name,
            client: provider.client,
            discover: (issuer: string) => socialite.discover(this.name, provider.label, issuer),
        })
    }

    /**
     * Sends the user to the provider to sign in. The sign-in's state, PKCE verifier and nonce stay in the session for
     * `user()` to check. An Inertia visit gets a full page visit to the provider.
     */
    async redirect(): Promise<HttpResponse<null>> {
        if (manager('redirect()').faked(this.name) !== undefined) {
            return inertia.location(`https://socialite.fake/${encodeURIComponent(this.name)}/authorize`)
        }
        const provider = this.#resolved()
        const request = currentRequest(`socialite.driver('${this.name}').redirect()`)
        const { spec, client } = provider
        const session = this.#state.stateless ? null : requireSession(this.name, 'redirect()')
        const endpoints = await spec.endpoints(this.#context(provider))
        const redirect = callbackUrl(this.name, this.#state.redirectUrl ?? client.redirect, request)
        const target = URL.parse(endpoints.authorize)
        if (target === null) throw new ProviderError(this.name, `${provider.label}'s authorization URL is not a URL.`)
        for (const [key, value] of Object.entries(this.#state.parameters)) target.searchParams.set(key, value)
        const scopes = [...new Set([...(this.#state.replaced ?? spec.scopes), ...this.#state.added])]
        target.searchParams.set('client_id', client.clientId!)
        target.searchParams.set('redirect_uri', redirect)
        target.searchParams.set('response_type', 'code')
        if (scopes.length > 0) target.searchParams.set('scope', scopes.join(' '))
        if (session !== null) {
            const login: PendingLogin = { state: secret(), verifier: secret(), nonce: spec.openId ? secret() : null, redirect }
            target.searchParams.set('state', login.state)
            if (spec.pkce) {
                target.searchParams.set('code_challenge', createHash('sha256').update(login.verifier).digest('base64url'))
                target.searchParams.set('code_challenge_method', 'S256')
            }
            if (login.nonce !== null) target.searchParams.set('nonce', login.nonce)
            session.put(sessionKey(this.name), { ...login })
        }
        return inertia.location(target.href)
    }

    /**
     * The user who signed in, on the callback route. Checks that the callback belongs to the sign-in this session
     * started (and uses that up, so a callback works once), trades the code for tokens, and reads the user.
     *
     * Throws `InvalidStateError` (403) for a callback this session did not start, `AccessDeniedError` (403) when the
     * user declined, and `ProviderError` (502, reported) when the provider fails or its answer does not check out.
     */
    async user(): Promise<SocialUser> {
        const fake = manager('user()').faked(this.name)
        if (fake !== undefined) {
            if (fake instanceof Error) throw fake
            return new SocialUser(this.name, fake, { ...fake, token: fake.token ?? 'fake-token' })
        }
        const provider = this.#resolved()
        const request = currentRequest(`socialite.driver('${this.name}').user()`)
        const query = request.url.searchParams
        let login: PendingLogin | null = null
        if (!this.#state.stateless) {
            const session = requireSession(this.name, 'user()')
            const pending = session.get(sessionKey(this.name))
            const state = query.get('state')
            if (!isPendingLogin(pending) || state === null || !sameSecret(state, pending.state)) throw new InvalidStateError()
            session.forget(sessionKey(this.name))
            login = pending
        }
        const error = query.get('error')
        if (error !== null) {
            if (error === 'access_denied') throw new AccessDeniedError(this.name)
            const description = query.get('error_description')
            const reason = `${error}${description ? `: ${description}` : ''}`.replace(/\s+/g, ' ').slice(0, 200)
            throw new ProviderError(this.name, `${provider.label} sent the callback an error: ${reason}.`)
        }
        const code = query.get('code')
        if (code === null || code === '') throw new InvalidStateError()

        const { spec, client, label } = provider
        const context = this.#context(provider)
        const endpoints = await spec.endpoints(context)
        const form: Record<string, string> = {
            grant_type: 'authorization_code',
            code,
            // The URL the authorization request named: the provider refuses the exchange for any other.
            redirect_uri: login?.redirect ?? callbackUrl(this.name, this.#state.redirectUrl ?? client.redirect, request),
            client_id: client.clientId!,
        }
        const secret = client.clientSecret !== null && client.clientSecret !== '' ? client.clientSecret : null
        const basic = spec.basicAuth && secret !== null ? { id: client.clientId!, secret } : null
        if (secret !== null && basic === null) form.client_secret = secret
        if (login !== null && spec.pkce) form.code_verifier = login.verifier
        const issued = await exchange(this.name, label, endpoints.token, form, basic)

        let claims: Readonly<Record<string, unknown>> | null = null
        if (spec.openId) {
            claims = await checkIdToken(this.name, label, issued.idToken, {
                issuers: (found) => spec.issuers(found, context),
                clientId: client.clientId!,
                nonce: login?.nonce ?? null,
            })
        }
        let data: Awaited<ReturnType<typeof spec.user>>
        try {
            data = await spec.user(issued, claims, context)
        } catch (failure) {
            if (failure instanceof ProviderError) throw failure
            throw new ProviderError(this.name, `${label}'s user could not be read: ${(failure as Error)?.message ?? String(failure)}`, {
                cause: failure,
            })
        }
        if (
            data === null ||
            typeof data !== 'object' ||
            (typeof data.id !== 'string' && typeof data.id !== 'number') ||
            String(data.id) === ''
        ) {
            throw new ProviderError(this.name, `${label} did not say who the user is: the user has no id.`)
        }
        return new SocialUser(this.name, data, {
            token: issued.accessToken,
            refreshToken: issued.refreshToken,
            expiresIn: issued.expiresIn,
            approvedScopes: issued.scopes,
        })
    }
}

/** Social login, with Laravel Socialite's names: `socialite.driver('github').redirect()`, then `.user()`. */
export const socialite = Object.freeze({
    /**
     * A provider's sign-in: `github`, `google`, `microsoft`, `facebook`, `x`, `linkedin-openid`, `gitlab`, `bitbucket`, `slack-openid`, or one added with `app.socialite().extend()`. An unknown
     * name, or a provider without a client ID, is a 404, since the name usually comes from the URL.
     */
    driver(name: SocialiteProviderName): SocialiteDriver {
        const socialite = manager('socialite.driver()')
        return new SocialiteDriver(name, socialite.faked(name) === undefined ? socialite.resolve(name) : null)
    },
    /**
     * In a test: sign-ins with `name` skip the provider. `redirect()` goes to `https://socialite.fake/<name>/authorize`,
     * and `user()` returns this user without checking the session, or throws this error (`new AccessDeniedError('github')`).
     */
    fake(name: SocialiteProviderName, user: FakeSocialUser | Error): void {
        manager('socialite.fake()').fake(name, user)
    },
    /** An OAuth 2.0 provider, for `app.socialite().extend()`: its URLs, scopes, and how to read the user. */
    oauth2: (options: OAuth2ProviderOptions): SocialiteProvider => oauth2Provider(options),
    /** An OpenID Connect provider, for `app.socialite().extend()`, set up from its issuer's discovery document. */
    oidc: (options: OidcProviderOptions): SocialiteProvider => oidcProvider(options),
})
