import type { AuthConfig, SessionConfig } from '../config/index.ts';
import { type Hasher, type PasswordHash } from '../hash/index.ts';
import type { Handler } from '../http/index.ts';
import { type RuntimeModel } from '../model/index.ts';
/** The handlers the framework redirects to. */
export interface AuthPages {
    /** Where a guest goes when a page needs a signed-in user. */
    readonly login: Handler<any>;
    /** Where a signed-in user goes from a guest-only page (the login form). */
    readonly home: Handler<any>;
    /** Where `verified()` sends a user whose email address is not verified. */
    readonly verificationNotice?: Handler<any> | undefined;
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
}
export interface AuthManagerOptions {
    readonly guard: SessionGuard | null;
    readonly pages: AuthPages | null;
    readonly config: AuthConfig;
    readonly session: SessionConfig;
}
export declare class AuthManager {
    #private;
    readonly guard: SessionGuard | null;
    readonly pages: AuthPages | null;
    readonly config: AuthConfig;
    readonly session: SessionConfig;
    constructor(options: AuthManagerOptions);
    /** The "remember me" cookie's name: the session cookie's, with `-remember`. */
    get rememberCookie(): string;
    requireGuard(helper: string): SessionGuard;
    /**
     * A hash of a random password, made once with the current cost preset. `attempt()` checks against it when no user
     * matches, so an unknown email takes as long as a wrong password.
     */
    dummyHash(hasher: Hasher): Promise<PasswordHash>;
}
/** A short digest of a password hash, kept in the session and the "remember me" cookie: a new password ends both. */
export declare function passwordDigest(hash: string): string;
export declare function sameText(a: string, b: string): boolean;
/** A new "remember me" token: 60 random characters. */
export declare function newRememberToken(): string;
export type GuardResult = {
    readonly guard: SessionGuard;
    readonly problems: readonly string[];
} | {
    readonly guard: null;
    readonly problems: readonly string[];
};
/** The guard for `auth.session(User, { username })`, or the problems that stop it. */
export declare function sessionGuard(model: unknown, username?: string): GuardResult;
