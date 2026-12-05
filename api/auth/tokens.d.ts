import type { Cache } from '../cache/index.ts';
import type { Clock } from '../support/index.ts';
/** A new reset token: 32 random bytes, as URL-safe text. */
export declare function newResetToken(): string;
export declare class ResetTokens {
    #private;
    /** `cache` is called on each use, so the store is chosen on first use. */
    constructor(options: {
        clock: Clock;
        cache: () => Cache;
    });
    /**
     * Keeps `token` as the one reset token for `email`, replacing an earlier one. Returns false, keeping nothing, when a
     * token was made for the address less than a minute ago.
     */
    store(email: string, token: string, lifetime: number): Promise<boolean>;
    /** Whether `token` is the current token for `email` and has not expired. */
    check(email: string, token: string, lifetime: number): Promise<boolean>;
    /** Forgets the token for `email`; true for the one caller that removed it, so a token is used once. */
    use(email: string): Promise<boolean>;
}
