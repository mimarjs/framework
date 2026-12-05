import { HttpError, MimarError } from '../errors/index.ts'
import { type Handler, type HttpRequest, type HttpResponse, json, redirect } from '../http/index.ts'
import { route } from '../routing/index.ts'
import { currentApplication } from '../scope/index.ts'
import { sessionSlot } from '../session/index.ts'
import { AuthManager } from './manager.ts'

/** The session key that holds where a guest was going when they were sent to sign in. */
export const intendedKey = '_intended'

/** Whether the request wants JSON rather than a page. */
export function wantsJson(request: HttpRequest<unknown>): boolean {
    return request.expectsJson() || request.route?.group === 'api' || request.accepts('text/html') === null
}

/** The path of a page of `auth.pages`, which takes no route parameters. */
export function pagePath(handler: Handler<any>): string {
    return route(handler as Handler<Record<string, never>>)
}

/** Keeps the page a GET asked for, so `auth.redirectIntended()` goes back to it once the user has signed in or verified. */
export function rememberIntended(request: HttpRequest<unknown>): void {
    if (request.method === 'GET') sessionSlot.get()?.put(intendedKey, `${request.path}${request.url.search}`)
}

/**
 * Thrown when a signed-in user is needed and there is none. JSON clients get 401; a browser is sent to the login page of
 * `auth.pages` and, after signing in, back to the page it asked for (`auth.redirectIntended()`). Without `auth.pages` it
 * is a 401 page.
 */
export class AuthenticationError extends MimarError {
    constructor(message = 'Unauthenticated.') {
        super('E_UNAUTHENTICATED', message, { status: 401 })
    }

    render(request: HttpRequest<unknown>): HttpResponse | null {
        if (wantsJson(request)) return json({ message: this.message }, 401)
        const login = currentApplication('AuthenticationError').resolve(AuthManager).pages?.login
        if (login === undefined) return null
        rememberIntended(request)
        return redirect(pagePath(login))
    }
}

/**
 * Thrown by `authorize()` when the signed-in user may not: 403 with the ability's message (or "This action is
 * unauthorized."), or a plain 404 for `denyAsNotFound()`, so the response does not confirm the record exists.
 */
export class AuthorizationError extends HttpError {
    /** The decision that denied. */
    readonly decision: { readonly allowed: boolean; readonly message?: string; readonly status?: 403 | 404 }

    constructor(decision: { readonly allowed: boolean; readonly message?: string; readonly status?: 403 | 404 } = { allowed: false }) {
        const status = decision.status ?? 403
        if (status === 404) super(404)
        else super(403, decision.message ?? 'This action is unauthorized.', {}, 'E_UNAUTHORIZED')
        this.decision = decision
    }
}

/**
 * Thrown by `verification.verify()` when a correctly signed link belongs to another user, or to an address the user no
 * longer has: 403.
 */
export class InvalidVerificationLinkError extends HttpError {
    constructor() {
        super(403, 'This verification link is not for this account or address.', {}, 'E_INVALID_VERIFICATION_LINK')
    }
}
