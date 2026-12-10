// The built-in providers, GitHub, Google and Microsoft, with their HTTP faked: the authorization URL each sends the
// user to, the token exchange, and how each reads the user and decides whether its address is verified.
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { describe, test } from 'node:test'
import { http } from 'mimarjs/http-client'
import type { TestApplication } from 'mimarjs/testing'
import { location, noIdentityProvider, type SocialApp, socialApp } from './fixture.ts'

const env = {
    GITHUB_CLIENT_ID: 'github-id',
    GITHUB_CLIENT_SECRET: 'github-secret',
    GOOGLE_CLIENT_ID: 'google-id',
    GOOGLE_CLIENT_SECRET: 'google-secret',
    MICROSOFT_CLIENT_ID: 'microsoft-id',
    MICROSOFT_CLIENT_SECRET: 'microsoft-secret',
    FACEBOOK_CLIENT_ID: 'facebook-id',
    FACEBOOK_CLIENT_SECRET: 'facebook-secret',
}

/** Runs `work` on its own application, so each test fakes HTTP afresh. */
async function withApp(work: (social: SocialApp) => Promise<void>, extra: Record<string, string> = {}): Promise<void> {
    const social = await socialApp(noIdentityProvider, { ...env, ...extra })
    try {
        await work(social)
    } finally {
        await social.instance.app.close()
    }
}

const fake = (social: SocialApp, routes: Parameters<typeof http.fake>[0]) => social.instance.app.scope(() => http.fake(routes))

/** Starts a sign-in and returns the authorization URL and the callback the provider would send the browser to. */
async function start(browser: TestApplication, name: string): Promise<{ authorize: URL; callback: string }> {
    const authorize = location(await browser.get(`/auth/${name}/redirect`))
    return { authorize, callback: `/auth/${name}/callback?code=the-code&state=${authorize.searchParams.get('state')}` }
}

const seconds = () => Math.floor(Temporal.Now.instant().epochMilliseconds / 1000)

/** An ID token as a provider sends it. Its signature is not checked: it came straight from the token endpoint over TLS. */
const idToken = (claims: Record<string, unknown>) =>
    [
        { alg: 'RS256', typ: 'JWT' },
        { iat: seconds(), exp: seconds() + 3600, ...claims },
    ]
        .map((part) => Buffer.from(JSON.stringify(part)).toString('base64url'))
        .concat('signature')
        .join('.')

const tokens = (extra: Record<string, unknown> = {}) =>
    http.response({ access_token: 'access-1', token_type: 'bearer', scope: 'read:user,user:email', ...extra })

