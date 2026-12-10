// The whole sign-in against a local identity provider: the redirect, the provider's authorization endpoint, the
// callback, the token exchange and the ID token. Then each way to tamper with it (state, nonce, PKCE, the redirect URI)
// is refused, and so are a provider's answers that do not check out.
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import { IdentityProvider } from '../fixtures/identity-provider.ts'
import { location, pathOf, type SocialApp, socialApp } from './fixture.ts'

let provider: IdentityProvider
let social: SocialApp

before(async () => {
    provider = await IdentityProvider.start()
    social = await socialApp(provider)
})
after(async () => {
    await provider?.close()
    await social?.instance.app.close()
})
beforeEach(() => {
    provider.user = { sub: 'user-1', name: 'Ada Lovelace', email: 'ada@example.com', email_verified: true, preferred_username: 'ada' }
    provider.idTokenClaims = {}
    provider.userInfoClaims = {}
    provider.deny = false
    provider.tokenPadding = null
    provider.discoveryIssuer = null
    provider.userInfo = true
})

/** Starts a sign-in in `browser` and returns where the provider would send the browser back. */
async function signIn(
    browser = social.browser(),
    path = '/auth/idp/redirect',
): Promise<{ browser: typeof browser; callback: URL; authorize: URL }> {
    const authorize = location(await browser.get(path))
    return { browser, callback: await provider.authorize(authorize.href), authorize }
}

describe('a sign-in with an OpenID Connect provider', () => {
    test('the redirect sends the user to the provider with the client, the callback, the scopes, state, PKCE and a nonce', async () => {
        const browser = social.browser()
        const response = await browser.get('/auth/idp/redirect')
        assert.equal(response.status, 302)
        const target = location(response)
        assert.equal(`${target.origin}${target.pathname}`, `${provider.issuer}/authorize`)
        const query = target.searchParams
        assert.equal(query.get('client_id'), provider.clientId)
        assert.equal(query.get('redirect_uri'), 'http://localhost/auth/idp/callback')
        assert.equal(query.get('response_type'), 'code')
        assert.equal(query.get('scope'), 'openid profile email')
        assert.match(query.get('state')!, /^[\w-]{43}$/)
        assert.match(query.get('nonce')!, /^[\w-]{43}$/)
        assert.match(query.get('code_challenge')!, /^[\w-]{43}$/)
        assert.equal(query.get('code_challenge_method'), 'S256')
        assert.notEqual(query.get('state'), query.get('nonce'))
    })

    test('the callback trades the code for tokens and returns the user from the ID token and the user info', async () => {
        provider.userInfoClaims = { picture: 'https://example.com/ada.png' }
        const { browser, callback } = await signIn()
        const response = await browser.get(pathOf(callback))
        assert.equal(response.status, 200, response.text)
        const body = response.json<{ user: Record<string, unknown>; token: string; refreshToken: string; verifiedEmail: string }>()
        assert.deepEqual(
            { ...body.user, raw: undefined },
            {
                provider: 'idp',
                id: 'user-1',
                nickname: 'ada',
                name: 'Ada Lovelace',
                email: 'ada@example.com',
                emailVerified: true,
                avatar: 'https://example.com/ada.png',
                expiresIn: 3600,
                approvedScopes: ['openid', 'profile', 'email'],
                raw: undefined,
            },
        )
        assert.match(body.token, /^access-/)
        assert.match(body.refreshToken, /^refresh-/)
        assert.equal(body.verifiedEmail, 'ada@example.com')
        assert.equal((body.user.raw as Record<string, unknown>).iss, provider.issuer)
        // The exchange sent the code with the verifier and the callback URL the authorization request named.
        const form = provider.tokenRequests.at(-1)!
        assert.equal(form.get('redirect_uri'), 'http://localhost/auth/idp/callback')
        assert.equal(form.get('client_secret'), provider.clientSecret)
        assert.match(form.get('code_verifier')!, /^[\w-]{43}$/)
    })

    test("JSON of the user leaves out its tokens, and an address the provider did not verify is not the user's verified one", async () => {
        provider.user = { sub: 'user-2', email: 'grace@example.com', email_verified: false }
        const { browser, callback } = await signIn()
        const body = (await browser.get(pathOf(callback))).json<{ user: Record<string, unknown>; verifiedEmail: string | null }>()
        assert.equal(body.user.email, 'grace@example.com')
        assert.equal(body.user.emailVerified, false)
        assert.equal(body.verifiedEmail, null)
        assert.equal('token' in body.user, false)
        assert.equal('refreshToken' in body.user, false)
    })

    test('the user info of another subject than the ID token is refused', async () => {
        provider.userInfoClaims = { sub: 'someone-else' }
        const { browser, callback } = await signIn()
        const response = await browser.get(pathOf(callback))
        assert.equal(response.status, 502)
        assert.equal(
            response.json<{ message: string }>().message,
            "The identity provider's user info is for another subject than its ID token.",
        )
    })

    test('without a user info endpoint, the user comes from the ID token alone', async () => {
        provider.userInfo = false
        const fresh = await socialApp(provider)
        try {
            const browser = fresh.browser()
            const callback = await provider.authorize(location(await browser.get('/auth/idp/redirect')).href)
            const body = (await browser.get(pathOf(callback))).json<{ user: Record<string, unknown> }>()
            assert.equal(body.user.id, 'user-1')
            assert.equal(body.user.email, 'ada@example.com')
        } finally {
            await fresh.instance.app.close()
        }
    })

    test('an Inertia visit gets a 409 that sends the browser to the provider', async () => {
        const response = await social.browser().withHeaders({ 'x-inertia': 'true' }).get('/auth/idp/redirect')
        assert.equal(response.status, 409)
        assert.ok(response.header('x-inertia-location')?.startsWith(`${provider.issuer}/authorize?`))
    })
})

