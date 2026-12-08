// Encryption and signing with the application key (APP_KEY), with rotation through APP_PREVIOUS_KEYS.
//
// Encryption is AES-256-GCM with a random 96-bit nonce. The payload is base64url(JSON { v: 2, k, s, n, c, t }) where `k`
// is the key id (the first 8 hex characters of the key's SHA-256), so decryption picks the right key without trying each
// one. Every use gets its own sub-key, derived from APP_KEY with HKDF and a fixed label, so a value made for one use can
// never be replayed as another. Every value gets its own key too, derived from that sub-key with HKDF and the random
// 16-byte salt `s`, so the limit AES-GCM puts on the number of values one key encrypts (about 2^32 with random nonces)
// never comes near. Payloads of the first version ({ v: 1, k, n, c, t }, encrypted with the sub-key itself) still decrypt.
import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto'
import { MimarError } from '../errors/index.ts'
import { scope } from '../scope/index.ts'
import type { JsonValue } from '../support/index.ts'

export class DecryptError extends MimarError {
    constructor() {
        super(
            'E_DECRYPT',
            'The payload could not be decrypted: it was changed, or it was made with a key this application does not have (APP_KEY or APP_PREVIOUS_KEYS).',
        )
    }
}

export class MissingKeyError extends MimarError {
    constructor() {
        super('E_MISSING_APP_KEY', 'APP_KEY is missing. Generate one with: npx mimar key:generate')
    }
}

/** A new application key, in the form APP_KEY takes: `base64:` and 32 random bytes. */
export function generateKey(): string {
    return `base64:${randomBytes(32).toString('base64')}`
}

/** Reads an APP_KEY value. */
export function parseKey(text: string, variable = 'APP_KEY'): Buffer {
    const encoded = text.startsWith('base64:') ? text.slice('base64:'.length) : null
    const bytes = encoded === null ? null : Buffer.from(encoded, 'base64')
    if (bytes === null || bytes.length !== 32) {
        throw new MimarError(
            'E_INVALID_APP_KEY',
            `${variable} must be "base64:" followed by 32 random bytes in base64. Generate one with: npx mimar key:generate`,
        )
    }
    return bytes
}

interface Key {
    readonly id: string
    readonly bytes: Buffer
}

function keyOf(bytes: Buffer): Key {
    return { id: createHash('sha256').update(bytes).digest('hex').slice(0, 8), bytes }
}

function derive(master: Key, label: string): Key {
    return { id: master.id, bytes: Buffer.from(hkdfSync('sha256', master.bytes, Buffer.alloc(0), `mimar ${label}`, 32)) }
}

const base64url = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url')

/** The key of one value: derived from the purpose's sub-key and the value's own random salt. */
function messageKey(key: Key, salt: Buffer): Buffer {
    return Buffer.from(hkdfSync('sha256', key.bytes, salt, 'mimar message', 32))
}

/** The payload's fields, or null when it is not a payload's JSON at all. */
function fieldsOf(payload: string): { v?: unknown; k?: unknown; s?: unknown; n?: unknown; c?: unknown; t?: unknown } | null {
    try {
        const parsed: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
        return parsed !== null && typeof parsed === 'object' ? parsed : null
    } catch {
        return null
    }
}

/**
 * The bytes of `text`, or null when `text` is not exactly what base64url() writes. Node's decoder skips characters
 * outside the alphabet, accepts padding and the standard alphabet, and ignores unused trailing bits; requiring the one
 * spelling keeps each payload and signature a single string, so code may compare or store them as they are.
 */
function decodeExactly(text: string): Buffer | null {
    const bytes = Buffer.from(text, 'base64url')
    return bytes.toString('base64url') === text ? bytes : null
}

/**
 * Encrypts, decrypts, signs and verifies with one purpose's sub-keys. `forPurpose('cookies')` gives an encrypter whose
 * values cannot be read by any other purpose.
 */
export class Encrypter {
    readonly #masters: readonly Key[]
    readonly #purpose: string
    readonly #encryption: readonly Key[]
    readonly #signing: readonly Key[]

    constructor(current: Buffer, previous: readonly Buffer[] = [], purpose = 'default') {
        this.#masters = [keyOf(current), ...previous.map(keyOf)]
        this.#purpose = purpose
        this.#encryption = this.#masters.map((key) => derive(key, `encryption ${purpose}`))
        this.#signing = this.#masters.map((key) => derive(key, `signing ${purpose}`))
    }

    /** Builds an encrypter from the `app` configuration section's key and previous keys. */
    static fromConfig(app: { key: string; previousKeys: readonly string[] }): Encrypter {
        if (!app.key) throw new MissingKeyError()
        return new Encrypter(
            parseKey(app.key),
            app.previousKeys.map((key) => parseKey(key, 'APP_PREVIOUS_KEYS')),
        )
    }

