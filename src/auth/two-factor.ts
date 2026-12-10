// Two-factor authentication with an authenticator app: time-based one-time passwords (TOTP, RFC 6238, as Google
// Authenticator and the others read them: SHA-1, six digits, 30 seconds), the setup URL and its QR code, and recovery
// codes. Storing the secret and the codes, and the pages, are the application's: the starter kits' two-factor option.
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { MimarError } from '../errors/index.ts'
import { currentApplication } from '../scope/index.ts'
import { AuthManager } from './manager.ts'
import { qrCodeSvg } from './qr-code.ts'

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
const period = 30
const digits = 6
/** How far either side of the current step a code is accepted: one step, as Fortify and Google Authenticator do. */
const window = 1

/** RFC 4648 base32, without padding. */
function base32(bytes: Uint8Array): string {
    let bits = 0
    let value = 0
    let output = ''
    for (const byte of bytes) {
        value = (value << 8) | byte
        bits += 8
        while (bits >= 5) {
            output += alphabet[(value >>> (bits - 5)) & 31]
            bits -= 5
        }
    }
    if (bits > 0) output += alphabet[(value << (5 - bits)) & 31]
    return output
}

/** The bytes of a base32 secret; spaces, hyphens, padding and lower case are allowed, as people type them. */
function decodeSecret(secret: string, helper: string): Buffer {
    const text = secret.replace(/[\s=-]/g, '').toUpperCase()
    if (text === '' || /[^A-Z2-7]/.test(text)) {
        throw new MimarError('E_INVALID_TWO_FACTOR_SECRET', `${helper} takes a base32 secret, as twoFactor.generateSecret() makes.`)
    }
    let bits = 0
    let value = 0
    const bytes: number[] = []
    for (const character of text) {
        value = (value << 5) | alphabet.indexOf(character)
        bits += 5
        if (bits >= 8) {
            bytes.push((value >>> (bits - 8)) & 255)
            bits -= 8
        }
    }
    return Buffer.from(bytes)
}

/** The code for one 30-second step (HOTP, RFC 4226, with the step as the counter). */
function codeAt(key: Buffer, step: number): string {
    const counter = Buffer.alloc(8)
    counter.writeBigUInt64BE(BigInt(step))
    const hmac = createHmac('sha1', key).update(counter).digest()
    const offset = hmac[hmac.length - 1]! & 0x0f
    const binary = (hmac.readUInt32BE(offset) & 0x7fffffff) % 10 ** digits
    return binary.toString().padStart(digits, '0')
}

function manager(helper: string): AuthManager {
    return currentApplication(helper).resolve(AuthManager)
}

/** The current 30-second step on the application's clock. */
function currentStep(auth: AuthManager): number {
    return Math.floor(auth.clock.now().epochMilliseconds / 1000 / period)
}

/** A cache key for a secret that does not hold the secret. */
function secretKey(secret: string): string {
    return createHash('sha256')
        .update(secret.replace(/[\s=-]/g, '').toUpperCase())
        .digest('base64url')
}

const recoveryAlphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'

function recoveryPart(): string {
    let part = ''
    for (let index = 0; index < 10; index++) part += recoveryAlphabet[randomInt(recoveryAlphabet.length)]
    return part
}

/** What `twoFactor.url()` puts in the setup URL. */
export interface TwoFactorUrlOptions {
    /** Who the account is with, as the authenticator app lists it: the application's name. */
    readonly issuer: string
    /** Whose account: the user's email address. */
    readonly account: string
    /** The base32 secret from `twoFactor.generateSecret()`. */
    readonly secret: string
}

/** Equal-length digests, so codes of any length compare in constant time. */
function digest(text: string): Buffer {
    return createHash('sha256').update(text).digest()
}

/**
 * Two-factor authentication with an authenticator app: a secret, the setup URL and its QR code, checking a code, and
 * recovery codes. Keep the secret and the recovery codes in `column.encrypted()` columns.
 */
export const twoFactor = Object.freeze({
    /** A new secret: 20 random bytes (160 bits, as RFC 4226 recommends), in base32. */
    generateSecret(): string {
        return base32(randomBytes(20))
    },

    /**
     * The `otpauth://` URL an authenticator app reads, usually from its QR code:
     * `otpauth://totp/Acme:ada%40example.com?secret=…&issuer=Acme&algorithm=SHA1&digits=6&period=30`.
     */
    url({ issuer, account, secret }: TwoFactorUrlOptions): string {
        decodeSecret(secret, 'twoFactor.url()')
        const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`
        return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${digits}&period=${period}`
    },

    /** An SVG of `text` (the setup URL) as a QR code, to put in a page as it is. */
    qrCode(text: string): string {
        return qrCodeSvg(text)
    },

    /**
     * Whether `code` is the secret's code now, or one 30-second step either side. Each step's code is accepted once,
     * and none older than the last one accepted, so a code seen over someone's shoulder cannot be used again. The steps
     * are remembered in the default cache store. Spaces in the code are ignored; anything but six digits is false.
     */
    async verify(secret: string, code: string): Promise<boolean> {
        const key = decodeSecret(secret, 'twoFactor.verify()')
        const given = typeof code === 'string' ? code.replace(/\s/g, '') : ''
        if (!/^\d{6}$/.test(given)) return false
        const auth = manager('twoFactor.verify()')
        const now = currentStep(auth)
        let matched: number | null = null
        for (let step = now - window; step <= now + window; step++) {
            // Every step is compared, in constant time, so the time taken does not tell which one matched.
            if (timingSafeEqual(Buffer.from(codeAt(key, step)), Buffer.from(given)) && matched === null) matched = step
        }
        if (matched === null) return false
        const cache = auth.cache()
        const id = secretKey(secret)
        const last = await cache.get<number>(`mimar:two-factor:last:${id}`)
        if (typeof last === 'number' && matched <= last) return false
        // Two requests with the same code at once: only one adds the step.
        if (!(await cache.add(`mimar:two-factor:step:${id}:${matched}`, true, '2 minutes'))) return false
        await cache.put(`mimar:two-factor:last:${id}`, matched, '2 minutes')
        return true
    },

    /** Eight new recovery codes, `xxxxxxxxxx-xxxxxxxxxx`, each good for one sign-in in place of a code. */
    recoveryCodes(count = 8): string[] {
        return Array.from({ length: count }, () => `${recoveryPart()}-${recoveryPart()}`)
    },

    /**
     * The recovery codes left once `code` is used, or null when it is none of them. Every code is compared in constant
     * time; spaces around the given code are ignored. Save what it returns, so the code cannot be used again.
     */
    redeemRecoveryCode(codes: readonly string[], code: string): string[] | null {
        const given = digest(typeof code === 'string' ? code.trim() : '')
        let found = -1
        codes.forEach((candidate, index) => {
            if (timingSafeEqual(digest(candidate), given) && found === -1) found = index
        })
        return found === -1 ? null : codes.toSpliced(found, 1)
    },

    /** The secret's code now, on the application's clock: for tests, which sign in with it. */
    code(secret: string): string {
        return codeAt(decodeSecret(secret, 'twoFactor.code()'), currentStep(manager('twoFactor.code()')))
    },
})
