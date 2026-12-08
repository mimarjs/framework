// Cookies: serialization with safe defaults (HttpOnly, SameSite=Lax, Secure on https), and encryption.
import { Encrypter } from '../crypt/index.ts'
import { MimarError } from '../errors/index.ts'
import { currentApplication } from '../scope/index.ts'
import { defineMiddleware } from './middleware.ts'
import { HttpRequest } from './request.ts'
import { HttpResponse } from './response.ts'
import type { Middleware } from './types.ts'

export interface CookieOptions {
    /** Lifetime in seconds. Without it, the cookie ends with the browser session. */
    maxAge?: number
    path?: string
    domain?: string
    /** Default: true on https. */
    secure?: boolean
    /** Default: true. Set false only for cookies scripts must read (the XSRF-TOKEN cookie). */
    httpOnly?: boolean
    sameSite?: 'lax' | 'strict' | 'none'
    /** Leave the value as it is: not encrypted by encryptCookies(). */
    raw?: boolean
}

export interface ResponseCookie {
    readonly name: string
    readonly value: string
    readonly options: Readonly<CookieOptions>
}

const token = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
// What RFC 6265 allows in Path and Domain: printable ASCII except ";". Anything else would end the attribute and add
// another (a path built from request data could set Domain=), or split the header.
const attributeValue = /^[\x20-\x3a\x3c-\x7e]*$/
const sameSiteValues: readonly string[] = ['lax', 'strict', 'none']

const invalid = (message: string) => new MimarError('E_INVALID_COOKIE', message)

/**
 * The Set-Cookie header for a cookie. `secure` is the default for Secure when the options do not say. Throws
 * E_INVALID_COOKIE for a cookie a browser would misread or silently refuse.
 */
export function serializeCookie(cookie: ResponseCookie, secure: boolean): string {
    const { name, options } = cookie
    if (!token.test(name)) throw invalid(`"${name.slice(0, 40)}" is not a valid cookie name.`)
    const path = options.path ?? '/'
    if (!attributeValue.test(path)) {
        throw invalid(`The path of the cookie "${name}" may contain only printable ASCII characters other than ";".`)
    }
    // A browser ignores any other path and uses the request's directory instead.
    if (!path.startsWith('/')) throw invalid(`The path of the cookie "${name}" must start with "/", such as "/" or "/admin".`)
    if (options.domain && !attributeValue.test(options.domain)) {
        throw invalid(
            `The domain of the cookie "${name}" may contain only printable ASCII characters other than ";". Write an internationalized domain in punycode (xn--…).`,
        )
    }
    if (options.maxAge !== undefined && !Number.isSafeInteger(options.maxAge)) {
        throw invalid(`The maxAge of the cookie "${name}" must be a whole number of seconds.`)
    }
    const sameSite = options.sameSite ?? 'lax'
    if (!sameSiteValues.includes(sameSite)) throw invalid(`The sameSite of the cookie "${name}" must be lax, strict or none.`)
    const isSecure = options.secure ?? secure
    if (sameSite === 'none' && !isSecure) {
        throw invalid(
            `The cookie "${name}" is SameSite=None, which browsers accept only on secure cookies. Set secure: true (and serve the site over https), or use sameSite: 'lax'.`,
        )
    }
    // Cookie name prefixes (RFC 6265bis), which browsers match without regard to case.
    const prefix = /^__host-/i.test(name) ? '__Host-' : /^__secure-/i.test(name) ? '__Secure-' : null
    if (prefix !== null && !isSecure) {
        throw invalid(
            `The cookie "${name}" has the ${prefix} prefix, which browsers accept only on secure cookies. Set secure: true (and serve the site over https), or rename it.`,
        )
    }
    if (prefix === '__Host-' && options.domain) {
        throw invalid(
            `The cookie "${name}" has the __Host- prefix, which browsers accept only without a domain. Remove the domain, or rename it.`,
        )
    }
    if (prefix === '__Host-' && path !== '/') {
        throw invalid(
            `The cookie "${name}" has the __Host- prefix, which browsers accept only with the path "/". Use path: '/', or rename it.`,
        )
    }
    const parts = [`${name}=${encodeURIComponent(cookie.value)}`, `Path=${path}`]
    if (options.maxAge !== undefined) {
        parts.push(`Max-Age=${options.maxAge}`)
        if (options.maxAge <= 0) parts.push('Expires=Thu, 01 Jan 1970 00:00:00 GMT')
    }
    if (options.domain) parts.push(`Domain=${options.domain}`)
    if (isSecure) parts.push('Secure')
    if (options.httpOnly ?? true) parts.push('HttpOnly')
    parts.push(`SameSite=${sameSite[0]!.toUpperCase()}${sameSite.slice(1)}`)
    return parts.join('; ')
}

/**
 * Encrypts a cookie's value for encryptCookies(). The name is sealed in with the value, so a value cannot be moved to
 * another cookie.
 */
export function encryptCookie(encrypter: Encrypter, name: string, value: string): string {
    return encrypter.encrypt([name, value])
}

/** The value of a cookie encrypted by encryptCookie(), or null when it was altered, moved or made with another key. */
export function decryptCookie(encrypter: Encrypter, name: string, payload: string): string | null {
    try {
        const sealed = encrypter.decrypt<unknown>(payload)
        return Array.isArray(sealed) && sealed.length === 2 && sealed[0] === name && typeof sealed[1] === 'string' ? sealed[1] : null
    } catch {
        return null
    }
}

/**
 * Encrypts the cookies the application sets and decrypts the ones it receives (AES-256-GCM, the application key's
 * `cookies` sub-key; previous keys still decrypt). A cookie that was altered reads as absent. Cookies set with `raw`,
 * and names in `except`, pass through unchanged. A cookie set again with the value it came with (XSRF-TOKEN on every
 * response) is sent as it came, unless it was made with a previous key or by an earlier release.
 */
export const encryptCookies = defineMiddleware((options: { except?: readonly string[] } = {}): Middleware => {
    const except = new Set(options.except ?? [])
    const encrypters = new WeakMap<Encrypter, Encrypter>()
    return async (request, next) => {
        const base = currentApplication('encryptCookies()').resolve(Encrypter)
        let encrypter = encrypters.get(base)
        if (encrypter === undefined) {
            encrypter = base.forPurpose('cookies')
            encrypters.set(base, encrypter)
        }
        const decrypted = new Map<string, string>()
        // The payload each encrypted cookie came with, by name.
        const payloads = new Map<string, string>()
        for (const [name, value] of HttpRequest.rawCookies(request)) {
            if (except.has(name)) decrypted.set(name, value)
            else {
                const plain = decryptCookie(encrypter, name, value)
                if (plain !== null) {
                    decrypted.set(name, plain)
                    payloads.set(name, value)
                }
            }
        }
        HttpRequest.replaceCookies(request, decrypted)
        const response = await next(request)
        if (!response.cookies.some((cookie) => !cookie.options.raw && !except.has(cookie.name))) return response
        const sealed = (name: string, value: string): string => {
            const payload = payloads.get(name)
            if (payload !== undefined && decrypted.get(name) === value && encrypter.isCurrent(payload)) return payload
            return encryptCookie(encrypter, name, value)
        }
        const cookies = response.cookies.map((cookie) =>
            cookie.options.raw || except.has(cookie.name)
                ? cookie
                : { name: cookie.name, value: sealed(cookie.name, cookie.value), options: { ...cookie.options, raw: true } },
        )
        return new HttpResponse(response.statusCode, response.body, response.headers, { cookies, session: response.session })
    }
}, 'encryptCookies')
