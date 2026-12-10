// The auth middleware: `startAuth()` (in the web group once a guard is set up) reads the signed-in user from the
// session or the "remember me" cookie; `authenticate()`, `guest()` and `verified()` guard routes; `authVia()`
// authenticates a request from what it carries (a bearer token).
import { HttpError } from '../errors/index.ts'
import { defineMiddleware, type HttpRequest, type HttpResponse, json, type Middleware, redirect } from '../http/index.ts'
import { currentApplication, userSlot } from '../scope/index.ts'
import { type Session, sessionSlot } from '../session/index.ts'
import { milliseconds } from '../time/index.ts'
import { type AuthUser, confirmedKey, loginRecord, type SessionLogin, sessionKey } from './auth.ts'
import { AuthenticationError, pagePath, rememberIntended, wantsJson } from './errors.ts'
import { AuthManager, passwordDigest, rememberTokenHash, type SessionGuard, sameText } from './manager.ts'
import { AuthState } from './state.ts'

type Row = { readonly [property: string]: unknown }

async function find(guard: SessionGuard, id: unknown): Promise<Row | null> {
    if (typeof id !== 'string' && typeof id !== 'number') return null
    return (guard.model as unknown as { find(id: unknown): Promise<Row | null> }).find(id)
}

function digestMatches(user: Row, digest: unknown): boolean {
    return typeof digest === 'string' && sameText(passwordDigest(user.password), digest)
}

/** The user the session names, when their password is still the one they signed in with. */
async function fromSession(guard: SessionGuard, session: Session, state: AuthState): Promise<boolean> {
    const record = session.get<SessionLogin>(sessionKey)
    if (record === undefined) return false
    const user = await find(guard, record?.id)
    if (user !== null && digestMatches(user, record?.password)) {
        state.current = user
        return true
    }
    // The user is gone, or their password changed since: this session is signed out.
    session.invalidate()
    state.cookie = { kind: 'clear' }
    return false
}

/** What a "remember me" cookie holds: the user's id, their remember token and the password digest. */
function parseRemember(cookie: string): [id: unknown, token: string, digest: string] | null {
    try {
        const value: unknown = JSON.parse(cookie)
        if (Array.isArray(value) && value.length === 3 && typeof value[1] === 'string' && typeof value[2] === 'string')
            return value as [unknown, string, string]
    } catch {}
    return null
}

/** The user a "remember me" cookie names, signed in again with a new session id. */
async function fromCookie(guard: SessionGuard, cookie: string, session: Session, state: AuthState): Promise<void> {
    const parsed = parseRemember(cookie)
    const user = parsed === null ? null : await find(guard, parsed[0])
    // The table keeps the token's hash; the cookie holds the token.
    const stored = user?.rememberToken
    if (
        user === null ||
        parsed === null ||
        typeof stored !== 'string' ||
        !sameText(stored, rememberTokenHash(parsed[1])) ||
        !digestMatches(user, parsed[2])
    ) {
        state.cookie = { kind: 'clear' }
        return
    }
    session.regenerate()
    session.put(sessionKey, { ...loginRecord(guard, user as never) })
    state.current = user
    state.remembered = true
}

function withCookie(auth: AuthManager, state: AuthState, response: HttpResponse): HttpResponse {
    const change = state.cookie
    if (change === null) return response
    const { session } = auth
    const place = { path: session.path, ...(session.domain === null ? {} : { domain: session.domain }) }
    if (change.kind === 'clear') return response.withoutCookie(auth.rememberCookie, place)
    return response.cookie(auth.rememberCookie, change.value, {
        ...place,
        maxAge: Math.floor(milliseconds(auth.config.rememberLifetime) / 1000),
        secure: session.secure,
        sameSite: session.sameSite,
    })
}

/**
 * Reads the signed-in user for the request: from the session, else from a "remember me" cookie. In the web group, after
 * startSession(), once `withAuth((auth) => auth.session(User))` is set up.
 */
export const startAuth = defineMiddleware(
    (): Middleware => async (request, next) => {
        const auth = currentApplication('startAuth()').resolve(AuthManager)
        // A user set before the request (a test's actingAs) is kept as it is.
        const state = new AuthState(userSlot.get()?.current ?? null)
        const session = sessionSlot.get()
        if (state.current === null && auth.guard !== null && session !== undefined) {
            const cookie = request.cookie(auth.rememberCookie)
            // A browser that holds a "remember me" cookie gets a new one when the password changes on it.
            if (await fromSession(auth.guard, session, state)) state.remembered = cookie !== null
            else if (cookie !== null) await fromCookie(auth.guard, cookie, session, state)
        }
        const response = await userSlot.with(state, () => next(request))
        return withCookie(auth, state, response)
    },
    'startAuth',
)

