// Reading the signed-in user, and signing in and out: `auth.user()`, `auth.attempt()`, `auth.login()`, `auth.logout()`.
import { db } from '../db/index.ts'
import { MimarError } from '../errors/index.ts'
import { Hasher, Password, type PasswordHash } from '../hash/index.ts'
import { type Handler, type HttpResponse, redirect } from '../http/index.ts'
import { type RouteArgs, route } from '../routing/index.ts'
import { currentApplication, userSlot } from '../scope/index.ts'
import { type Session, sessionSlot, userSessionKey } from '../session/index.ts'
import type { Register } from '../support/index.ts'
import { ValidationError } from '../validation/index.ts'
import { AuthenticationError, intendedKey } from './errors.ts'
import { AuthManager, newRememberToken, passwordDigest, rememberTokenHash, type SessionGuard } from './manager.ts'
import { AuthState, currentState } from './state.ts'

/** The user model's rows, as `interface Register { user: User }` declares them. */
export type AuthUser = Register extends { user: infer U } ? U : { readonly id: number | string }

/** What `auth.attempt()` looks a user up by: the username column, any other conditions, and the password. */
export type Credentials = { readonly password: Password } & { readonly [column: string]: unknown }

/** The session key that holds the signed-in user's id and password digest. */
export const sessionKey = userSessionKey

/** The session key that holds when the signed-in user last confirmed their password, in epoch milliseconds. */
export const confirmedKey = 'auth.password_confirmed_at'

/** What the session holds for a signed-in user. */
export interface SessionLogin {
    readonly id: string | number
    readonly password: string
}

export interface UserRow {
    readonly [property: string]: unknown
    update(values: Record<string, unknown>): Promise<unknown>
}

export interface UserModel {
    find(id: unknown): Promise<UserRow | null>
    query(): { where(column: string, value: unknown): ReturnType<UserModel['query']>; first(): Promise<UserRow | null> }
}

function manager(helper: string): AuthManager {
    return currentApplication(helper).resolve(AuthManager)
}

function requireSession(helper: string): Session {
    const session = sessionSlot.get()
    if (session !== undefined) return session
    throw new MimarError(
        'E_AUTH_NO_SESSION',
        `${helper} needs a session: sign users in and out from a route in routes/web.ts. An API route authenticates each request with authVia().`,
    )
}

function requireState(helper: string): AuthState {
    const state = currentState()
    if (state !== undefined) return state
    throw new MimarError(
        'E_AUTH_NO_SESSION',
        `${helper} runs in a request of the web group, which reads the signed-in user once withAuth((auth) => auth.session(User)) is set up in bootstrap/app.ts.`,
    )
}

export function requireUser(guard: SessionGuard, user: unknown, helper: string): UserRow {
    if (user instanceof guard.model) return user as unknown as UserRow
    throw new MimarError('E_NOT_A_USER', `${helper} takes a row of ${guard.model.name}, the model auth.session() names.`)
}

export function keyOf(guard: SessionGuard, user: UserRow): string | number {
    return user[guard.key] as string | number
}

/** The session's record of a signed-in user. */
export function loginRecord(guard: SessionGuard, user: UserRow): SessionLogin {
    return { id: keyOf(guard, user), password: passwordDigest(user.password) }
}

/** The "remember me" cookie's value: the user's id, their remember token and the password digest. */
export function rememberValue(guard: SessionGuard, user: UserRow, token: string): string {
    return JSON.stringify([keyOf(guard, user), token, passwordDigest(user.password)])
}

/** Writes the remember token's hash without touching `updatedAt`, as Laravel does. */
async function storeRememberToken(guard: SessionGuard, user: UserRow, token: string): Promise<void> {
    await db
        .table(guard.model.table)
        .where(guard.keyColumn, keyOf(guard, user))
        .update({ [guard.rememberColumn!]: rememberTokenHash(token) })
}

function rememberColumn(guard: SessionGuard, helper: string): string {
    if (guard.rememberColumn !== null) return guard.rememberColumn
    throw new MimarError(
        'E_NO_REMEMBER_TOKEN',
        `${helper}: "remember me" needs a rememberToken column on ${guard.model.name}: rememberToken: column.string().nullable().hidden(), and table.rememberToken() in its migration.`,
    )
}

/**
 * Gives the user a new remember token, which ends every "remember me" cookie they hold; returns it. The table keeps only
 * its hash.
 */
async function rotateRememberToken(guard: SessionGuard, user: UserRow): Promise<string> {
    const token = newRememberToken()
    await storeRememberToken(guard, user, token)
    return token
}

async function login(user: object, options: { remember?: boolean } = {}): Promise<void> {
    const auth = manager('auth.login()')
    const guard = auth.requireGuard('auth.login()')
    const row = requireUser(guard, user, 'auth.login()')
    const session = requireSession('auth.login()')
    const state = requireState('auth.login()')
    session.regenerate()
    session.put(sessionKey, { ...loginRecord(guard, row) })
    state.current = row
    state.remembered = false
    if (options.remember === true) {
        rememberColumn(guard, 'auth.login()')
        // The table holds only the token's hash, so the cookie gets a new token, which ends the user's earlier cookies.
        const token = await rotateRememberToken(guard, row)
        state.cookie = { kind: 'set', value: rememberValue(guard, row, token) }
        state.remembered = true
    }
}