describe('GitHub', () => {
    const profile = { id: 583231, login: 'octocat', name: 'The Octocat', email: null, avatar_url: 'https://avatars.example/583231' }

    test('the redirect asks for the user:email scope with state and PKCE, and no nonce', async () => {
        await withApp(async (social) => {
            const { authorize } = await start(social.browser(), 'github')
            assert.equal(`${authorize.origin}${authorize.pathname}`, 'https://github.com/login/oauth/authorize')
            assert.equal(authorize.searchParams.get('client_id'), 'github-id')
            assert.equal(authorize.searchParams.get('redirect_uri'), 'http://localhost/auth/github/callback')
            assert.equal(authorize.searchParams.get('scope'), 'user:email')
            assert.equal(authorize.searchParams.get('response_type'), 'code')
            assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256')
            assert.equal(authorize.searchParams.get('nonce'), null)
        })
    })

    test('the callback trades the code, reads the user, and takes the primary address GitHub verified', async () => {
        await withApp(async (social) => {
            const browser = social.browser()
            const { callback } = await start(browser, 'github')
            const outgoing = fake(social, {
                'github.com/login/oauth/access_token': tokens(),
                'api.github.com/user': http.response(profile),
                'api.github.com/user/emails': http.response([
                    { email: 'old@example.com', primary: false, verified: true },
                    { email: 'octocat@example.com', primary: true, verified: true },
                ]),
            })
            const response = await browser.get(callback)
            assert.equal(response.status, 200, response.text)
            const body = response.json<{ user: Record<string, unknown>; token: string; verifiedEmail: string | null }>()
            assert.equal(body.user.id, '583231')
            assert.equal(body.user.nickname, 'octocat')
            assert.equal(body.user.name, 'The Octocat')
            assert.equal(body.user.email, 'octocat@example.com')
            assert.equal(body.user.avatar, 'https://avatars.example/583231')
            assert.deepEqual(body.user.approvedScopes, ['read:user', 'user:email'])
            assert.equal(body.token, 'access-1')
            assert.equal(body.verifiedEmail, 'octocat@example.com')

            const [exchange, user, emails] = outgoing.sent()
            assert.equal(exchange!.method, 'POST')
            assert.ok(exchange!.hasHeader('accept', 'application/json'))
            const form = exchange!.data()
            assert.equal(form.client_id, 'github-id')
            assert.equal(form.client_secret, 'github-secret')
            assert.equal(form.code, 'the-code')
            assert.equal(form.grant_type, 'authorization_code')
            assert.equal(form.redirect_uri, 'http://localhost/auth/github/callback')
            assert.match(String(form.code_verifier), /^[\w-]{43}$/)
            for (const request of [user!, emails!]) {
                assert.ok(request.hasHeader('authorization', 'Bearer access-1'))
                assert.ok(request.hasHeader('accept', 'application/vnd.github+json'))
                assert.ok(request.hasHeader('user-agent'))
            }
        })
    })

    test('a primary address GitHub has not verified is the email, but not a verified one', async () => {
        await withApp(async (social) => {
            const browser = social.browser()
            const { callback } = await start(browser, 'github')
            fake(social, {
                'github.com/login/oauth/access_token': tokens(),
                'api.github.com/user': http.response({ ...profile, email: 'public@example.com' }),
                'api.github.com/user/emails': http.response([{ email: 'octocat@example.com', primary: true, verified: false }]),
            })
            const body = (await browser.get(callback)).json<{ user: { email: string }; verifiedEmail: string | null }>()
            assert.equal(body.user.email, 'octocat@example.com')
            assert.equal(body.verifiedEmail, null)
        })
    })

    test('without the emails scope, the public address is kept, unverified', async () => {
        await withApp(async (social) => {
            const browser = social.browser()
            const { callback } = await start(browser, 'github')
            fake(social, {
                'github.com/login/oauth/access_token': tokens(),
                'api.github.com/user': http.response({ ...profile, email: 'public@example.com' }),
                'api.github.com/user/emails': http.response({ message: 'Not Found' }, 404),
            })
            const body = (await browser.get(callback)).json<{ user: { email: string }; verifiedEmail: string | null }>()
            assert.equal(body.user.email, 'public@example.com')
            assert.equal(body.verifiedEmail, null)
        })
    })

    test('an error in a 200 token response, as GitHub sends one, is refused with its description', async () => {
        await withApp(async (social) => {
            const browser = social.browser()
            const { callback } = await start(browser, 'github')
            fake(social, {
                'github.com/login/oauth/access_token': http.response({
                    error: 'bad_verification_code',
                    error_description: 'The code passed is incorrect or expired.',
                }),
            })
            const response = await browser.get(callback)
            assert.equal(response.status, 502)
            assert.deepEqual(response.json(), {
                code: 'E_SOCIALITE_PROVIDER',
                message:
                    'GitHub refused the token exchange with HTTP 200: bad_verification_code: The code passed is incorrect or expired..',
            })
        })
    })

    test('a form-encoded token response is read too', async () => {
        await withApp(async (social) => {
            const browser = social.browser()
            const { callback } = await start(browser, 'github')
            fake(social, {
                'github.com/login/oauth/access_token': http.response('access_token=access-2&scope=user%3Aemail&token_type=bearer', 200, {
                    'content-type': 'application/x-www-form-urlencoded',
                }),
                'api.github.com/user': http.response(profile),
                'api.github.com/user/emails': http.response([]),
            })
            const response = await browser.get(callback)
            assert.equal(response.status, 200, response.text)
            assert.equal(response.json<{ token: string }>().token, 'access-2')
        })
    })

    test('a token response without an access token, and a user without an id, are refused', async () => {
        await withApp(async (social) => {
            const browser = social.browser()
            const first = await start(browser, 'github')
            fake(social, { 'github.com/login/oauth/access_token': http.response({ token_type: 'bearer' }) })
            assert.deepEqual((await browser.get(first.callback)).json(), {
                code: 'E_SOCIALITE_PROVIDER',
                message: `GitHub's token response has no access token: {"token_type":"bearer"}.`,
            })
        })
        await withApp(async (social) => {
            const browser = social.browser()
            const { callback } = await start(browser, 'github')
            fake(social, {
                'github.com/login/oauth/access_token': tokens(),
                'api.github.com/user': http.response({ login: 'octocat' }),
                'api.github.com/user/emails': http.response([]),
            })
            assert.deepEqual((await browser.get(callback)).json(), {
                code: 'E_SOCIALITE_PROVIDER',
                message: 'GitHub did not say who the user is: the user has no id.',
            })
        })
    })

    test('a user API that fails is refused with its status', async () => {
        await withApp(async (social) => {
            const browser = social.browser()
            const { callback } = await start(browser, 'github')
            fake(social, {
                'github.com/login/oauth/access_token': tokens(),
                'api.github.com/user': http.response({ message: 'Bad credentials' }, 401),
            })
            assert.deepEqual((await browser.get(callback)).json(), {
                code: 'E_SOCIALITE_PROVIDER',
                message: `GitHub's user API answered HTTP 401: {"message":"Bad credentials"}.`,
            })
        })
    })

    test('a provider that cannot be reached is a provider error', async () => {
        await withApp(async (social) => {
            const browser = social.browser()
            const { callback } = await start(browser, 'github')
            fake(social, { 'github.com/login/oauth/access_token': http.failedConnection('getaddrinfo ENOTFOUND github.com') })
            const body = (await browser.get(callback)).json<{ code: string; message: string }>()
            assert.equal(body.code, 'E_SOCIALITE_PROVIDER')
            assert.match(body.message, /^GitHub's token endpoint could not be reached: /)
        })
    })
})

describe('Google', () => {
    const claims = (nonce: string | null, extra: Record<string, unknown> = {}) => ({
        iss: 'https://accounts.google.com',
        aud: 'google-id',
        azp: 'google-id',
        sub: '1078',
        nonce,
        name: 'Ada Lovelace',
        email: 'ada@example.com',
        email_verified: true,
        picture: 'https://lh3.example/ada',
        ...extra,
    })

    test('the redirect asks for openid, profile and email, with a nonce', async () => {
        await withApp(async (social) => {
            const { authorize } = await start(social.browser(), 'google')
            assert.equal(`${authorize.origin}${authorize.pathname}`, 'https://accounts.google.com/o/oauth2/v2/auth')
            assert.equal(authorize.searchParams.get('scope'), 'openid profile email')
            assert.match(authorize.searchParams.get('nonce') ?? '', /^[\w-]{43}$/)
        })
    })

    test('the user comes from the ID token, under either form of the issuer', async () => {
        for (const issuer of ['https://accounts.google.com', 'accounts.google.com']) {
            await withApp(async (social) => {
                const browser = social.browser()
                const { authorize, callback } = await start(browser, 'google')
                const nonce = authorize.searchParams.get('nonce')
                const outgoing = fake(social, {
                    'oauth2.googleapis.com/token': tokens({ id_token: idToken(claims(nonce, { iss: issuer })) }),
                })
                const response = await browser.get(callback)
                assert.equal(response.status, 200, response.text)
                const body = response.json<{ user: Record<string, unknown>; verifiedEmail: string | null }>()
                assert.equal(body.user.id, '1078')
                assert.equal(body.user.nickname, null)
                assert.equal(body.user.name, 'Ada Lovelace')
                assert.equal(body.user.avatar, 'https://lh3.example/ada')
                assert.equal(body.verifiedEmail, 'ada@example.com')
                assert.equal(outgoing.sent().length, 1, 'no user info request')
            })
        }
    })

    test('an ID token from another issuer is refused', async () => {
        await withApp(async (social) => {
            const browser = social.browser()
            const { authorize, callback } = await start(browser, 'google')
            fake(social, {
                'oauth2.googleapis.com/token': tokens({
                    id_token: idToken(claims(authorize.searchParams.get('nonce'), { iss: 'https://evil.example' })),
                }),
            })
            assert.deepEqual((await browser.get(callback)).json(), {
                code: 'E_SOCIALITE_PROVIDER',
                message: `Google's ID token was issued by "https://evil.example", not "https://accounts.google.com" or "accounts.google.com".`,
            })
        })
    })

    test('a token response without an ID token, or with one that is not a JWT, is refused', async () => {
        for (const [extra, reason] of [
            [{}, 'is missing from the token response.'],
            [{ id_token: 'not-a-jwt' }, 'is not a JWT.'],
            [{ id_token: 'a.b%.c' }, 'has claims that are not JSON.'],
            [{ id_token: `a.${Buffer.from('[1]').toString('base64url')}.c` }, 'has claims that are not a JSON object.'],
        ] as const) {
            await withApp(async (social) => {
                const browser = social.browser()
                const { callback } = await start(browser, 'google')
                fake(social, { 'oauth2.googleapis.com/token': tokens(extra) })
                assert.deepEqual((await browser.get(callback)).json(), {
                    code: 'E_SOCIALITE_PROVIDER',
                    message: `Google's ID token ${reason}`,
                })
            })
        }
    })
})

describe('Microsoft', () => {
    const consumers = '9188040d-6c67-4c5b-b112-36a304b66dad'
    const work = '72f988bf-86f1-41af-91ab-2d7cd011db47'
    const claims = (nonce: string | null, tid: string, extra: Record<string, unknown> = {}) => ({
        iss: `https://login.microsoftonline.com/${tid}/v2.0`,
        aud: 'microsoft-id',
        tid,
        oid: '00000000-0000-0000-66f3-3332eca7ea81',
        sub: 'pairwise-subject',
        nonce,
        name: 'Ada Lovelace',
        email: 'ada@example.com',
        ...extra,
    })

    /** Signs in with an ID token of these claims and returns the callback's response body. */
    async function signIn(social: SocialApp, make: (nonce: string | null) => Record<string, unknown>) {
        const browser = social.browser()
        const { authorize, callback } = await start(browser, 'microsoft')
        fake(social, { 'oauth2/v2.0/token': tokens({ id_token: idToken(make(authorize.searchParams.get('nonce'))) }) })
        return { authorize, body: (await browser.get(callback)).json<Record<string, unknown>>() }
    }

    test('the common tenant takes any tenant’s token, with the issuer of the tenant it names; the id is the object ID', async () => {
        await withApp(async (social) => {
            const { authorize, body } = await signIn(social, (nonce) => claims(nonce, consumers))
            assert.equal(`${authorize.origin}${authorize.pathname}`, 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize')
            const user = body.user as Record<string, unknown>
            assert.equal(user.id, '00000000-0000-0000-66f3-3332eca7ea81')
            assert.equal(user.avatar, null)
            // A personal account's address is one Microsoft verified.
            assert.equal(body.verifiedEmail, 'ada@example.com')
        })
    })

    test("a work account's address is verified only when the token says so", async () => {
        await withApp(async (social) => {
            const { body } = await signIn(social, (nonce) => claims(nonce, work))
            assert.equal((body.user as { email: string }).email, 'ada@example.com')
            assert.equal(body.verifiedEmail, null)
        })
        await withApp(async (social) => {
            const { body } = await signIn(social, (nonce) => claims(nonce, work, { xms_edov: true }))
            assert.equal(body.verifiedEmail, 'ada@example.com')
        })
    })

    test("an issuer that is not the named tenant's is refused", async () => {
        await withApp(async (social) => {
            const { body } = await signIn(social, (nonce) =>
                claims(nonce, work, { iss: `https://login.microsoftonline.com/${consumers}/v2.0` }),
            )
            assert.deepEqual(body, {
                code: 'E_SOCIALITE_PROVIDER',
                message: `Microsoft's ID token was issued by "https://login.microsoftonline.com/${consumers}/v2.0", not "https://login.microsoftonline.com/${work}/v2.0".`,
            })
        })
    })

    test('an application set up for one tenant by its ID takes no other tenant’s token', async () => {
        await withApp(
            async (social) => {
                const { authorize, body } = await signIn(social, (nonce) => claims(nonce, consumers))
                assert.equal(authorize.pathname, `/${work}/oauth2/v2.0/authorize`)
                assert.deepEqual(body, {
                    code: 'E_SOCIALITE_PROVIDER',
                    message: `Microsoft's ID token was issued by "https://login.microsoftonline.com/${consumers}/v2.0", which this application does not accept.`,
                })
            },
            { MICROSOFT_TENANT: work },
        )
        await withApp(
            async (social) => {
                const { body } = await signIn(social, (nonce) => claims(nonce, work))
                assert.equal(body.verifiedEmail, null)
                assert.equal((body.user as { name: string }).name, 'Ada Lovelace')
            },
            { MICROSOFT_TENANT: work },
        )
    })
})

describe('Facebook', () => {
    test('the redirect asks for the email permission with a state, and no PKCE or nonce', async () => {
        await withApp(async (social) => {
            const { authorize } = await start(social.browser(), 'facebook')
            assert.equal(`${authorize.origin}${authorize.pathname}`, 'https://www.facebook.com/v27.0/dialog/oauth')
            assert.equal(authorize.searchParams.get('client_id'), 'facebook-id')
            assert.equal(authorize.searchParams.get('redirect_uri'), 'http://localhost/auth/facebook/callback')
            assert.equal(authorize.searchParams.get('scope'), 'email')
            assert.match(authorize.searchParams.get('state') ?? '', /^[\w-]{43}$/)
            for (const parameter of ['code_challenge', 'code_challenge_method', 'nonce'])
                assert.equal(authorize.searchParams.get(parameter), null)
        })
    })

    test('the callback trades the code without a verifier and reads the user with an app secret proof; the address is not verified', async () => {
        await withApp(async (social) => {
            const browser = social.browser()
            const { callback } = await start(browser, 'facebook')
            const outgoing = fake(social, {
                'graph.facebook.com/v27.0/oauth/access_token': http.response({
                    access_token: 'fb-token',
                    token_type: 'bearer',
                    expires_in: 5183944,
                }),
                'graph.facebook.com/v27.0/me*': http.response({ id: '10229', name: 'Ada Lovelace', email: 'ada@example.com' }),
            })
            const response = await browser.get(callback)
            assert.equal(response.status, 200, response.text)
            const body = response.json<{ user: Record<string, unknown>; token: string; verifiedEmail: string | null }>()
            assert.equal(body.user.id, '10229')
            assert.equal(body.user.nickname, null)
            assert.equal(body.user.name, 'Ada Lovelace')
            assert.equal(body.user.email, 'ada@example.com')
            assert.equal(body.user.avatar, 'https://graph.facebook.com/v27.0/10229/picture?type=large')
            assert.equal(body.user.expiresIn, 5183944)
            assert.equal(body.verifiedEmail, null)
            assert.equal(body.token, 'fb-token')

            const [exchange, me] = outgoing.sent()
            const form = exchange!.data()
            assert.equal(exchange!.method, 'POST')
            assert.equal(form.client_id, 'facebook-id')
            assert.equal(form.client_secret, 'facebook-secret')
            assert.equal(form.code, 'the-code')
            assert.equal(form.code_verifier, undefined)
            const url = new URL(me!.url)
            assert.equal(url.searchParams.get('fields'), 'id,name,email')
            assert.equal(url.searchParams.get('appsecret_proof'), createHmac('sha256', 'facebook-secret').update('fb-token').digest('hex'))
            assert.equal(url.searchParams.get('access_token'), null, 'the token goes in a header, not the URL')
            assert.ok(me!.hasHeader('authorization', 'Bearer fb-token'))
        })
    })

    test("a Graph API error is refused with Facebook's answer", async () => {
        await withApp(async (social) => {
            const browser = social.browser()
            const { callback } = await start(browser, 'facebook')
            fake(social, {
                'graph.facebook.com/v27.0/oauth/access_token': http.response(
                    { error: { message: 'This authorization code has expired.', type: 'OAuthException', code: 100 } },
                    400,
                ),
            })
            const body = (await browser.get(callback)).json<{ code: string; message: string }>()
            assert.equal(body.code, 'E_SOCIALITE_PROVIDER')
            assert.match(
                body.message,
                /^Facebook refused the token exchange with HTTP 400: \{"error":\{"message":"This authorization code has expired\."/,
            )
        })
    })

    test('without an email permission granted, the user has no address', async () => {
        await withApp(async (social) => {
            const browser = social.browser()
            const { callback } = await start(browser, 'facebook')
            fake(social, {
                'graph.facebook.com/v27.0/oauth/access_token': http.response({ access_token: 'fb-token', token_type: 'bearer' }),
                'graph.facebook.com/v27.0/me*': http.response({ id: '10229', name: 'Ada Lovelace' }),
            })
            const body = (await browser.get(callback)).json<{ user: { email: string | null }; verifiedEmail: string | null }>()
            assert.equal(body.user.email, null)
            assert.equal(body.verifiedEmail, null)
        })
    })
})
