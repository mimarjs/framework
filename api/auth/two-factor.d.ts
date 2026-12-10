/** What `twoFactor.url()` puts in the setup URL. */
export interface TwoFactorUrlOptions {
    /** Who the account is with, as the authenticator app lists it: the application's name. */
    readonly issuer: string;
    /** Whose account: the user's email address. */
    readonly account: string;
    /** The base32 secret from `twoFactor.generateSecret()`. */
    readonly secret: string;
}
/**
 * Two-factor authentication with an authenticator app: a secret, the setup URL and its QR code, checking a code, and
 * recovery codes. Keep the secret and the recovery codes in `column.encrypted()` columns.
 */
export declare const twoFactor: Readonly<{
    /** A new secret: 20 random bytes (160 bits, as RFC 4226 recommends), in base32. */
    generateSecret(): string;
    /**
     * The `otpauth://` URL an authenticator app reads, usually from its QR code:
     * `otpauth://totp/Acme:ada%40example.com?secret=…&issuer=Acme&algorithm=SHA1&digits=6&period=30`.
     */
    url({ issuer, account, secret }: TwoFactorUrlOptions): string;
    /** An SVG of `text` (the setup URL) as a QR code, to put in a page as it is. */
    qrCode(text: string): string;
    /**
     * Whether `code` is the secret's code now, or one 30-second step either side. Each step's code is accepted once,
     * and none older than the last one accepted, so a code seen over someone's shoulder cannot be used again. The steps
     * are remembered in the default cache store. Spaces in the code are ignored; anything but six digits is false.
     */
    verify(secret: string, code: string): Promise<boolean>;
    /** Eight new recovery codes, `xxxxxxxxxx-xxxxxxxxxx`, each good for one sign-in in place of a code. */
    recoveryCodes(count?: number): string[];
    /**
     * The recovery codes left once `code` is used, or null when it is none of them. Every code is compared in constant
     * time; spaces around the given code are ignored. Save what it returns, so the code cannot be used again.
     */
    redeemRecoveryCode(codes: readonly string[], code: string): string[] | null;
    /** The secret's code now, on the application's clock: for tests, which sign in with it. */
    code(secret: string): string;
}>;
