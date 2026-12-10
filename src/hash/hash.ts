// Password hashing with argon2id from node:crypto, stored as a PHC string: $argon2id$v=19$m=65536,t=3,p=1$salt$hash.
import { argon2, randomBytes, timingSafeEqual } from 'node:crypto'
import { inspect } from 'node:util'
import type { HashCost } from '../config/index.ts'
import { MimarError } from '../errors/index.ts'
import { scope } from '../scope/index.ts'

/**
 * A plain-text password from a request. It cannot be read by accident: `toString()`, `toJSON()` and `util.inspect` give
 * `[Password]`; `expose()` returns the text.
 */
export class Password {
    readonly #text: string

    constructor(text: string) {
        this.#text = text
    }

    expose(): string {
        return this.#text
    }

    toString(): string {
        return '[Password]'
    }

    toJSON(): string {
        return '[Password]'
    }

    [inspect.custom](): string {
        return '[Password]'
    }
}

declare const passwordHashBrand: unique symbol
/** A hashed password: a PHC string. Never serialized by the model layer. */
export type PasswordHash = string & { readonly [passwordHashBrand]: true }

type Algorithm = 'argon2id' | 'argon2i' | 'argon2d'

export interface HashParameters {
    /** Memory in KiB. */
    readonly memory: number
    readonly passes: number
    readonly parallelism: number
}

export const hashPresets: Readonly<Record<HashCost, HashParameters>> = Object.freeze({
    low: Object.freeze({ memory: 1024, passes: 1, parallelism: 1 }),
    standard: Object.freeze({ memory: 65536, passes: 3, parallelism: 1 }),
    high: Object.freeze({ memory: 262144, passes: 4, parallelism: 1 }),
})

interface Parsed extends HashParameters {
    readonly algorithm: Algorithm
    readonly salt: Buffer
    readonly hash: Buffer
}

const phc = /^\$(argon2id|argon2i|argon2d)\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/

function parse(hashed: string): Parsed {
    const match = phc.exec(hashed)
    if (!match) {
        throw new MimarError(
            'E_INVALID_HASH',
            'This value is not an Argon2 hash in PHC format ($argon2id$v=19$m=…,t=…,p=…$salt$hash). Hash passwords with hash.make().',
        )
    }
    const parsed: Parsed = {
        algorithm: match[1] as Algorithm,
        memory: Number(match[2]),
        passes: Number(match[3]),
        parallelism: Number(match[4]),
        salt: Buffer.from(match[5]!, 'base64'),
        hash: Buffer.from(match[6]!, 'base64'),
    }
    const { memory, passes, parallelism, salt, hash } = parsed
    // check() takes the cost from the stored string: without a ceiling, one altered row could make a sign-in allocate
    // gigabytes or run for minutes. 1 GiB is four times the `high` preset; Argon2 needs at least 8 KiB per lane.
    if (
        parallelism < 1 ||
        parallelism > 16 ||
        passes < 1 ||
        passes > 16 ||
        memory < 8 * parallelism ||
        memory > 1024 * 1024 ||
        salt.length < 8 ||
        hash.length < 16
    ) {
        throw new MimarError(
            'E_INVALID_HASH',
            'This Argon2 hash has parameters outside the accepted range: memory from 8 KiB per lane up to 1 GiB (m=1048576), 1 to 16 passes (t), 1 to 16 lanes (p), a salt of at least 8 bytes and a hash of at least 16. Hash passwords with hash.make().',
        )
    }
    return parsed
}

const unpadded = (bytes: Buffer) => bytes.toString('base64').replace(/=+$/, '')

function derive(algorithm: Algorithm, password: string, salt: Buffer, parameters: HashParameters, length: number): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        argon2(algorithm, { message: password, nonce: salt, tagLength: length, ...parameters }, (error, tag) =>
            error ? reject(error) : resolve(tag),
        )
    })
}

/** Hashes and checks passwords with one cost preset. One per application. */
export class Hasher {
    readonly #parameters: HashParameters

    constructor(cost: HashCost = 'standard') {
        this.#parameters = hashPresets[cost]
    }

    async make(password: Password): Promise<PasswordHash> {
        if (!(password instanceof Password)) {
            throw new MimarError('E_NOT_A_PASSWORD', 'hash.make() takes a Password, not a plain string. Wrap the text: new Password(text).')
        }
        const salt = randomBytes(16)
        const tag = await derive('argon2id', password.expose(), salt, this.#parameters, 32)
        const { memory, passes, parallelism } = this.#parameters
        return `$argon2id$v=19$m=${memory},t=${passes},p=${parallelism}$${unpadded(salt)}$${unpadded(tag)}` as PasswordHash
    }

    /**
     * Whether `password` matches `hashed`. Reads the algorithm and parameters from the stored string. A user without a
     * password (null) matches nothing, after the same work as a check, so the time taken does not tell such users apart.
     */
    async check(password: Password, hashed: PasswordHash | string | null): Promise<boolean> {
        if (hashed === null) {
            await derive('argon2id', password.expose(), randomBytes(16), this.#parameters, 32)
            return false
        }
        const parsed = parse(hashed)
        const tag = await derive(parsed.algorithm, password.expose(), parsed.salt, parsed, parsed.hash.length)
        return tag.length === parsed.hash.length && timingSafeEqual(tag, parsed.hash)
    }

    /** Whether `hashed` was made with another algorithm or other parameters than the current preset. */
    needsRehash(hashed: PasswordHash | string): boolean {
        const parsed = parse(hashed)
        const current = this.#parameters
        return (
            parsed.algorithm !== 'argon2id' ||
            parsed.memory !== current.memory ||
            parsed.passes !== current.passes ||
            parsed.parallelism !== current.parallelism
        )
    }
}

function hasher(helper: string): Hasher {
    return scope(helper).app.resolve(Hasher)
}

/** Password hashing with the current application's cost preset (HASH_COST). */
export const hash = Object.freeze({
    make: (password: Password): Promise<PasswordHash> => hasher('hash.make()').make(password),
    /** Whether `password` matches `hashed`. A user without a password (null) matches nothing. */
    check: (password: Password, hashed: PasswordHash | null): Promise<boolean> => hasher('hash.check()').check(password, hashed),
    needsRehash: (hashed: PasswordHash): boolean => hasher('hash.needsRehash()').needsRehash(hashed),
})