/**
 * The user's stored password hash, or null when there is none (an account made through a social login provider) or the
 * hasher cannot read it (empty, a placeholder, another algorithm's hash): such an account has no usable password. An
 * unreadable hash is reported, once per user.
 */
function readableHash(auth: AuthManager, guard: SessionGuard, hasher: Hasher, user: UserRow): PasswordHash | null {
    const stored = user.password
    if (stored === null) return null
    let cause: unknown
    if (typeof stored === 'string') {
        try {
            // needsRehash() reads the stored string as check() does, without the cost of a check.
            hasher.needsRehash(stored)
            return stored as PasswordHash
        } catch (error) {
            if (!(error instanceof MimarError) || error.code !== 'E_INVALID_HASH') throw error
            cause = error
        }
    }
    auth.reportUnreadableHash(guard, keyOf(guard, user), cause)
    return null
}

/**
 * The user the credentials name, when the password is theirs; else null. One hash check whether or not a user matched,
 * and whether or not their stored hash is readable, so the time taken does not tell which addresses have an account. A
 * hash made at an older cost is made again.
 */
async function verifyCredentials(helper: string, credentials: Credentials): Promise<UserRow | null> {
    const app = currentApplication(helper)
    const auth = app.resolve(AuthManager)
    const guard = auth.requireGuard(helper)
    const call = helper.slice(0, -2)
    const { password, ...conditions } = credentials
    if (!(password instanceof Password)) {
        throw new MimarError(
            'E_NOT_A_PASSWORD',
            `${helper} takes the password as a Password, which v.password() gives: ${call}({ email, password }).`,
        )
    }
    if (typeof conditions[guard.username] !== 'string') {
        throw new MimarError(
            'E_INVALID_CREDENTIALS',
            `${helper} needs the ${guard.username} as a string: ${call}({ ${guard.username}, password }).`,
        )
    }
    let query = (guard.model as unknown as UserModel).query()
    for (const [column, value] of Object.entries(conditions)) {
        if (value === undefined) throw new MimarError('E_INVALID_CREDENTIALS', `${helper} was given undefined for "${column}".`)
        query = query.where(column, value)
    }
    const user = await query.first()
    const hasher = app.resolve(Hasher)
    const stored = user === null ? null : readableHash(auth, guard, hasher, user)
    const valid = await hasher.check(password, stored ?? (await auth.dummyHash(hasher)))
    if (user === null || stored === null || !valid) return null
    if (hasher.needsRehash(stored)) await user.update({ password })
    return user
}

async function attempt(credentials: Credentials, options: { remember?: boolean } = {}): Promise<AuthUser> {
    const user = await verifyCredentials('auth.attempt()', credentials)
    if (user === null) {
        const { username } = manager('auth.attempt()').requireGuard('auth.attempt()')
        throw ValidationError.withMessages({ [username]: 'These credentials do not match our records.' })
    }
    await login(user, options)
    return user as unknown as AuthUser
}

async function validate(credentials: Credentials): Promise<AuthUser | null> {
    return (await verifyCredentials('auth.validate()', credentials)) as AuthUser | null
}

/**
 * Checks the signed-in user's password again, as `confirmPassword()` asks, and records the time in the session. A wrong
 * password, or a user who has none (one who signs in only through a social login provider), is a ValidationError on
 * `password`. One hash check either way.
 */
async function confirmPassword(password: Password): Promise<void> {
    const helper = 'auth.confirmPassword()'
    const auth = manager(helper)
    const guard = auth.requireGuard(helper)
    const session = requireSession(helper)
    const row = requireUser(guard, userOrFail(), helper)
    if (!(password instanceof Password)) {
        throw new MimarError(
            'E_NOT_A_PASSWORD',
            `${helper} takes the password as a Password, which v.password() gives: auth.confirmPassword(form.password).`,
        )
    }
    const hasher = currentApplication(helper).resolve(Hasher)
    const stored = readableHash(auth, guard, hasher, row)
    const valid = await hasher.check(password, stored ?? (await auth.dummyHash(hasher)))
    if (stored === null || !valid) throw ValidationError.withMessages({ password: 'The provided password is incorrect.' })
    session.put(confirmedKey, auth.clock.now().epochMilliseconds)
}

async function logout(): Promise<void> {
    const auth = manager('auth.logout()')
    const state = requireState('auth.logout()')
    const session = requireSession('auth.logout()')
    const user = state.current as UserRow | null
    // A new remember token ends the "remember me" cookies the user holds, as signing out should.
    const remembers = state.remembered || (typeof user?.rememberToken === 'string' && user.rememberToken !== '')
    if (user !== null && auth.guard !== null && auth.guard.rememberColumn !== null && remembers) {
        await rotateRememberToken(auth.guard, user)
    }
    state.current = null
    state.remembered = false
    state.cookie = { kind: 'clear' }
    session.invalidate()
}

