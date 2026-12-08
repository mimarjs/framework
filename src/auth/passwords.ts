// Password reset: `passwords.sendResetLink(email, resetPassword.show)` mails a link to the application's reset page;
// `passwords.reset({ email, token, password })` checks the token and saves the new password. Neither tells whether an
// account has the address: the same outcome, the same message, and the mail goes out after the response.
import { MimarError } from '../errors/index.ts'
import { Password } from '../hash/index.ts'
import type { Handler } from '../http/index.ts'
import { route } from '../routing/index.ts'
import { currentApplication, defer } from '../scope/index.ts'
import { milliseconds } from '../time/index.ts'
import { ValidationError } from '../validation/index.ts'
import { type AuthUser, type UserModel, type UserRow, updatePassword } from './auth.ts'
import { AuthManager, type SessionGuard } from './manager.ts'
import { newResetToken } from './tokens.ts'

/** The one message for an unknown address, a wrong token and an expired one. */
const invalidToken = 'This password reset token is invalid.'

/** The guard, when its model has the email column resets and verification use. */
export function emailGuard(auth: AuthManager, helper: string): SessionGuard {
    const guard = auth.requireGuard(helper)
    if (guard.hasEmail) return guard
    throw new MimarError(
        'E_NO_EMAIL_COLUMN',
        `${helper} finds users by their email address, and ${guard.model.name} has no email column. Declare it: email: column.string().`,
    )
}

/** The user's `name`, for the mail's greeting, when the model has one. */
export function nameOf(user: UserRow): string | null {
    return typeof user.name === 'string' && user.name !== '' ? user.name : null
}

/** Whole minutes, for "the link expires in 60 minutes". */
export function minutesOf(duration: Temporal.Duration): number {
    return Math.max(1, Math.round(milliseconds(duration) / 60_000))
}

/**
 * A route's path as a link for mail: on APP_URL, never on the request's host, so a forged Host header cannot point a
 * reset link at another site. A route with its own domain keeps it.
 */
export function onAppUrl(auth: AuthManager, path: string): URL {
    return new URL(path, auth.appUrl)
}

function findUser(guard: SessionGuard, email: string): Promise<UserRow | null> {
    return (guard.model as unknown as UserModel).query().where('email', email).first()
}

/** The user `email` names, when `token` is that address's current reset token. */
async function check(helper: string, email: unknown, token: unknown): Promise<UserRow | null> {
    const auth = currentApplication(helper).resolve(AuthManager)
    const guard = emailGuard(auth, helper)
    if (typeof email !== 'string' || typeof token !== 'string' || email === '' || token === '') return null
    const user = await findUser(guard, email)
    if (user === null) return null
    return (await auth.resetTokens.check(user.email as string, token, milliseconds(auth.config.resetExpires))) ? user : null
}

/**
 * Mails the account with this address a link to `page`, the application's reset page, whose route takes the token:
 * `/reset-password/:token`, with the address in the query. Resolves the same way whether or not an account has the
 * address. A new link replaces the last one; none is sent within a minute of the last.
 */
async function sendResetLink(email: string, page: Handler<{ token: string }>): Promise<void> {
    const auth = currentApplication('passwords.sendResetLink()').resolve(AuthManager)
    const guard = emailGuard(auth, 'passwords.sendResetLink()')
    if (typeof email !== 'string' || email === '') {
        throw new MimarError(
            'E_INVALID_EMAIL',
            'passwords.sendResetLink() takes the address as a string: passwords.sendResetLink(form.email, resetPassword.show).',
        )
    }
    // The link is built before the lookup, so a page without a route fails for every address alike.
    const token = newResetToken()
    const url = onAppUrl(auth, route(page, { token }, { email })).toString()
    const user = await findUser(guard, email)
    if (user === null) return
    const address = user.email as string
    const data = { url, token, email: address, name: nameOf(user), minutes: minutesOf(auth.config.resetExpires) }
    // Before the response a known address and an unknown one take the same work, one lookup. The token is kept and the
    // mail sent after it, so neither the cache's round trips nor the mail tell which addresses have an account.
    defer(async () => {
        if (await auth.resetTokens.store(address, token, milliseconds(auth.config.resetExpires))) await auth.mail('reset', user, data)
    })
}

/**
 * The user the address and token belong to, or null for an unknown address, a wrong token or an expired one. The token
 * stays usable: call it on the reset page to tell the user early that the link no longer works.
 */
async function validate(email: string, token: string): Promise<AuthUser | null> {
    return (await check('passwords.validate()', email, token)) as AuthUser | null
}

/**
 * Checks the token and saves the new password, which signs the user out on every other device; returns the user. The
 * token works once. An unknown address, a wrong token and an expired one are the same ValidationError, on `email`.
 */
async function reset(input: { readonly email: string; readonly token: string; readonly password: Password }): Promise<AuthUser> {
    if (!(input?.password instanceof Password)) {
        throw new MimarError('E_NOT_A_PASSWORD', 'passwords.reset() takes the new password as a Password, which v.password() gives.')
    }
    const user = await check('passwords.reset()', input.email, input.token)
    if (user === null) throw ValidationError.withMessages({ email: invalidToken })
    // Used up before the password changes: of two requests with the token, only the one that removes it goes on.
    if (
        !(await currentApplication('passwords.reset()')
            .resolve(AuthManager)
            .resetTokens.use(user.email as string))
    ) {
        throw ValidationError.withMessages({ email: invalidToken })
    }
    await updatePassword(user, input.password)
    return user as unknown as AuthUser
}

/** Password reset links: send one, check one, use one. */
export const passwords = Object.freeze({ sendResetLink, validate, reset })