    /** An encrypter for one use (`cookies`, `session`, `url`). */
    forPurpose(purpose: string): Encrypter {
        const [current, ...previous] = this.#masters
        return new Encrypter(
            current!.bytes,
            previous.map((key) => key.bytes),
            purpose,
        )
    }

    get purpose(): string {
        return this.#purpose
    }

    /** The id of the current key: the first 8 hex characters of its SHA-256. */
    get keyId(): string {
        return this.#masters[0]!.id
    }

    encryptString(text: string): string {
        const key = this.#encryption[0]!
        const salt = randomBytes(16)
        const nonce = randomBytes(12)
        const cipher = createCipheriv('aes-256-gcm', messageKey(key, salt), nonce)
        cipher.setAAD(Buffer.from(`v2:${key.id}`))
        const ciphertext = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
        return base64url(
            Buffer.from(
                JSON.stringify({
                    v: 2,
                    k: key.id,
                    s: base64url(salt),
                    n: base64url(nonce),
                    c: base64url(ciphertext),
                    t: base64url(cipher.getAuthTag()),
                }),
            ),
        )
    }

    decryptString(payload: string): string {
        const fields = fieldsOf(payload)
        if (fields === null) throw new DecryptError()
        const { v, k, s, n, c, t } = fields
        if (typeof k !== 'string' || typeof n !== 'string' || typeof c !== 'string' || typeof t !== 'string') throw new DecryptError()
        // A payload is accepted only as encryptString() writes it: its version's fields in this order, nothing else, and
        // each value spelled exactly. Otherwise many strings would decrypt to the same value.
        let written: string
        if (v === 2 && typeof s === 'string') written = JSON.stringify({ v: 2, k, s, n, c, t })
        else if (v === 1) written = JSON.stringify({ v: 1, k, n, c, t })
        else throw new DecryptError()
        if (base64url(Buffer.from(written)) !== payload) throw new DecryptError()
        const key = this.#encryption.find((candidate) => candidate.id === k)
        if (key === undefined) throw new DecryptError()
        const nonce = decodeExactly(n)
        const ciphertext = decodeExactly(c)
        const tag = decodeExactly(t)
        if (nonce === null || ciphertext === null || tag === null || nonce.length !== 12 || tag.length !== 16) throw new DecryptError()
        let cipherKey = key.bytes
        if (v === 2) {
            const salt = decodeExactly(s as string)
            if (salt === null || salt.length !== 16) throw new DecryptError()
            cipherKey = messageKey(key, salt)
        }
        try {
            const decipher = createDecipheriv('aes-256-gcm', cipherKey, nonce)
            decipher.setAAD(Buffer.from(`v${v}:${key.id}`))
            decipher.setAuthTag(tag)
            return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
        } catch {
            throw new DecryptError()
        }
    }

    /**
     * Whether a payload that already decrypted was written in the current format with the current key: such a value
     * need not be encrypted again, one made with a previous key or by an earlier release should be. It reads only the
     * payload's version and key id, which every purpose shares: it does not authenticate the payload, so decrypt first.
     */
    isCurrent(payload: string): boolean {
        const fields = fieldsOf(payload)
        return fields !== null && fields.v === 2 && fields.k === this.#encryption[0]!.id
    }

    encrypt(value: JsonValue): string {
        return this.encryptString(JSON.stringify(value))
    }

    decrypt<T = JsonValue>(payload: string): T {
        const text = this.decryptString(payload)
        try {
            return JSON.parse(text) as T
        } catch {
            throw new DecryptError()
        }
    }

    /** An HMAC-SHA256 signature of `text`, base64url, with the current key. */
    sign(text: string): string {
        return createHmac('sha256', this.#signing[0]!.bytes).update(text).digest('base64url')
    }

    /**
     * Whether `signature` was made for `text` by the current or a previous key, spelled exactly as sign() writes it.
     * Constant-time.
     */
    verify(text: string, signature: string): boolean {
        const given = decodeExactly(signature)
        let valid = false
        for (const key of this.#signing) {
            const expected = createHmac('sha256', key.bytes).update(text).digest()
            if (given !== null && given.length === expected.length && timingSafeEqual(given, expected)) valid = true
        }
        return valid
    }
}

function encrypter(helper: string): Encrypter {
    return scope(helper).app.resolve(Encrypter)
}

/** Encryption and signing with the current application's key. */
export const crypt = Object.freeze({
    encrypt: (value: JsonValue): string => encrypter('crypt.encrypt()').encrypt(value),
    decrypt: <T = JsonValue>(payload: string): T => encrypter('crypt.decrypt()').decrypt<T>(payload),
    encryptString: (text: string): string => encrypter('crypt.encryptString()').encryptString(text),
    decryptString: (payload: string): string => encrypter('crypt.decryptString()').decryptString(payload),
    sign: (text: string): string => encrypter('crypt.sign()').sign(text),
    verify: (text: string, signature: string): boolean => encrypter('crypt.verify()').verify(text, signature),
})