describe('the state', () => {
    test('a callback with another state is refused, and the sign-in it does not belong to still works', async () => {
        const { browser, callback } = await signIn()
        const forged = new URL(callback)
        forged.searchParams.set('state', 'x'.repeat(43))
        const refused = await browser.get(pathOf(forged))
        assert.equal(refused.status, 403)
        assert.deepEqual(refused.json(), {
            code: 'E_SOCIALITE_INVALID_STATE',
            message: 'This sign-in has expired or was started elsewhere. Please try again.',
        })
        assert.equal(provider.tokenRequests.filter((form) => form.get('code') === callback.searchParams.get('code')).length, 0)
        assert.equal((await browser.get(pathOf(callback))).status, 200)
    })

    test('a callback without a state is refused', async () => {
        const { browser, callback } = await signIn()
        const stripped = new URL(callback)
        stripped.searchParams.delete('state')
        assert.equal((await browser.get(pathOf(stripped))).status, 403)
    })

    test('a callback in a browser that started no sign-in is refused', async () => {
        const { callback } = await signIn()
        const other = social.browser()
        assert.equal((await other.get(pathOf(callback))).status, 403)
    })

    test('a callback works once: opened again, it is refused', async () => {
        const { browser, callback } = await signIn()
        assert.equal((await browser.get(pathOf(callback))).status, 200)
        const again = await browser.get(pathOf(callback))
        assert.equal(again.status, 403)
        assert.equal(again.json<{ code: string }>().code, 'E_SOCIALITE_INVALID_STATE')
    })

    test('a newer sign-in replaces an older one in the same browser', async () => {
        const browser = social.browser()
        const first = await signIn(browser)
        const second = await signIn(browser)
        assert.equal((await browser.get(pathOf(first.callback))).status, 403)
        assert.equal((await browser.get(pathOf(second.callback))).status, 200)
    })

    test('a callback with a matching state and no code is refused', async () => {
        const { browser, callback } = await signIn()
        const stripped = new URL(callback)
        stripped.searchParams.delete('code')
        assert.equal((await browser.get(pathOf(stripped))).status, 403)
    })
})

describe('the user declining', () => {
    test('is AccessDeniedError, 403', async () => {
        provider.deny = true
        const { browser, callback } = await signIn()
        const response = await browser.get(pathOf(callback))
        assert.equal(response.status, 403)
        assert.deepEqual(response.json(), { code: 'E_SOCIALITE_ACCESS_DENIED', message: 'The sign-in was cancelled.' })
    })

    test("is checked after the state: a denial that does not belong to this browser's sign-in is an invalid state", async () => {
        provider.deny = true
        const { callback } = await signIn()
        await social.browser().get('/auth/idp/redirect')
        const response = await social.browser().get(pathOf(callback))
        assert.equal(response.json<{ code: string }>().code, 'E_SOCIALITE_INVALID_STATE')
    })

    test("another error from the provider is a ProviderError with the provider's reason", async () => {
        const { browser, callback } = await signIn()
        const failed = new URL(callback)
        failed.searchParams.delete('code')
        failed.searchParams.set('error', 'temporarily_unavailable')
        failed.searchParams.set('error_description', 'Try later.')
        const response = await browser.get(pathOf(failed))
        assert.equal(response.status, 502)
        assert.deepEqual(response.json(), {
            code: 'E_SOCIALITE_PROVIDER',
            message: 'The identity provider sent the callback an error: temporarily_unavailable: Try later..',
        })
    })
})

