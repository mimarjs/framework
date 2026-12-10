import { type OAuthClientConfig } from '../config/index.ts';
import type { Frozen } from '../support/index.ts';
import { type Discovery, type IssuedTokens } from './flow.ts';
import type { SocialUserData } from './user.ts';
/** Where a provider's sign-in happens. */
export interface Endpoints {
    /** Where the user approves the application. It may carry query parameters of its own (a tenant). */
    readonly authorize: string;
    /** Where the callback's code is traded for tokens. */
    readonly token: string;
}
/** What a provider's description is given while a sign-in runs. */
export interface ProviderContext {
    /** The name the provider is registered under: `github`. */
    readonly name: string;
    readonly client: Frozen<OAuthClientConfig>;
    /** An OpenID Connect provider's discovery document, read once an hour per issuer. */
    discover(issuer: string): Promise<Discovery>;
}
/** How one provider signs users in. */
export interface ProviderSpec {
    /** The provider's name for people, in messages: `GitHub`. */
    readonly label: string | null;
    /** Asked for on every sign-in. */
    readonly scopes: readonly string[];
    /** OpenID Connect: the sign-in sends a nonce, and the ID token is checked. */
    readonly openId: boolean;
    /** Whether the sign-in sends a PKCE challenge, and the exchange its verifier. */
    readonly pkce: boolean;
    /** Whether the exchange authenticates with a Basic header instead of the secret in the form. */
    readonly basicAuth: boolean;
    endpoints(context: ProviderContext): Promise<Endpoints>;
    /** The issuers an ID token with these claims may come from. */
    issuers(claims: Readonly<Record<string, unknown>>, context: ProviderContext): Promise<readonly string[]>;
    /** The user, from the tokens and, for OpenID Connect, the ID token's checked claims. */
    user(issued: IssuedTokens, claims: Readonly<Record<string, unknown>> | null, context: ProviderContext): Promise<SocialUserData>;
}
export declare const providerSpec: unique symbol;
/**
 * How a provider signs users in. Made by `socialite.oauth2()` or `socialite.oidc()`; an `app.socialite().extend()`
 * factory returns one. The state, PKCE and nonce checks are the framework's, whatever the provider.
 */
export declare class SocialiteProvider {
    #private;
    constructor(spec: ProviderSpec);
    get [providerSpec](): ProviderSpec;
}
/** Options of `socialite.oauth2()`. */
export interface OAuth2ProviderOptions {
    /** Where the provider asks the user to approve the application. It may carry query parameters of its own. */
    readonly authorizeUrl: string;
    /** Where the callback's code is traded for tokens. */
    readonly tokenUrl: string;
    /** Asked for on every sign-in. */
    readonly scopes?: readonly string[];
    /** The provider's name for people, in messages: `Discord`. Default: the name it is registered under. */
    readonly label?: string;
    /**
     * Whether to send a PKCE challenge (S256). Default true. Set false only for a provider that refuses PKCE: the state
     * still ties the callback to the browser, but a code stolen from a callback URL could be used in another sign-in.
     */
    readonly pkce?: boolean;
    /** Whether the token exchange sends the client ID and secret in an `Authorization: Basic` header. Default false. */
    readonly basicAuth?: boolean;
    /**
     * Reads the user from the provider's API with the access token. Set `emailVerified` only from a field in which the
     * provider says the user owns the address.
     */
    readonly user: (token: string) => Promise<SocialUserData>;
}
/** An OAuth 2.0 provider: one that is not OpenID Connect, whose user comes from its own API. */
export declare function oauth2Provider(options: OAuth2ProviderOptions): SocialiteProvider;
/** Options of `socialite.oidc()`. */
export interface OidcProviderOptions {
    /** The issuer, exactly as the provider writes it: `https://gitlab.com`. Its discovery document names the endpoints. */
    readonly issuer: string;
    /** Asked for on every sign-in. Default `openid`, `profile` and `email`. */
    readonly scopes?: readonly string[];
    /** The provider's name for people, in messages: `GitLab`. Default: the name it is registered under. */
    readonly label?: string;
}
/**
 * An OpenID Connect provider (GitLab, Okta, Keycloak, Auth0…), set up from its discovery document. The user comes from
 * the ID token's claims, joined by the user info endpoint's when the provider has one.
 */
export declare function oidcProvider(options: OidcProviderOptions): SocialiteProvider;
/** GitHub: OAuth 2.0, with the user from its API and the verified address from its emails API. */
export declare const github: SocialiteProvider;
/** Google: OpenID Connect, with the user from the ID token. */
export declare const google: SocialiteProvider;
/** Microsoft work, school and personal accounts: OpenID Connect, with the user from the ID token. */
export declare function microsoft(tenant: string): SocialiteProvider;
/**
 * Facebook: OAuth 2.0, with the user from the Graph API. Its standard sign-in has no PKCE (Meta documents PKCE only for
 * an OpenID Connect flow it calls a test), so the state alone ties the callback to the browser. The Graph API does not
 * say whether the user's address is verified, so it never is.
 */
export declare const facebook: SocialiteProvider;
/** GitLab, on gitlab.com or a self-managed instance: OpenID Connect, set up from the instance's discovery document. */
export declare function gitlab(host: string): SocialiteProvider;
/**
 * LinkedIn's sign-in with OpenID Connect scopes. The user comes from its user info endpoint. LinkedIn documents neither
 * PKCE nor a nonce for it, so the state alone ties the callback to the browser.
 */
export declare const linkedinOpenId: SocialiteProvider;
/** Slack's sign-in: OpenID Connect, with the user from the ID token. */
export declare const slackOpenId: SocialiteProvider;
/**
 * Bitbucket Cloud: OAuth 2.0, with the user from its API and the address from its emails API. Its token endpoint takes
 * the client in a Basic header, and it documents no PKCE.
 */
export declare const bitbucket: SocialiteProvider;
/**
 * X: OAuth 2.0 with PKCE, with the user from its API. Its token endpoint takes the client in a Basic header. The address
 * comes only with the `users.email` scope, as X's confirmed address.
 */
export declare const x: SocialiteProvider;
