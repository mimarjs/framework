import { type HttpResponse } from '../http-client/index.ts';
/** The most a provider's answer may hold: 1 MB. Token responses and profiles are a few kilobytes. */
export declare const maxResponseBytes: number;
/** What the token endpoint issued. */
export interface IssuedTokens {
    readonly accessToken: string;
    readonly refreshToken: string | null;
    /** Seconds until the access token expires, when the provider says. */
    readonly expiresIn: number | null;
    /** The scopes granted, as the provider lists them. */
    readonly scopes: readonly string[];
    /** An OpenID Connect provider's ID token, still encoded. */
    readonly idToken: string | null;
    /** The whole token response. */
    readonly raw: Readonly<Record<string, unknown>>;
}
/** Whether two secrets are equal, in a time that does not depend on where they differ. */
export declare function sameSecret(a: string, b: string): boolean;
/** An absolute http or https URL, or a MimarError that names `what`. */
export declare function absoluteUrl(url: unknown, what: string): URL;
/** The body of a provider's answer as text, refused past `maxResponseBytes`. */
export declare function readLimited(provider: string, label: string, what: string, response: HttpResponse): Promise<string>;
export declare function isObject(value: unknown): value is Record<string, unknown>;
/** A client ID and secret sent in an `Authorization: Basic` header, as some token endpoints require. */
export interface BasicClient {
    readonly id: string;
    readonly secret: string;
}
/**
 * Trades the callback's code for tokens at the token endpoint. With `basic`, the client authenticates with a Basic
 * header instead of a secret in the form. The ID and secret go in as they are, as the providers that need it expect.
 */
export declare function exchange(provider: string, label: string, tokenUrl: string, form: Readonly<Record<string, string>>, basic?: BasicClient | null): Promise<IssuedTokens>;
/** Gets JSON from a provider's API as the user, such as their profile. */
export declare function getJson(provider: string, label: string, what: string, url: string, token: string, headers?: Readonly<Record<string, string>>): Promise<unknown>;
/** Gets a JSON object from a provider's API; anything else is a ProviderError. */
export declare function getObject(provider: string, label: string, what: string, url: string, token: string, headers?: Readonly<Record<string, string>>): Promise<Record<string, unknown>>;
/** What an OpenID Connect provider's discovery document says, as social login uses it. */
export interface Discovery {
    readonly issuer: string;
    readonly authorize: string;
    readonly token: string;
    readonly userInfo: string | null;
}
/** Reads `<issuer>/.well-known/openid-configuration`. Its issuer must be the one configured, character for character. */
export declare function discover(provider: string, label: string, issuer: string): Promise<Discovery>;
/** What an ID token must say: who issued it, that it is for this application, and the sign-in it belongs to. */
export interface IdTokenExpectations {
    /** The issuers accepted for these claims (Microsoft's depends on the tenant the token names). */
    readonly issuers: (claims: Readonly<Record<string, unknown>>) => Promise<readonly string[]>;
    readonly clientId: string;
    /** The nonce the sign-in sent, or null for a stateless sign-in, which sent none. */
    readonly nonce: string | null;
}
/**
 * The claims of an ID token, checked: issuer, audience, authorized party, expiry, nonce and subject. The token came
 * straight from the token endpoint over the connection the application opened, so, as OpenID Connect Core 3.1.3.7
 * allows, its signature is not checked.
 */
export declare function checkIdToken(provider: string, label: string, idToken: string | null, expect: IdTokenExpectations): Promise<Readonly<Record<string, unknown>>>;
