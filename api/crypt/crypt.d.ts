import { MimarError } from '../errors/index.ts';
import type { JsonValue } from '../support/index.ts';
export declare class DecryptError extends MimarError {
    constructor();
}
export declare class MissingKeyError extends MimarError {
    constructor();
}
/** A new application key, in the form APP_KEY takes: `base64:` and 32 random bytes. */
export declare function generateKey(): string;
/** Reads an APP_KEY value. */
export declare function parseKey(text: string, variable?: string): Buffer;
/**
 * Encrypts, decrypts, signs and verifies with one purpose's sub-keys. `forPurpose('cookies')` gives an encrypter whose
 * values cannot be read by any other purpose.
 */
export declare class Encrypter {
    #private;
    constructor(current: Buffer, previous?: readonly Buffer[], purpose?: string);
    /** Builds an encrypter from the `app` configuration section's key and previous keys. */
    static fromConfig(app: {
        key: string;
        previousKeys: readonly string[];
    }): Encrypter;
    /** An encrypter for one use (`cookies`, `session`, `url`). */
    forPurpose(purpose: string): Encrypter;
    get purpose(): string;
    /** The id of the current key: the first 8 hex characters of its SHA-256. */
    get keyId(): string;
    encryptString(text: string): string;
    decryptString(payload: string): string;
    /**
     * Whether a payload that already decrypted was written in the current format with the current key: such a value
     * need not be encrypted again, one made with a previous key or by an earlier release should be. It reads only the
     * payload's version and key id, which every purpose shares: it does not authenticate the payload, so decrypt first.
     */
    isCurrent(payload: string): boolean;
    encrypt(value: JsonValue): string;
    decrypt<T = JsonValue>(payload: string): T;
    /** An HMAC-SHA256 signature of `text`, base64url, with the current key. */
    sign(text: string): string;
    /**
     * Whether `signature` was made for `text` by the current or a previous key, spelled exactly as sign() writes it.
     * Constant-time.
     */
    verify(text: string, signature: string): boolean;
}
/** Encryption and signing with the current application's key. */
export declare const crypt: Readonly<{
    encrypt: (value: JsonValue) => string;
    decrypt: <T = JsonValue>(payload: string) => T;
    encryptString: (text: string) => string;
    decryptString: (payload: string) => string;
    sign: (text: string) => string;
    verify: (text: string, signature: string) => boolean;
}>;
