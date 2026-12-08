import { Encrypter } from '../crypt/index.ts';
export interface CookieOptions {
    /** Lifetime in seconds. Without it, the cookie ends with the browser session. */
    maxAge?: number;
    path?: string;
    domain?: string;
    /** Default: true on https. */
    secure?: boolean;
    /** Default: true. Set false only for cookies scripts must read (the XSRF-TOKEN cookie). */
    httpOnly?: boolean;
    sameSite?: 'lax' | 'strict' | 'none';
    /** Leave the value as it is: not encrypted by encryptCookies(). */
    raw?: boolean;
}
export interface ResponseCookie {
    readonly name: string;
    readonly value: string;
    readonly options: Readonly<CookieOptions>;
}
/**
 * The Set-Cookie header for a cookie. `secure` is the default for Secure when the options do not say. Throws
 * E_INVALID_COOKIE for a cookie a browser would misread or silently refuse.
 */
export declare function serializeCookie(cookie: ResponseCookie, secure: boolean): string;
/**
 * Encrypts a cookie's value for encryptCookies(). The name is sealed in with the value, so a value cannot be moved to
 * another cookie.
 */
export declare function encryptCookie(encrypter: Encrypter, name: string, value: string): string;
/** The value of a cookie encrypted by encryptCookie(), or null when it was altered, moved or made with another key. */
export declare function decryptCookie(encrypter: Encrypter, name: string, payload: string): string | null;
/**
 * Encrypts the cookies the application sets and decrypts the ones it receives (AES-256-GCM, the application key's
 * `cookies` sub-key; previous keys still decrypt). A cookie that was altered reads as absent. Cookies set with `raw`,
 * and names in `except`, pass through unchanged. A cookie set again with the value it came with (XSRF-TOKEN on every
 * response) is sent as it came, unless it was made with a previous key or by an earlier release.
 */
export declare const encryptCookies: import("./middleware.ts").MiddlewareFactory<[options?: {
    except?: readonly string[];
} | undefined]>;
