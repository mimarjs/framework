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

/** The Set-Cookie header for a cookie. `secure` is the default for Secure when the options do not say. */
export function serializeCookie(cookie: ResponseCookie, secure: boolean): string {
    if (!token.test(cookie.name)) throw new MimarError('E_INVALID_COOKIE', `"${cookie.name.slice(0, 40)}" is not a valid cookie name.`)
    const options = cookie.options
    const parts = [`${cookie.name}=${encodeURIComponent(cookie.value)}`, `Path=${options.path ?? '/'}`]
    if (options.maxAge !== undefined) {
        parts.push(`Max-Age=${Math.floor(options.maxAge)}`)
        if (options.maxAge <= 0) parts.push('Expires=Thu, 01 Jan 1970 00:00:00 GMT')
    }
    if (options.domain) parts.push(`Domain=${options.domain}`)
    if (options.secure ?? secure) parts.push('Secure')
    if (options.httpOnly ?? true) parts.push('HttpOnly')
    const sameSite = options.sameSite ?? 'lax'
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
 * and names in `except`, pass through unchanged.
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
        for (const [name, value] of HttpRequest.rawCookies(request)) {
            if (except.has(name)) decrypted.set(name, value)
            else {
                const plain = decryptCookie(encrypter, name, value)
                if (plain !== null) decrypted.set(name, plain)
            }
        }
        HttpRequest.replaceCookies(request, decrypted)
        const response = await next(request)
        if (!response.cookies.some((cookie) => !cookie.options.raw && !except.has(cookie.name))) return response
        const cookies = response.cookies.map((cookie) =>
            cookie.options.raw || except.has(cookie.name)
                ? cookie
                : {
                      name: cookie.name,
                      value: encryptCookie(encrypter, cookie.name, cookie.value),
                      options: { ...cookie.options, raw: true },
                  },
        )
        return new HttpResponse(response.statusCode, response.body, response.headers, { cookies, session: response.session })
    }
}, 'encryptCookies')
