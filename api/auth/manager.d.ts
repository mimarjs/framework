import { Cache } from '../cache/index.ts';
import type { AuthConfig, SessionConfig } from '../config/index.ts';
import { type Hasher, type PasswordHash } from '../hash/index.ts';
import type { Handler } from '../http/index.ts';
import { type RuntimeModel } from '../model/index.ts';
import type { Clock } from '../support/index.ts';
import { ResetTokens } from './tokens.ts';
/** The handlers the framework redirects to. */
export interface AuthPages {
    /** Where a guest goes when a page needs a signed-in user. */
    readonly login: Handler<any>;
    /** Where a signed-in user goes from a guest-only page (the login form). */
    readonly home: Handler<any>;
    /** Where `verified()` sends a user whose email address is not verified. */
    readonly verificationNotice?: Handler<any> | undefined;
    /** Where `confirmPassword()` sends a user to type their password again. */
    readonly confirmPassword?: Handler<any> | undefined;
}
/** The one session guard: which model signs in, and with which columns. */
export interface SessionGuard {
    readonly model: RuntimeModel;
    /** The primary key's property: `id`. */
    readonly key: string;
    /** The primary key's column: `id`. */
    readonly keyColumn: string;
    /** The property users sign in with: `email`. */
    readonly username: string;
    /** The `rememberToken` property's column, when the model has one: "remember me" works only then. */
    readonly rememberColumn: string | null;
    /** Whether the model has `emailVerifiedAt`, which `verified()` reads. */
    readonly verifiable: boolean;
    /** Whether the model has an `email` column, which password resets and verification use. */
    readonly hasEmail: boolean;
}
/** What the password reset mail receives. */
export interface ResetPasswordMailData {
    /** The reset page, with the token and the address: built on APP_URL, never on the request's host. */
    readonly url: string;
    readonly token: string;
    readonly email: string;
    /** The user's `name`, when the model has one. */
    readonly name: string | null;
    /** How long the link works (AUTH_RESET_EXPIRES). */
    readonly minutes: number;
}
/** What the email verification mail receives. */
export interface VerifyEmailMailData {
    /** The signed verification link, built on APP_URL. */
    readonly url: string;
    readonly email: string;
    readonly name: string | null;
    /** How long the link works (AUTH_VERIFY_EXPIRES). */
    readonly minutes: number;
}
/** Sends one of the auth mails to a user: the framework's mailable, or the one `auth.mail()` gave. */
export interface AuthMailer {
    (kind: 'reset', user: object, data: ResetPasswordMailData): Promise<void>;
    (kind: 'verify', user: object, data: VerifyEmailMailData): Promise<void>;
}
export interface AuthManagerOptions {
    readonly guard: SessionGuard | null;
    readonly pages: AuthPages | null;
    readonly config: AuthConfig;
    readonly session: SessionConfig;
    /** The application's clock, for reset tokens. */
    readonly clock: Clock;
    /**
     * The cache that keeps reset tokens: the application passes its default store, or `memory` when that is `null`.
     * Without one, tokens are kept in this manager's memory.
     */
    readonly cache?: () => Cache;
    /** APP_URL: links in mail are built on it, so a forged Host header cannot change where they point. */
    readonly appUrl: string;
    /** Sends the reset and verification mails. */
    readonly mail: AuthMailer;
}
export declare class AuthManager {
    #private;
    readonly guard: SessionGuard | null;
    readonly pages: AuthPages | null;
    readonly config: AuthConfig;
    readonly session: SessionConfig;
    readonly appUrl: string;
    readonly mail: AuthMailer;
    /** The application's clock. */
    readonly clock: Clock;
    /** The store reset tokens and two-factor steps are kept in: the default cache store, or this manager's memory. */
    readonly cache: () => Cache;
    /** Password reset tokens. */
    readonly resetTokens: ResetTokens;
    constructor(options: AuthManagerOptions);
    /** The "remember me" cookie's name: the session cookie's, with `-remember`. */
    get rememberCookie(): string;
    requireGuard(helper: string): SessionGuard;
    /**
     * A hash of a random password, made once with the current cost preset. `attempt()` checks against it when no user
     * matches, so an unknown email takes as long as a wrong password.
     */
    dummyHash(hasher: Hasher): Promise<PasswordHash>;
    /**
     * Reports, once per user, a stored password the hasher cannot read (empty, a placeholder, another algorithm's hash):
     * nobody can sign in to that account with a password until it gets a new one.
     */
    reportUnreadableHash(guard: SessionGuard, id: string | number, cause: unknown): void;
}
/**
 * A short digest of a password hash, kept in the session and the "remember me" cookie: a new password ends both. A user
 * without a password (one who signed up through a social login provider) has the digest of an empty hash, so setting a
 * password ends their sessions too.
 */
export declare function passwordDigest(hash: unknown): string;
export declare function sameText(a: string, b: string): boolean;
/** A new "remember me" token: 60 random characters. */
export declare function newRememberToken(): string;
/** What the users table keeps of a "remember me" token: its SHA-256, in hex. The cookie holds the token itself. */
export declare function rememberTokenHash(token: string): string;
export type GuardResult = {
    readonly guard: SessionGuard;
    readonly problems: readonly string[];
} | {
    readonly guard: null;
    readonly problems: readonly string[];
};
/** The guard for `auth.session(User, { username })`, or the problems that stop it. */
export declare function sessionGuard(model: unknown, username?: string): GuardResult;