describe('the nonce', () => {
    test('an ID token with the nonce of another sign-in is refused', async () => {
        provider.idTokenClaims = { nonce: 'n'.repeat(43) }
        const { browser, callback } = await signIn()
        const response = await browser.get(pathOf(callback))
        assert.equal(response.status, 502)
        assert.equal(
            response.json<{ message: string }>().message,
            "The identity provider's ID token belongs to another sign-in: its nonce is not the one this sign-in sent.",
        )
    })

    test('an ID token without a nonce is refused', async () => {
        provider.idTokenClaims = { nonce: undefined }
        const { browser, callback } = await signIn()
        assert.equal((await browser.get(pathOf(callback))).status, 502)
    })
})

describe('PKCE', () => {
    test("a code from another browser's sign-in, put into this browser's callback, fails the exchange", async () => {
        // The other browser's code is bound to its own code challenge.
        const stolen = await signIn()
        const victim = await signIn()
        const injected = new URL(victim.callback)
        injected.searchParams.set('code', stolen.callback.searchParams.get('code')!)
        const response = await victim.browser.get(pathOf(injected))
        assert.equal(response.status, 502)
        assert.equal(
            response.json<{ message: string }>().message,
            'The identity provider refused the token exchange with HTTP 400: invalid_grant: PKCE verification failed..',
        )
    })

    test('the verifier sent is the one whose challenge the redirect sent', async () => {
        const { browser, callback, authorize } = await signIn()
        assert.equal((await browser.get(pathOf(callback))).status, 200)
        const { createHash } = await import('node:crypto')
        const verifier = provider.tokenRequests.at(-1)!.get('code_verifier')!
        assert.equal(createHash('sha256').update(verifier).digest('base64url'), authorize.searchParams.get('code_challenge'))
    })
})

describe('the redirect URI', () => {
    test('a code sent to a tampered redirect URI cannot be traded for tokens on the real callback', async () => {
        const browser = social.browser()
        const authorize = location(await browser.get('/auth/idp/redirect'))
        authorize.searchParams.set('redirect_uri', 'https://attacker.example/steal')
        const stolen = await provider.authorize(authorize.href)
        assert.equal(stolen.origin, 'https://attacker.example')
        const replayed = new URL(`http://localhost/auth/idp/callback${stolen.search}`)
        const response = await browser.get(pathOf(replayed))
        assert.equal(response.status, 502)
        assert.equal(
            response.json<{ message: string }>().message,
            'The identity provider refused the token exchange with HTTP 400: invalid_grant: The redirect_uri does not match the authorization request..',
        )
        assert.equal(provider.tokenRequests.at(-1)!.get('redirect_uri'), 'http://localhost/auth/idp/callback')
    })

    test('a callback URL on another site is refused before the user leaves', async () => {
        const response = await social.browser().get(`/with/idp?to=${encodeURIComponent('https://attacker.example/callback')}`)
        assert.equal(response.status, 500)
        const local = await socialApp(provider, { APP_DEBUG: 'true' })
        try {
            const debug = await local
                .browser()
                .withHeaders({ accept: 'application/json' })
                .get(`/with/idp?to=${encodeURIComponent('//attacker.example/callback')}`)
            assert.equal(debug.status, 500)
            assert.equal(
                debug.json<{ message: string }>().message,
                'The idp callback URL "//attacker.example/callback" is not on this site, so the provider would send the sign-in to another one. Use a path, such as /auth/idp/callback, or a full URL on APP_URL\'s host.',
            )
        } finally {
            await local.instance.app.close()
        }
    })

    test('a callback path, or a full URL on this site, is used as it is', async () => {
        const path = location(await social.browser().get('/with/idp?to=/login/idp/done'))
        assert.equal(path.searchParams.get('redirect_uri'), 'http://localhost/login/idp/done')
        const full = location(await social.browser().get(`/with/idp?to=${encodeURIComponent('http://localhost/elsewhere#x')}`))
        assert.equal(full.searchParams.get('redirect_uri'), 'http://localhost/elsewhere')
    })

    test("the configured callback of an OAuth 2.0 provider is used, and the authorization URL's own parameters stay", async () => {
        const browser = social.browser()
        const authorize = location(await browser.get('/auth/plain/redirect'))
        assert.equal(authorize.searchParams.get('tenant'), 'one')
        assert.equal(authorize.searchParams.get('redirect_uri'), 'http://localhost/login/plain/back')
        assert.equal(authorize.searchParams.get('scope'), 'profile')
        assert.equal(authorize.searchParams.get('nonce'), null)
        const callback = await provider.authorize(authorize.href)
        const response = await browser.get(pathOf(callback))
        assert.equal(response.status, 200, response.text)
        const user = response.json<{ user: Record<string, unknown> }>().user
        assert.equal(user.provider, 'plain')
        assert.equal(user.id, 'user-1')
        assert.equal(user.nickname, 'ada')
        assert.equal(user.emailVerified, false)
    })
})

