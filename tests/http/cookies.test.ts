// Cookies: the flags an ordinary cookie gets, the attributes serializeCookie() refuses, and encryption.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { Encrypter } from 'mimarjs/crypt'
import { type CookieOptions, decryptCookie, type HttpRequest, serializeCookie, text } from 'mimarjs/http'
import { createTestApp } from 'mimarjs/testing'
import { setup } from '../fixtures/app/bootstrap.ts'

const application = setup
    .withRouting((routing) => {
        routing.web((route) => {
            route.get('/theme', () => text('ok').cookie('theme', 'dark'))
            route.get('/set/{value}', (request: HttpRequest<{ value: string }>) =>
                text(request.cookie('theme') ?? 'none').cookie('theme', request.param('value')),
            )
        })
    })
    .create()

const serialize = (name: string, options: CookieOptions, secure = false) => serializeCookie({ name, value: 'v', options }, secure)

describe('cookie defaults', () => {
    for (const [scheme, flags] of [
        ['https', '; Path=/; Secure; HttpOnly; SameSite=Lax'],
        ['http', '; Path=/; HttpOnly; SameSite=Lax'],
    ] as const) {
        test(`an ordinary cookie over ${scheme} is ${flags.slice(2)}`, async () => {
            const instance = await createTestApp(application, { env: { LOG_CHANNEL: 'null' } })
            const response = await instance.get(`${scheme}://localhost/theme`)
            response.assertOk().assertCookie('theme', 'dark')
            const header = response.headers.getSetCookie().find((item) => item.startsWith('theme='))!
            assert.equal(header.slice(header.indexOf(';')), flags)
            await instance.app.close()
        })
    }

    test('options set every attribute', () => {
        assert.equal(
            serialize('a', { maxAge: 60, path: '/admin', domain: '.example.com', secure: true, httpOnly: false, sameSite: 'strict' }),
            'a=v; Path=/admin; Max-Age=60; Domain=.example.com; Secure; SameSite=Strict',
        )
        assert.equal(serialize('a', { maxAge: 0 }), 'a=v; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax')
        assert.equal(serialize('a', { sameSite: 'none' }, true), 'a=v; Path=/; Secure; HttpOnly; SameSite=None')
    })
})

describe('invalid cookies', () => {
    const refuses = (name: string, options: CookieOptions, message: string, secure = false) =>
        assert.throws(() => serialize(name, options, secure), { code: 'E_INVALID_COOKIE', message }, JSON.stringify({ name, options }))

    test('a name that is not a token', () => {
        refuses('a b', {}, '"a b" is not a valid cookie name.')
    })

    test('a path or domain that would add attributes or split the header', () => {
        const path = 'The path of the cookie "a" may contain only printable ASCII characters other than ";".'
        for (const value of ['/; Domain=evil.com', '/\r\nSet-Cookie: b=1', '/a\0', '/café', '/\x7f']) refuses('a', { path: value }, path)
        const domain =
            'The domain of the cookie "a" may contain only printable ASCII characters other than ";". Write an internationalized domain in punycode (xn--…).'
        for (const value of ['x.com; SameSite=None', 'x.com\r\nSet-Cookie: b=1', 'bücher.example', 'x.com\t'])
            refuses('a', { domain: value }, domain)
    })

    test('a path that does not start with "/"', () => {
        for (const path of ['', 'admin', ' /admin', '*'])
            refuses('a', { path }, 'The path of the cookie "a" must start with "/", such as "/" or "/admin".')
    })

    test('a maxAge that is not a whole number of seconds', () => {
        for (const maxAge of [Number.NaN, Number.POSITIVE_INFINITY, 1.5, 1e21, '60' as never]) {
            refuses('a', { maxAge }, 'The maxAge of the cookie "a" must be a whole number of seconds.')
        }
    })

    test('a sameSite that is not lax, strict or none', () => {
        for (const sameSite of ['None', 'lax; Domain=evil.com']) {
            refuses('a', { sameSite: sameSite as never }, 'The sameSite of the cookie "a" must be lax, strict or none.')
        }
    })

    test('SameSite=None on a cookie that is not secure', () => {
        const message =
            'The cookie "a" is SameSite=None, which browsers accept only on secure cookies. Set secure: true (and serve the site over https), or use sameSite: \'lax\'.'
        refuses('a', { sameSite: 'none' }, message)
        refuses('a', { sameSite: 'none', secure: false }, message, true)
        assert.match(serialize('a', { sameSite: 'none', secure: true }), /; Secure; HttpOnly; SameSite=None$/)
    })

    test('__Secure- cookies must be secure', () => {
        refuses(
            '__Secure-id',
            {},
            'The cookie "__Secure-id" has the __Secure- prefix, which browsers accept only on secure cookies. Set secure: true (and serve the site over https), or rename it.',
        )
        assert.match(
            serialize('__Secure-id', { domain: 'example.com', path: '/a' }, true),
            /^__Secure-id=v; Path=\/a; Domain=example.com; Secure;/,
        )
    })

    test('__Host- cookies must be secure, have no domain and have the path /', () => {
        refuses(
            '__Host-id',
            {},
            'The cookie "__Host-id" has the __Host- prefix, which browsers accept only on secure cookies. Set secure: true (and serve the site over https), or rename it.',
        )
        refuses(
            '__Host-id',
            { domain: 'example.com' },
            'The cookie "__Host-id" has the __Host- prefix, which browsers accept only without a domain. Remove the domain, or rename it.',
            true,
        )
        refuses(
            '__host-id',
            { path: '/a', secure: true },
            'The cookie "__host-id" has the __Host- prefix, which browsers accept only with the path "/". Use path: \'/\', or rename it.',
        )
        assert.equal(serialize('__Host-id', { secure: true }), '__Host-id=v; Path=/; Secure; HttpOnly; SameSite=Lax')
    })
})

describe('encrypted cookies', () => {
    test('a cookie set to another value than the request carried is encrypted anew, with the new value', async () => {
        const instance = await createTestApp(application, { env: { LOG_CHANNEL: 'null' } })
        const wire = (response: { cookies(): { name: string; value: string }[] }) =>
            response.cookies().find((cookie) => cookie.name === 'theme')!.value
        const dark = await instance.get('/set/dark')
        // The request carries the dark cookie; the handler sets light.
        const light = await instance.get('/set/light')
        light.assertSee('dark')
        assert.notEqual(wire(light), wire(dark))
        assert.equal(decryptCookie(instance.app.resolve(Encrypter).forPurpose('cookies'), 'theme', wire(light)), 'light')
        ;(await instance.get('/set/light')).assertSee('light')
        await instance.app.close()
    })
})
