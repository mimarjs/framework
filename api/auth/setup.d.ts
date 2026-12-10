import type { PasswordHash } from '../hash/index.ts';
import type { Handler } from '../http/index.ts';
import type { AnyModel } from '../model/index.ts';
import { type AuthPages, type ResetPasswordMailData, type SessionGuard, type VerifyEmailMailData } from './manager.ts';
/**
 * A row that can sign in: it has an id and a password column. The column may be nullable, for users who sign in only
 * through a social login provider.
 */
export interface Authenticatable {
    readonly id: number | string;
    readonly password: PasswordHash | null;
}
/** The string columns of a row: what users may sign in with. */
type StringProperties<T> = {
    [K in keyof T]-?: T[K] extends string ? K : never;
}[keyof T] & string;
/** A mailable that can send one of the auth mails: what `defineMail` returns, taking (part of) that mail's data. */
export interface AuthMailable<D> {
    readonly with: (data: D) => object;
}
/** The mailables `auth.mail()` replaces. */
export interface AuthMailables {
    /** Sent by `passwords.sendResetLink()`. Its data: `url`, `token`, `email`, `name`, `minutes`. */
    readonly reset?: AuthMailable<ResetPasswordMailData> | undefined;
    /** Sent by `verification.send()`. Its data: `url`, `email`, `name`, `minutes`. */
    readonly verify?: AuthMailable<VerifyEmailMailData> | undefined;
}
export interface AuthSetup {
    /**
     * The session guard: `auth.session(User)`. The model needs an id, a `password: column.password()` and the column users
     * sign in with (`email`, or `options.username`). `rememberToken` enables "remember me", `emailVerifiedAt` `verified()`.
     */
    session<M extends AnyModel & (new () => Authenticatable)>(model: M, options?: {
        username?: StringProperties<InstanceType<M>>;
    }): void;
    /** The handlers the framework redirects to. Handlers, not URLs. */
    pages(pages: {
        login: Handler<any>;
        home: Handler<any>;
        verificationNotice?: Handler<any>;
        confirmPassword?: Handler<any>;
    }): void;
    /**
     * The application's own reset and verification mails, in place of ResetPasswordMail and VerifyEmailMail:
     * `auth.mail({ reset: ResetYourPassword })`.
     */
    mail(mailables: AuthMailables): void;
}
/** Collects what the application's withAuth() callbacks set up. */
export declare class AuthRegistry {
    #private;
    guard: SessionGuard | null;
    pages: AuthPages | null;
    mailables: AuthMailables;
    readonly problems: string[];
    readonly setup: AuthSetup;
}
export {};
