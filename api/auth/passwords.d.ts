import { Password } from '../hash/index.ts';
import type { Handler } from '../http/index.ts';
import { type AuthUser, type UserRow } from './auth.ts';
import { AuthManager, type SessionGuard } from './manager.ts';
/** The guard, when its model has the email column resets and verification use. */
export declare function emailGuard(auth: AuthManager, helper: string): SessionGuard;
/** The user's `name`, for the mail's greeting, when the model has one. */
export declare function nameOf(user: UserRow): string | null;
/** Whole minutes, for "the link expires in 60 minutes". */
export declare function minutesOf(duration: Temporal.Duration): number;
/**
 * A route's path as a link for mail: on APP_URL, never on the request's host, so a forged Host header cannot point a
 * reset link at another site. A route with its own domain keeps it.
 */
export declare function onAppUrl(auth: AuthManager, path: string): URL;
/**
 * Mails the account with this address a link to `page`, the application's reset page, whose route takes the token:
 * `/reset-password/:token`, with the address in the query. Resolves the same way whether or not an account has the
 * address. A new link replaces the last one; none is sent within a minute of the last.
 */
declare function sendResetLink(email: string, page: Handler<{
    token: string;
}>): Promise<void>;
/**
 * The user the address and token belong to, or null for an unknown address, a wrong token or an expired one. The token
 * stays usable: call it on the reset page to tell the user early that the link no longer works.
 */
declare function validate(email: string, token: string): Promise<AuthUser | null>;
/**
 * Checks the token and saves the new password, which signs the user out on every other device; returns the user. The
 * token works once. An unknown address, a wrong token and an expired one are the same ValidationError, on `email`.
 */
declare function reset(input: {
    readonly email: string;
    readonly token: string;
    readonly password: Password;
}): Promise<AuthUser>;
/** Password reset links: send one, check one, use one. */
export declare const passwords: Readonly<{
    sendResetLink: typeof sendResetLink;
    validate: typeof validate;
    reset: typeof reset;
}>;
export {};
