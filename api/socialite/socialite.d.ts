import { type HttpResponse } from '../http/index.ts';
import { type ResolvedProvider } from './manager.ts';
import { type OAuth2ProviderOptions, type OidcProviderOptions, type SocialiteProvider } from './providers.ts';
import { type FakeSocialUser, SocialUser } from './user.ts';
/** The built-in providers' names, and any other a provider added. */
export type SocialiteProviderName = 'github' | 'google' | 'microsoft' | 'facebook' | 'x' | 'linkedin-openid' | 'gitlab' | 'bitbucket' | 'slack-openid' | (string & {});
interface DriverState {
    readonly stateless: boolean;
    /** The scopes asked for in place of the provider's, from `setScopes()`; null keeps the provider's. */
    readonly replaced: readonly string[] | null;
    /** Scopes added to them with `scopes()`. */
    readonly added: readonly string[];
    readonly parameters: Readonly<Record<string, string>>;
    readonly redirectUrl: string | null;
}
/**
 * One provider's sign-in: `socialite.driver('github')`. Each modifier returns a new driver, so a configured driver can
 * be kept and used again.
 */
export declare class SocialiteDriver {
    #private;
    /** The provider's name: `github`. */
    readonly name: string;
    constructor(name: string, provider: ResolvedProvider | null, state?: DriverState);
    /**
     * Keeps nothing in the session: no state, PKCE or nonce is checked. For a route without a session (an API that
     * signs in a mobile app), and only there: without the state check, someone could sign a visitor in as themselves.
     */
    stateless(): SocialiteDriver;
    /** Asks for these scopes as well as the provider's: `.scopes(['repo'])`. */
    scopes(scopes: string | readonly string[]): SocialiteDriver;
    /** Asks for these scopes in place of the provider's. */
    setScopes(scopes: string | readonly string[]): SocialiteDriver;
    /** Adds parameters to the provider's authorization URL: `.with({ prompt: 'select_account' })`. */
    with(parameters: Readonly<Record<string, string>>): SocialiteDriver;
    /** The callback URL for this sign-in, in place of the configured one: a path, or a full URL on this site. */
    redirectUrl(url: string): SocialiteDriver;
    /**
     * Sends the user to the provider to sign in. The sign-in's state, PKCE verifier and nonce stay in the session for
     * `user()` to check. An Inertia visit gets a full page visit to the provider.
     */
    redirect(): Promise<HttpResponse<null>>;
    /**
     * The user who signed in, on the callback route. Checks that the callback belongs to the sign-in this session
     * started (and uses that up, so a callback works once), trades the code for tokens, and reads the user.
     *
     * Throws `InvalidStateError` (403) for a callback this session did not start, `AccessDeniedError` (403) when the
     * user declined, and `ProviderError` (502, reported) when the provider fails or its answer does not check out.
     */
    user(): Promise<SocialUser>;
}
/** Social login, with Laravel Socialite's names: `socialite.driver('github').redirect()`, then `.user()`. */
export declare const socialite: Readonly<{
    /**
     * A provider's sign-in: `github`, `google`, `microsoft`, `facebook`, `x`, `linkedin-openid`, `gitlab`, `bitbucket`, `slack-openid`, or one added with `app.socialite().extend()`. An unknown
     * name, or a provider without a client ID, is a 404, since the name usually comes from the URL.
     */
    driver(name: SocialiteProviderName): SocialiteDriver;
    /**
     * In a test: sign-ins with `name` skip the provider. `redirect()` goes to `https://socialite.fake/<name>/authorize`,
     * and `user()` returns this user without checking the session, or throws this error (`new AccessDeniedError('github')`).
     */
    fake(name: SocialiteProviderName, user: FakeSocialUser | Error): void;
    /** An OAuth 2.0 provider, for `app.socialite().extend()`: its URLs, scopes, and how to read the user. */
    oauth2: (options: OAuth2ProviderOptions) => SocialiteProvider;
    /** An OpenID Connect provider, for `app.socialite().extend()`, set up from its issuer's discovery document. */
    oidc: (options: OidcProviderOptions) => SocialiteProvider;
}>;
export {};