/** After the current user's password changed: keeps this session (and its "remember me" cookie) signed in. */
async function keepThisDevice(guard: SessionGuard, user: UserRow, token: string | null): Promise<void> {
    const state = currentState()
    const session = sessionSlot.get()
    if (state === undefined || session === undefined) return
    const current = state.current as UserRow | null
    if (current === null || keyOf(guard, current) !== keyOf(guard, user)) return
    state.current = user
    session.put(sessionKey, { ...loginRecord(guard, user) })
    if (state.remembered && token !== null) state.cookie = { kind: 'set', value: rememberValue(guard, user, token) }
}

/**
 * Forgets the user's password reset link before their password changes: a link mailed earlier, which someone who read
 * the mailbox may hold, must not work after the user changed the password themselves.
 */
async function forgetResetToken(auth: AuthManager, guard: SessionGuard, user: UserRow): Promise<void> {
    if (guard.hasEmail && typeof user.email === 'string') await auth.resetTokens.use(user.email)
}

async function logoutOtherDevices(password: Password): Promise<void> {
    const app = currentApplication('auth.logoutOtherDevices()')
    const auth = app.resolve(AuthManager)
    const guard = auth.requireGuard('auth.logoutOtherDevices()')
    const user = requireUser(guard, userOrFail(), 'auth.logoutOtherDevices()')
    const hasher = app.resolve(Hasher)
    const stored = password instanceof Password ? readableHash(auth, guard, hasher, user) : null
    if (stored === null || !(await hasher.check(password, stored))) {
        throw ValidationError.withMessages({ password: 'The password is incorrect.' })
    }
    await forgetResetToken(auth, guard, user)
    // Hashing the same password again gives a new hash, so every other session's digest stops matching.
    await user.update({ password })
    const token = guard.rememberColumn === null ? null : await rotateRememberToken(guard, user)
    await keepThisDevice(guard, user, token)
}

export async function updatePassword(user: object, password: Password): Promise<void> {
    const auth = manager('auth.updatePassword()')
    const guard = auth.requireGuard('auth.updatePassword()')
    const row = requireUser(guard, user, 'auth.updatePassword()')
    if (!(password instanceof Password)) {
        throw new MimarError('E_NOT_A_PASSWORD', 'auth.updatePassword() takes a Password, which v.password() gives.')
    }
    await forgetResetToken(auth, guard, row)
    await row.update({ password })
    const token = guard.rememberColumn === null ? null : await rotateRememberToken(guard, row)
    await keepThisDevice(guard, row, token)
}

function user(): AuthUser | null {
    return (userSlot.get()?.current ?? null) as AuthUser | null
}

export function userOrFail(): AuthUser {
    const current = user()
    if (current === null) throw new AuthenticationError()
    return current
}

/** Where the guest was going when they were sent to sign in, else `fallback`'s route. */
function redirectIntended<H extends Handler<any>>(fallback: H, ...args: RouteArgs<H>): HttpResponse<null> {
    const intended = sessionSlot.get()?.pull<string>(intendedKey)
    // A path on this site: one slash, not two, and not a slash and a backslash, which browsers read as two.
    if (typeof intended === 'string' && /^\/(?![/\\])/.test(intended)) return redirect(intended)
    return redirect(route(fallback, ...args))
}

/** Runs `work` with `user` signed in: for jobs, commands and tests, where no request carries a session. */
function actingAs<T>(user: object | null, work: () => T): T {
    return userSlot.with(new AuthState(user), work)
}

/** The signed-in user, and signing in and out. */
export const auth = Object.freeze({
    /** The signed-in user, or null for a guest. */
    user,
    /** The signed-in user; a guest gets AuthenticationError (401, or the login page). */
    userOrFail,
    /** The signed-in user's id, or null. */
    id: (): (AuthUser extends { id: infer I } ? I : number | string) | null => {
        const current = user() as { id?: unknown } | null
        return (current?.id ?? null) as never
    },
    /** Whether someone is signed in. */
    check: (): boolean => user() !== null,
    /**
     * Signs in the user the credentials name, when the password matches. Throws ValidationError on the username field
     * otherwise, with the same message for an unknown user and a wrong password.
     */
    attempt,
    /**
     * The user the credentials name when the password matches, else null, without signing anyone in: Laravel's
     * Auth::validate(), returning the user. For routes without a session, such as one that issues API tokens.
     */
    validate,
    /** Signs `user` in: a new session id, and with `remember` a "remember me" cookie. */
    login,
    /** Signs out: the session is emptied and gets a new id and CSRF token; the "remember me" cookie ends. */
    logout,
    /** Signs the user out everywhere else, after checking their password. */
    logoutOtherDevices,
    /** Saves a new password and signs the user out everywhere else. */
    updatePassword,
    /**
     * Checks the signed-in user's password again and records the time, which `confirmPassword()` reads; a wrong one is
     * a ValidationError on `password`. For the page `confirmPassword()` sends users to.
     */
    confirmPassword,
    redirectIntended,
    actingAs,
})
