// CSRF protection, the way both new Laravels do it: a browser that says the request comes from this site passes; any
// other request carries the session's token.
import { timingSafeEqual } from 'node:crypto'
import { config } from '../config/index.ts'
import { Encrypter } from '../crypt/index.ts'
import { HttpError, MimarError } from '../errors/index.ts'
import { currentApplication } from '../scope/index.ts'
import { matches } from '../str/index.ts'
import { milliseconds } from '../time/index.ts'
import { decryptCookie } from './cookies.ts'
import { defineMiddleware } from './middleware.ts'
import { HttpRequest, isJsonType, mediaTypeOf, sessionBridgeSlot } from './request.ts'
import type { Middleware } from './types.ts'

/** The CSRF check failed: the form is older than the session, or the request did not come from this site. 419. */
export class TokenMismatchError extends HttpError {
    constructor() {
        super(419, 'CSRF token mismatch.', {}, 'E_TOKEN_MISMATCH')
    }
}

export interface CsrfOptions {
    /** Paths that are never checked, such as webhooks: `['/webhooks/*']`. */
    except?: readonly string[]
    /** Trust only the browser's Sec-Fetch-Site header: a request without it fails, whatever token it carries. */
    originOnly?: boolean
}

const safeMethods: readonly string[] = ['GET', 'HEAD', 'OPTIONS']

function same(given: string, expected: string): boolean {
    const a = Buffer.from(given)
    const b = Buffer.from(expected)
    return a.length === b.length && timingSafeEqual(a, b)
}

async function tokenOf(request: HttpRequest<unknown>, encrypter: () => Encrypter): Promise<string | null> {
    const header = request.header('x-csrf-token')
    if (header) return header
    const xsrf = request.header('x-xsrf-token')
    if (xsrf) return decryptCookie(encrypter(), 'XSRF-TOKEN', xsrf)
    // A page on another site or origin cannot read the token from this site's pages, so a body it makes the browser send
    // cannot hold the right one: refused before the body is read, which may be large (a multipart upload). Without the
    // header (other clients) or when the browser started the request itself (`none`), the body is looked at.
    const site = request.header('sec-fetch-site')
    if (site === 'cross-site' || site === 'same-site') return null
    const type = mediaTypeOf(request.header('content-type'))
    if (type !== 'application/x-www-form-urlencoded' && type !== 'multipart/form-data' && !isJsonType(type)) return null
    try {
        const { data } = await HttpRequest.parsedBody(request)
        const token = (data as Record<string, unknown> | null)?._token
        return typeof token === 'string' ? token : null
    } catch (error) {
        // The route ran out of time while the body arrived: that is the answer, not a missing token.
        if (request.signal.aborted) throw error
        return null
    }
}

/**
 * Protects the session from requests other sites make the browser send:
 *
 * 1. GET, HEAD and OPTIONS pass.
 * 2. A request the browser marks `Sec-Fetch-Site: same-origin` passes.
 * 3. Any other request carries the session's token: the `_token` form field, the X-CSRF-TOKEN header, or the
 *    X-XSRF-TOKEN header (the XSRF-TOKEN cookie this middleware sets, which Axios-style clients send back). A request
 *    the browser marks `cross-site` or `same-site` carries it in a header: its body is not read.
 * 4. Otherwise it fails with TokenMismatchError, 419.
 *
 * In the web group, after startSession().
 */
export const csrf = defineMiddleware((options: CsrfOptions = {}): Middleware => {
    const except = options.except ?? []
    const encrypters = new WeakMap<Encrypter, Encrypter>()
    const cookieEncrypter = () => {
        const base = currentApplication('csrf()').resolve(Encrypter)
        let encrypter = encrypters.get(base)
        if (encrypter === undefined) {
            encrypter = base.forPurpose('cookies')
            encrypters.set(base, encrypter)
        }
        return encrypter
    }
    return async (request, next) => {
        const session = sessionBridgeSlot.get()
        if (session === undefined) {
            throw new MimarError(
                'E_CSRF_WITHOUT_SESSION',
                'csrf() compares tokens with the session: put it after startSession() (both are in the web group).',
            )
        }
        const checked = !safeMethods.includes(request.method) && !except.some((pattern) => matches(pattern, request.path))
        if (checked && request.header('sec-fetch-site') !== 'same-origin') {
            if (options.originOnly) throw new TokenMismatchError()
            const given = await tokenOf(request, cookieEncrypter)
            if (given === null || !same(given, session.token())) throw new TokenMismatchError()
        }
        const response = await next(request)
        const settings = config().session
        // Read after the handler: signing in or out gives the session a new token.
        return response.cookie('XSRF-TOKEN', session.token(), {
            ...(settings.expireOnClose ? {} : { maxAge: Math.floor(milliseconds(settings.lifetime) / 1000) }),
            path: settings.path,
            ...(settings.domain ? { domain: settings.domain } : {}),
            secure: settings.secure,
            sameSite: settings.sameSite,
            httpOnly: false,
        })
    }
}, 'csrf')