/** Lets only signed-in users through. A guest gets 401, or the login page of `auth.pages`. */
export const authenticate = defineMiddleware(
    (): Middleware => async (request, next) => {
        if ((userSlot.get()?.current ?? null) === null) throw new AuthenticationError()
        return next(request)
    },
    'authenticate',
)

/** Lets only guests through: a signed-in user is sent to the home page of `auth.pages`, or to `/`. */
export const guest = defineMiddleware(
    (): Middleware => async (request, next) => {
        if ((userSlot.get()?.current ?? null) === null) return next(request)
        const home = currentApplication('guest()').resolve(AuthManager).pages?.home
        return redirect(home === undefined ? '/' : pagePath(home))
    },
    'guest',
)

/**
 * Lets through users whose email address is verified (`emailVerifiedAt` is set). Others get 403, or the
 * verificationNotice page of `auth.pages`, and come back to the page they asked for once verified
 * (`auth.redirectIntended()`); a guest gets AuthenticationError.
 */
export const verified = defineMiddleware(
    (): Middleware => async (request, next) => {
        const user = (userSlot.get()?.current ?? null) as Row | null
        if (user === null) throw new AuthenticationError()
        const auth = currentApplication('verified()').resolve(AuthManager)
        if (auth.guard !== null && !auth.guard.verifiable) {
            throw new HttpError(
                500,
                `verified() reads emailVerifiedAt, and ${auth.guard.model.name} has no such column. Declare it: emailVerifiedAt: column.timestamp().nullable().`,
            )
        }
        if (user.emailVerifiedAt !== null && user.emailVerifiedAt !== undefined) return next(request)
        const notice = auth.pages?.verificationNotice
        if (wantsJson(request) || notice === undefined) {
            if (wantsJson(request)) return json({ message: 'Your email address is not verified.' }, 403)
            throw new HttpError(403, 'Your email address is not verified.')
        }
        rememberIntended(request)
        return redirect(pagePath(notice))
    },
    'verified',
)

/**
 * Lets a signed-in user through when they confirmed their password (`auth.confirmPassword()`) within
 * AUTH_PASSWORD_TIMEOUT. Others get 423, or the confirmPassword page of `auth.pages`, and come back to the page they
 * asked for once confirmed (`auth.redirectIntended()`); a guest gets AuthenticationError. For pages that change how a
 * user signs in, such as two-factor settings.
 */
export const confirmPassword = defineMiddleware(
    (): Middleware => async (request, next) => {
        if ((userSlot.get()?.current ?? null) === null) throw new AuthenticationError()
        const auth = currentApplication('confirmPassword()').resolve(AuthManager)
        const confirmedAt = sessionSlot.get()?.get<number>(confirmedKey)
        if (
            typeof confirmedAt === 'number' &&
            auth.clock.now().epochMilliseconds - confirmedAt < milliseconds(auth.config.passwordTimeout)
        ) {
            return next(request)
        }
        const page = auth.pages?.confirmPassword
        if (wantsJson(request)) return json({ message: 'Password confirmation required.' }, 423)
        if (page === undefined) throw new HttpError(423, 'Password confirmation required.')
        rememberIntended(request)
        return redirect(pagePath(page))
    },
    'confirmPassword',
)

/** Finds the user a request authenticates as (by its bearer token), or null for a guest. */
export type AuthResolver = (request: HttpRequest<unknown>) => AuthUser | null | Promise<AuthUser | null>

/**
 * Authenticates each request with `resolve`, for routes without a session (an API with tokens). When it returns a user,
 * that user is signed in for this request only. Put it before `authenticate()`:
 * `route.group({ middleware: [apiToken, authenticate()] }, …)`.
 */
export function authVia(resolve: AuthResolver): Middleware {
    const middleware: Middleware = async (request, next) => {
        const existing = userSlot.get()
        if ((existing?.current ?? null) !== null) return next(request)
        const user = ((await resolve(request)) ?? null) as object | null
        if (existing instanceof AuthState) {
            existing.current = user
            return next(request)
        }
        return userSlot.with(new AuthState(user), () => next(request))
    }
    Object.defineProperty(middleware, 'name', { value: resolve.name ? `authVia(${resolve.name})` : 'authVia' })
    return middleware
}
