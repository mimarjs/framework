import type { Clock } from '../support/index.ts';
/** A new reset token: 32 random bytes, as URL-safe text. */
export declare function newResetToken(): string;
export declare class ResetTokens {
    #private;
    constructor(clock: Clock);
    /**
     * Keeps `token` as the one reset token for `email`, replacing an earlier one. Returns false, keeping nothing, when a
     * token was made for the address less than a minute ago.
     */
    store(email: string, token: string, lifetime: number): boolean;
    /** Whether `token` is the current token for `email` and has not expired. */
    check(email: string, token: string, lifetime: number): boolean;
    /** Forgets the token for `email`: it has been used. */
    delete(email: string): void;
}
