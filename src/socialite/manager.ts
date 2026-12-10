// Per application: the providers by name (the built-in ones and those added with `app.socialite().extend()`), their
// discovery documents, and the fakes of `socialite.fake()`.
import type { OAuthClientConfig, ServicesConfig } from '../config/index.ts'
import type { Frozen } from '../support/index.ts'
import { HttpError, MimarError } from '../errors/index.ts'
import { log } from '../log/index.ts'
import { now } from '../time/index.ts'
import { type Discovery, discover } from './flow.ts'
import {
    bitbucket,
    facebook,
    github,
    gitlab,
    google,
    linkedinOpenId,
    microsoft,
    providerSpec,
    SocialiteProvider,
    slackOpenId,
    type ProviderSpec,
    x,
} from './providers.ts'
import type { FakeSocialUser } from './user.ts'

/** What an `app.socialite().extend()` factory receives. */
export interface SocialiteProviderContext {
    /** The name the provider is registered under. */
    readonly name: string
    /** Its OAuth client, `config().services[name]`, or null when config/services.ts has none. */
    readonly config: Frozen<OAuthClientConfig> | null
}

/** Makes a provider: `app.socialite().extend('gitlab', () => socialite.oidc({ issuer: 'https://gitlab.com' }))`. */
export type SocialiteProviderFactory = (context: SocialiteProviderContext) => SocialiteProvider

export interface SocialiteManagerOptions {
    /** The providers added with `app.socialite().extend()`; one of a built-in provider's name replaces it. */
    readonly providers: ReadonlyMap<string, SocialiteProviderFactory>
    /** The services section: each provider's OAuth client. */
    readonly config: Frozen<ServicesConfig>
}

/** A provider ready for a sign-in. */
export interface ResolvedProvider {
    readonly name: string
    readonly label: string
    readonly spec: ProviderSpec
    readonly client: Frozen<OAuthClientConfig>
}

/** How long a discovery document is used before it is read again. */
const discoveryLifetimeMs = 60 * 60 * 1000

/** A provider name social login can look up: letters, digits, `-` and `_`. */
const providerName = /^[A-Za-z0-9][\w-]{0,63}$/

export class SocialiteManager {
    /** The providers that exist without `extend()`. */
    static readonly builtInProviders: readonly string[] = Object.freeze([
        'github',
        'google',
        'microsoft',
        'facebook',
        'x',
        'linkedin-openid',
        'gitlab',
        'bitbucket',
        'slack-openid',
    ])

    readonly #factories: ReadonlyMap<string, SocialiteProviderFactory>
    readonly #config: Frozen<ServicesConfig>
    readonly #providers = new Map<string, ProviderSpec>()
    readonly #discovered = new Map<string, { readonly document: Discovery; readonly until: number }>()
    readonly #fakes = new Map<string, FakeSocialUser | Error>()

    constructor(options: SocialiteManagerOptions) {
        this.#factories = options.providers
        this.#config = options.config
    }

    /** The OAuth client of `name` in the services section, or null. */
    #client(name: string): Frozen<OAuthClientConfig> | null {
        if (!Object.hasOwn(this.#config, name)) return null
        const client = this.#config[name]
        return typeof client === 'object' && client !== null ? client : null
    }

    #spec(name: string): ProviderSpec | null {
        const known = this.#providers.get(name)
        if (known !== undefined) return known
        const factory = this.#factories.get(name)
        let provider: unknown
        if (factory !== undefined) provider = factory(Object.freeze({ name, config: this.#client(name) }))
        else provider = this.#builtIn(name)
        if (provider === null) return null
        if (!(provider instanceof SocialiteProvider)) {
            throw new MimarError(
                'E_SOCIALITE_INVALID_PROVIDER',
                `The "${name}" social login provider's factory returned something that is not a provider. Return socialite.oauth2({ … }) or socialite.oidc({ … }).`,
            )
        }
        const spec = provider[providerSpec]
        this.#providers.set(name, spec)
        return spec
    }

    #builtIn(name: string): SocialiteProvider | null {
        switch (name) {
            case 'github':
                return github
            case 'google':
                return google
            case 'microsoft':
                return microsoft(this.#config.microsoft.tenant)
            case 'facebook':
                return facebook
            case 'x':
                return x
            case 'linkedin-openid':
                return linkedinOpenId
            case 'gitlab':
                return gitlab(this.#config.gitlab.host)
            case 'bitbucket':
                return bitbucket
            case 'slack-openid':
                return slackOpenId
            default:
                return null
        }
    }

    /**
     * The provider called `name`, ready for a sign-in. An unknown name, or a provider without a client ID, is a 404: the
     * name usually comes from the URL. A provider that is not set up also logs a warning that says what to set.
     */
    resolve(name: string): ResolvedProvider {
        const spec = typeof name === 'string' && providerName.test(name) ? this.#spec(name) : null
        if (spec === null) throw new HttpError(404, undefined, {}, 'E_SOCIALITE_UNKNOWN_PROVIDER')
        const label = spec.label ?? name
        const client = this.#client(name)
        if (client === null || typeof client.clientId !== 'string' || client.clientId === '') {
            const prefix = name.toUpperCase().replaceAll('-', '_')
            log.warning(
                `Sign-in with ${label} is not set up: set ${prefix}_CLIENT_ID and ${prefix}_CLIENT_SECRET, or services.${name} in config/services.ts.`,
            )
            throw new HttpError(404, undefined, {}, 'E_SOCIALITE_NOT_CONFIGURED')
        }
        return Object.freeze({ name, label, spec, client })
    }

    /** The discovery document of an OpenID Connect issuer, read again after an hour. */
    async discover(name: string, label: string, issuer: string): Promise<Discovery> {
        const cached = this.#discovered.get(issuer)
        const at = now().epochMilliseconds
        if (cached !== undefined && cached.until > at) return cached.document
        const document = await discover(name, label, issuer)
        this.#discovered.set(issuer, { document, until: at + discoveryLifetimeMs })
        return document
    }

    /** Fakes sign-ins with `name`: `user()` returns this user, or throws this error. */
    fake(name: string, user: FakeSocialUser | Error): void {
        if (typeof name !== 'string' || !providerName.test(name)) {
            throw new MimarError(
                'E_SOCIALITE_INVALID_PROVIDER',
                `socialite.fake() takes a provider's name, such as 'github', not ${JSON.stringify(name)}.`,
            )
        }
        if (
            !(user instanceof Error) &&
            (typeof user !== 'object' || user === null || (typeof user.id !== 'string' && typeof user.id !== 'number'))
        ) {
            throw new MimarError(
                'E_SOCIALITE_INVALID_FAKE',
                "socialite.fake() takes the user the sign-in returns, with at least an id: socialite.fake('github', { id: '1', email: 'ada@example.com' }), or the error it throws.",
            )
        }
        this.#fakes.set(name, user)
    }

    /** The fake of `name`, when a test made one. */
    faked(name: string): FakeSocialUser | Error | undefined {
        return this.#fakes.get(name)
    }
}
