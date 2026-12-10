import { Password } from '../hash/index.ts';
import { type Handler, type HttpResponse } from '../http/index.ts';
import { type RouteArgs } from '../routing/index.ts';
import type { Register } from '../support/index.ts';
import { type SessionGuard } from './manager.ts';
/** The user model's rows, as `interface Register { user: User }` declares them. */
export type AuthUser = Register extends {
    user: infer U;
} ? U : {
    readonly id: number | string;
};
/** What `auth.attempt()` looks a user up by: the username column, any other conditions, and the password. */
export type Credentials = {
    readonly password: Password;
} & {
    readonly [column: string]: unknown;
};
/** The session key that holds the signed-in user's id and password digest. */
export declare const sessionKey = "_auth";
/** The session key that holds when the signed-in user last confirmed their password, in epoch milliseconds. */
export declare const confirmedKey = "auth.password_confirmed_at";
/** What the session holds for a signed-in user. */
export interface SessionLogin {
    readonly id: string | number;
    readonly password: string;
}
export interface UserRow {
    readonly [property: string]: unknown;
    update(values: Record<string, unknown>): Promise<unknown>;
}
export interface UserModel {
    find(id: unknown): Promise<UserRow | null>;
    query(): {
        where(column: string, value: unknown): ReturnType<UserModel['query']>;
        first(): Promise<UserRow | null>;
    };
}
export declare function requireUser(guard: SessionGuard, user: unknown, helper: string): UserRow;
export declare function keyOf(guard: SessionGuard, user: UserRow): string | number;
/** The session's record of a signed-in user. */
export declare function loginRecord(guard: SessionGuard, user: UserRow): SessionLogin;
/** The "remember me" cookie's value: the user's id, their remember token and the password digest. */
export declare function rememberValue(guard: SessionGuard, user: UserRow, token: string): string;
declare function login(user: object, options?: {
    remember?: boolean;
}): Promise<void>;
declare function attempt(credentials: Credentials, options?: {
    remember?: boolean;
}): Promise<AuthUser>;
declare function validate(credentials: Credentials): Promise<AuthUser | null>;
/**
 * Checks the signed-in user's password again, as `confirmPassword()` asks, and records the time in the session. A wrong
 * password, or a user who has none (one who signs in only through a social login provider), is a ValidationError on
 * `password`. One hash check either way.
 */
declare function confirmPassword(password: Password): Promise<void>;
declare function logout(): Promise<void>;
declare function logoutOtherDevices(password: Password): Promise<void>;
export declare function updatePassword(user: object, password: Password): Promise<void>;
declare function user(): AuthUser | null;
export declare function userOrFail(): AuthUser;
/** Where the guest was going when they were sent to sign in, else `fallback`'s route. */
declare function redirectIntended<H extends Handler<any>>(fallback: H, ...args: RouteArgs<H>): HttpResponse<null>;
/** Runs `work` with `user` signed in: for jobs, commands and tests, where no request carries a session. */
declare function actingAs<T>(user: object | null, work: () => T): T;
/** The signed-in user, and signing in and out. */
export declare const auth: Readonly<{
    /** The signed-in user, or null for a guest. */
    user: typeof user;
    /** The signed-in user; a guest gets AuthenticationError (401, or the login page). */
    userOrFail: typeof userOrFail;
    /** The signed-in user's id, or null. */
    id: () => (AuthUser extends {
        id: infer I;
    } ? I : number | string) | null;
    /** Whether someone is signed in. */
    check: () => boolean;
    /**
     * Signs in the user the credentials name, when the password matches. Throws ValidationError on the username field
     * otherwise, with the same message for an unknown user and a wrong password.
     */
    attempt: typeof attempt;
    /**
     * The user the credentials name when the password matches, else null, without signing anyone in: Laravel's
     * Auth::validate(), returning the user. For routes without a session, such as one that issues API tokens.
     */
    validate: typeof validate;
    /** Signs `user` in: a new session id, and with `remember` a "remember me" cookie. */
    login: typeof login;
    /** Signs out: the session is emptied and gets a new id and CSRF token; the "remember me" cookie ends. */
    logout: typeof logout;
    /** Signs the user out everywhere else, after checking their password. */
    logoutOtherDevices: typeof logoutOtherDevices;
    /** Saves a new password and signs the user out everywhere else. */
    updatePassword: typeof updatePassword;
    /**
     * Checks the signed-in user's password again and records the time, which `confirmPassword()` reads; a wrong one is
     * a ValidationError on `password`. For the page `confirmPassword()` sends users to.
     */
    confirmPassword: typeof confirmPassword;
    redirectIntended: typeof redirectIntended;
    actingAs: typeof actingAs;
}>;
export {};
