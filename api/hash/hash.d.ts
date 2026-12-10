import { inspect } from 'node:util';
import type { HashCost } from '../config/index.ts';
/**
 * A plain-text password from a request. It cannot be read by accident: `toString()`, `toJSON()` and `util.inspect` give
 * `[Password]`; `expose()` returns the text.
 */
export declare class Password {
    #private;
    constructor(text: string);
    expose(): string;
    toString(): string;
    toJSON(): string;
    [inspect.custom](): string;
}
declare const passwordHashBrand: unique symbol;
/** A hashed password: a PHC string. Never serialized by the model layer. */
export type PasswordHash = string & {
    readonly [passwordHashBrand]: true;
};
export interface HashParameters {
    /** Memory in KiB. */
    readonly memory: number;
    readonly passes: number;
    readonly parallelism: number;
}
export declare const hashPresets: Readonly<Record<HashCost, HashParameters>>;
/** Hashes and checks passwords with one cost preset. One per application. */
export declare class Hasher {
    #private;
    constructor(cost?: HashCost);
    make(password: Password): Promise<PasswordHash>;
    /**
     * Whether `password` matches `hashed`. Reads the algorithm and parameters from the stored string. A user without a
     * password (null) matches nothing, after the same work as a check, so the time taken does not tell such users apart.
     */
    check(password: Password, hashed: PasswordHash | string | null): Promise<boolean>;
    /** Whether `hashed` was made with another algorithm or other parameters than the current preset. */
    needsRehash(hashed: PasswordHash | string): boolean;
}
/** Password hashing with the current application's cost preset (HASH_COST). */
export declare const hash: Readonly<{
    make: (password: Password) => Promise<PasswordHash>;
    /** Whether `password` matches `hashed`. A user without a password (null) matches nothing. */
    check: (password: Password, hashed: PasswordHash | null) => Promise<boolean>;
    needsRehash: (hashed: PasswordHash) => boolean;
}>;
export {};