describe('the ID token', () => {
    const refusal = async (claims: Record<string, unknown>) => {
        provider.idTokenClaims = claims
        const { browser, callback } = await signIn()
        const response = await browser.get(pathOf(callback))
        assert.equal(response.status, 502)
        return response.json<{ message: string }>().message
    }

    test('from another issuer is refused', async () => {
        assert.equal(
            await refusal({ iss: 'https://attacker.example' }),
            `The identity provider's ID token was issued by "https://attacker.example", not "${provider.issuer}".`,
        )
    })

    test('for another client is refused', async () => {
        assert.equal(
            await refusal({ aud: 'client-2' }),
            `The identity provider's ID token is for "client-2", not this application's client ID.`,
        )
    })

    test('for several audiences is taken only when this client is the authorized party', async () => {
        assert.equal(
            await refusal({ aud: ['client-2', provider.clientId] }),
            `The identity provider's ID token was authorized for undefined, not this application's client ID.`,
        )
        provider.idTokenClaims = { aud: ['client-2', provider.clientId], azp: provider.clientId }
        const { browser, callback } = await signIn()
        assert.equal((await browser.get(pathOf(callback))).status, 200)
    })

    test('that has expired is refused, with a minute of leeway', async () => {
        const past = Math.floor(Date.now() / 1000) - 120
        assert.equal(await refusal({ exp: past }), "The identity provider's ID token has expired.")
        provider.idTokenClaims = { exp: Math.floor(Date.now() / 1000) - 30 }
        const { browser, callback } = await signIn()
        assert.equal((await browser.get(pathOf(callback))).status, 200)
    })

    test('without a subject is refused', async () => {
        assert.equal(await refusal({ sub: '' }), "The identity provider's ID token has no subject (sub).")
    })
})

describe("the provider's answers", () => {
    test('a token response over 1 MB is refused, with or without Content-Length', async () => {
        for (const chunked of [false, true]) {
            provider.tokenPadding = { bytes: 1024 * 1024 + 10, chunked }
            const { browser, callback } = await signIn()
            const response = await browser.get(pathOf(callback))
            assert.equal(response.status, 502)
            assert.equal(
                response.json<{ message: string }>().message,
                "The identity provider's token endpoint answered with more than 1 MB, which is more than any answer it should give.",
            )
        }
    })

    test('a token response just under 1 MB is read', async () => {
        provider.tokenPadding = { bytes: 1000 * 1000, chunked: true }
        const { browser, callback } = await signIn()
        assert.equal((await browser.get(pathOf(callback))).status, 200)
    })

    test('a discovery document that names another issuer is refused', async () => {
        provider.discoveryIssuer = 'https://attacker.example'
        const fresh = await socialApp(provider, { APP_DEBUG: 'true' })
        try {
            const response = await fresh.browser().withHeaders({ accept: 'application/json' }).get('/auth/idp/redirect')
            assert.equal(response.status, 502)
            assert.equal(
                response.json<{ message: string }>().message,
                `The identity provider's discovery document names the issuer "https://attacker.example", not "${provider.issuer}". Configure the issuer exactly as the provider writes it.`,
            )
        } finally {
            await fresh.instance.app.close()
        }
    })

    test('a wrong client secret is a ProviderError with the reason', async () => {
        const fresh = await socialApp(provider, { IDP_CLIENT_SECRET: 'wrong' })
        try {
            const browser = fresh.browser()
            const callback = await provider.authorize(location(await browser.get('/auth/idp/redirect')).href)
            const response = await browser.get(pathOf(callback))
            assert.equal(response.status, 502)
            assert.equal(
                response.json<{ message: string }>().message,
                'The identity provider refused the token exchange with HTTP 400: invalid_client: Client authentication failed..',
            )
        } finally {
            await fresh.instance.app.close()
        }
    })
})

