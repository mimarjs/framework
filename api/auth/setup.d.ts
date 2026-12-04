import type { PasswordHash } from '../hash/index.ts';
import type { Handler } from '../http/index.ts';
import type { AnyModel } from '../model/index.ts';
import { type AuthPages, type SessionGuard } from './manager.ts';
/** A row that can sign in: it has an id and a password column. */
export interface Authenticatable {
    readonly id: number | string;
    readonly password: PasswordHash;
}
/** The string columns of a row: what users may sign in with. */
type StringProperties<T> = {
    [K in keyof T]-?: T[K] extends string ? K : never;
}[keyof T] & string;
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
    }): void;
}
/** Collects what the application's withAuth() callbacks set up. */
export declare class AuthRegistry {
    #private;
    guard: SessionGuard | null;
    pages: AuthPages | null;
    readonly problems: string[];
    readonly setup: AuthSetup;
}
export {};
