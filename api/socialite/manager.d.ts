import type { OAuthClientConfig, ServicesConfig } from '../config/index.ts';
import type { Frozen } from '../support/index.ts';
import { type Discovery } from './flow.ts';
import { SocialiteProvider, type ProviderSpec } from './providers.ts';
import type { FakeSocialUser } from './user.ts';
/** What an `app.socialite().extend()` factory receives. */
export interface SocialiteProviderContext {
    /** The name the provider is registered under. */
    readonly name: string;
    /** Its OAuth client, `config().services[name]`, or null when config/services.ts has none. */
    readonly config: Frozen<OAuthClientConfig> | null;
}
/** Makes a provider: `app.socialite().extend('gitlab', () => socialite.oidc({ issuer: 'https://gitlab.com' }))`. */
export type SocialiteProviderFactory = (context: SocialiteProviderContext) => SocialiteProvider;
export interface SocialiteManagerOptions {
    /** The providers added with `app.socialite().extend()`; one of a built-in provider's name replaces it. */
    readonly providers: ReadonlyMap<string, SocialiteProviderFactory>;
    /** The services section: each provider's OAuth client. */
    readonly config: Frozen<ServicesConfig>;
}
/** A provider ready for a sign-in. */
export interface ResolvedProvider {
    readonly name: string;
    readonly label: string;
    readonly spec: ProviderSpec;
    readonly client: Frozen<OAuthClientConfig>;
}
export declare class SocialiteManager {
    #private;
    /** The providers that exist without `extend()`. */
    static readonly builtInProviders: readonly string[];
    constructor(options: SocialiteManagerOptions);
    /**
     * The provider called `name`, ready for a sign-in. An unknown name, or a provider without a client ID, is a 404: the
     * name usually comes from the URL. A provider that is not set up also logs a warning that says what to set.
     */
    resolve(name: string): ResolvedProvider;
    /** The discovery document of an OpenID Connect issuer, read again after an hour. */
    discover(name: string, label: string, issuer: string): Promise<Discovery>;
    /** Fakes sign-ins with `name`: `user()` returns this user, or throws this error. */
    fake(name: string, user: FakeSocialUser | Error): void;
    /** The fake of `name`, when a test made one. */
    faked(name: string): FakeSocialUser | Error | undefined;
}
