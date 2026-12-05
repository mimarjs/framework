// Email verification: `verification.send(user, verification.verify)` mails a signed link holding the user's id and a
// hash of their address; `verification.verify(request)` checks it and sets emailVerifiedAt. A link stops working when
// it expires, when it is altered, and when the address changes.
import { createHash } from 'node:crypto'
import { MimarError } from '../errors/index.ts'
import { type Handler, type HttpRequest, InvalidSignatureError, rateLimit, signUrl } from '../http/index.ts'
import { route } from '../routing/index.ts'
import { currentApplication } from '../scope/index.ts'
import { milliseconds, now } from '../time/index.ts'
import { type AuthUser, keyOf, requireUser, type UserRow, userOrFail } from './auth.ts'
import { InvalidVerificationLinkError } from './errors.ts'
import { AuthManager, type SessionGuard, sameText } from './manager.ts'
import { emailGuard, minutesOf, nameOf, onAppUrl } from './passwords.ts'

/** The page a verification link opens: its route takes the user's id and the hash of the address. */
export type VerificationPage = Handler<{ id: string; hash: string }>

/** The hash of an address in a verification link: a new address makes earlier links stop working. */
function addressHash(email: string): string {
    return createHash('sha256').update(email).digest('hex')
}

function verifiableGuard(auth: AuthManager, helper: string): SessionGuard {
    const guard = emailGuard(auth, helper)
    if (guard.verifiable) return guard
    throw new MimarError(
        'E_NOT_VERIFIABLE',
        `${helper} sets emailVerifiedAt, and ${guard.model.name} has no such column. Declare it: emailVerifiedAt: column.timestamp().nullable().`,
    )
}

function isVerified(user: UserRow): boolean {
    return user.emailVerifiedAt !== null && user.emailVerifiedAt !== undefined
}

function link(auth: AuthManager, guard: SessionGuard, user: UserRow, page: VerificationPage): string {
    const path = route(page, { id: keyOf(guard, user), hash: addressHash(user.email as string) })
    return signUrl(onAppUrl(auth, path), now().add({ milliseconds: milliseconds(auth.config.verifyExpires) })).toString()
}

/** The signed verification link for `user`, valid for AUTH_VERIFY_EXPIRES: for an application that sends its own mail. */
function url(user: object, page: VerificationPage): string {
    const auth = currentApplication('verification.url()').resolve(AuthManager)
    const guard = verifiableGuard(auth, 'verification.url()')
    return link(auth, guard, requireUser(guard, user, 'verification.url()'), page)
}

/**
 * Mails `user` a signed link to `page`, valid for AUTH_VERIFY_EXPIRES. Sends nothing when the address is verified
 * already, or when a link went to the same address less than a minute ago. Resolves whether it sent one.
 */
async function send(user: object, page: VerificationPage): Promise<boolean> {
    const auth = currentApplication('verification.send()').resolve(AuthManager)
    const guard = verifiableGuard(auth, 'verification.send()')
    const row = requireUser(guard, user, 'verification.send()')
    if (isVerified(row)) return false
    const address = row.email as string
    const url = link(auth, guard, row, page)
    const attempt = await rateLimit.hit(`verification:${String(keyOf(guard, row))}:${addressHash(address)}`, { perMinute: 1 })
    if (!attempt.allowed) return false
    await auth.mail('verify', row, { url, email: address, name: nameOf(row), minutes: minutesOf(auth.config.verifyExpires) })
    return true
}

/**
 * Checks the link the signed-in user opened and marks their address verified; returns the user. A guest is sent to sign
 * in, and back to the link after. An altered or expired link is InvalidSignatureError; a link for another user or an
 * earlier address is InvalidVerificationLinkError (both 403). Opening a link again changes nothing.
 */
async function verify(request: HttpRequest<{ id: string; hash: string }>): Promise<AuthUser> {
    const auth = currentApplication('verification.verify()').resolve(AuthManager)
    const guard = verifiableGuard(auth, 'verification.verify()')
    const user = requireUser(guard, userOrFail(), 'verification.verify()')
    if (!request.hasValidSignature()) throw new InvalidSignatureError()
    const id = request.param('id')
    const hash = request.param('hash')
    if (id !== String(keyOf(guard, user)) || !sameText(hash, addressHash(user.email as string))) {
        throw new InvalidVerificationLinkError()
    }
    if (!isVerified(user)) await user.update({ emailVerifiedAt: now() })
    return user as unknown as AuthUser
}

/** Email verification links: send one, build one, check one. */
export const verification = Object.freeze({ send, url, verify })
