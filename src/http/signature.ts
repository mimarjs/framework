// Signed URLs: an HMAC-SHA256 over the path and the sorted query, with the application key's URL sub-key. Previous keys
// are accepted, so rotating APP_KEY does not break links already sent.
import { Encrypter } from '../crypt/index.ts'
import { HttpError } from '../errors/index.ts'
import { scope } from '../scope/index.ts'
import { now } from '../time/index.ts'

/** A signed URL whose signature is missing, wrong or expired: 403. */
export class InvalidSignatureError extends HttpError {
    constructor() {
        super(403, 'Invalid signature.', {}, 'E_INVALID_SIGNATURE')
    }
}

function canonical(url: URL): string {
    const query = [...url.searchParams].filter(([key]) => key !== 'signature').sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    const search = new URLSearchParams(query).toString()
    return `${url.pathname}${search ? `?${search}` : ''}`
}

function signer(helper: string): Encrypter {
    return scope(helper).app.resolve(Encrypter).forPurpose('url')
}

/** Adds `signature` (and `expires`, in seconds since the epoch, when given) to a URL. */
export function signUrl(url: URL, expires?: Temporal.Instant): URL {
    const signed = new URL(url)
    signed.searchParams.delete('signature')
    if (expires !== undefined) signed.searchParams.set('expires', String(Math.floor(expires.epochMilliseconds / 1000)))
    signed.searchParams.set('signature', signer('signedRoute()').sign(canonical(signed)))
    return signed
}

/** Whether a URL carries a valid signature that has not expired. */
export function verifySignedUrl(url: URL): boolean {
    const signature = url.searchParams.get('signature')
    if (signature === null) return false
    if (!signer('hasValidSignature()').verify(canonical(url), signature)) return false
    const expires = url.searchParams.get('expires')
    if (expires === null) return true
    return /^\d+$/.test(expires) && Number(expires) * 1000 > now().epochMilliseconds
}