describe('stateless()', () => {
    test('keeps nothing in the session and sends no state, PKCE or nonce', async () => {
        const browser = social.browser()
        const response = await browser.get('/stateless/idp/redirect')
        const authorize = location(response)
        for (const parameter of ['state', 'code_challenge', 'code_challenge_method', 'nonce'])
            assert.equal(authorize.searchParams.get(parameter), null)
        assert.deepEqual(
            Object.keys(response.session()).filter((key) => key.startsWith('_socialite')),
            [],
        )
        const callback = await provider.authorize(authorize.href)
        const signedIn = await social.browser().get(`/stateless/idp/callback${callback.search}`)
        assert.equal(signedIn.status, 200, signedIn.text)
        assert.equal(provider.tokenRequests.at(-1)!.get('code_verifier'), null)
        // The ID token is still checked.
        provider.idTokenClaims = { aud: 'client-2' }
        const again = await provider.authorize(authorize.href)
        assert.equal((await social.browser().get(`/stateless/idp/callback${again.search}`)).status, 502)
    })

    test('works on a route without a session, where a sign-in that keeps state is refused', async () => {
        const browser = social.browser().withHeaders({ accept: 'application/json' })
        assert.equal((await browser.get('/api/stateless/idp/redirect')).status, 302)
        const local = await socialApp(provider, { APP_DEBUG: 'true' })
        try {
            const response = await local.browser().withHeaders({ accept: 'application/json' }).get('/api/auth/idp/redirect')
            assert.equal(response.status, 500)
            assert.equal(
                response.json<{ message: string }>().message,
                "socialite.driver('idp').redirect() keeps the sign-in's state in the session, and this route has none. Put the route in routes/web.ts; a route without a session may call stateless(), which gives that check up.",
            )
        } finally {
            await local.instance.app.close()
        }
    })
})

describe('an OAuth 2.0 provider without PKCE', () => {
    test('sends no challenge and no verifier, and the state still ties the callback to the browser', async () => {
        const { browser, callback, authorize } = await signIn(social.browser(), '/auth/legacy/redirect')
        for (const parameter of ['code_challenge', 'code_challenge_method', 'nonce'])
            assert.equal(authorize.searchParams.get(parameter), null)
        assert.ok(authorize.searchParams.get('state'))
        const elsewhere = await social.browser().get(`/auth/legacy/callback${callback.search}`)
        assert.equal(elsewhere.status, 403)
        const response = await browser.get(`/auth/legacy/callback${callback.search}`)
        assert.equal(response.status, 200, response.text)
        assert.equal(response.json<{ user: { id: string } }>().user.id, 'user-1')
        assert.equal(provider.tokenRequests.at(-1)!.get('code_verifier'), null)
    })
})

describe('an OAuth 2.0 provider whose token endpoint takes a Basic header', () => {
    test('sends the client ID and secret in the header, not the secret in the form', async () => {
        const { browser, callback } = await signIn(social.browser(), '/auth/basic/redirect')
        const response = await browser.get(`/auth/basic/callback${callback.search}`)
        assert.equal(response.status, 200, response.text)
        const expected = Buffer.from(`${provider.clientId}:${provider.clientSecret}`).toString('base64')
        assert.equal(provider.tokenAuthorizations.at(-1), `Basic ${expected}`)
        const form = provider.tokenRequests.at(-1)!
        assert.equal(form.get('client_secret'), null)
        assert.equal(form.get('client_id'), provider.clientId)
        assert.ok(form.get('code_verifier'))
    })
})

describe('discovery', () => {
    test("the provider's discovery document is read once, then again after an hour", async () => {
        const fresh = await socialApp(provider)
        try {
            const before = provider.discoveries
            const browser = fresh.browser()
            await browser.get('/auth/idp/redirect')
            await browser.get('/auth/idp/redirect')
            assert.equal(provider.discoveries, before + 1)
            fresh.instance.travel('59m')
            await browser.get('/auth/idp/redirect')
            assert.equal(provider.discoveries, before + 1)
            fresh.instance.travel('2m')
            await browser.get('/auth/idp/redirect')
            assert.equal(provider.discoveries, before + 2)
        } finally {
            await fresh.instance.app.close()
        }
    })

    test('a discovery document that fails is not kept: the next sign-in reads it again', async () => {
        const fresh = await socialApp(provider)
        try {
            provider.discoveryIssuer = 'https://elsewhere.example'
            const browser = fresh.browser().withHeaders({ accept: 'application/json' })
            assert.equal((await browser.get('/auth/idp/redirect')).status, 502)
            provider.discoveryIssuer = null
            assert.equal((await browser.get('/auth/idp/redirect')).status, 302)
        } finally {
            await fresh.instance.app.close()
        }
    })
})
