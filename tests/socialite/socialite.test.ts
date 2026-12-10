// The socialite facade and its providers: which names are a 404, what a provider that is not set up logs, the fakes of
// socialite.fake(), the user object, and the checks on what an application passes to the driver and to
// socialite.oauth2() and socialite.oidc().
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { log } from 'mimarjs/log'
import { AccessDeniedError, InvalidStateError, ProviderError, SocialUser, socialite } from 'mimarjs/socialite'
import { location, noIdentityProvider, type SocialApp, socialApp } from './fixture.ts'

let social: SocialApp
const unit = <T>(work: () => T | Promise<T>) => social.instance.app.scope(async () => work())

before(async () => {
    social = await socialApp(noIdentityProvider, {
        GITHUB_CLIENT_ID: 'github-id',
        GITHUB_CLIENT_SECRET: 'github-secret',
        APP_DEBUG: 'true',
    })
})
after(async () => {
    await social?.instance.app.close()
})

/** Asserts that `work` throws a MimarError with this code and message. */
async function rejects(work: () => unknown, code: string, message: string): Promise<void> {
    await assert.rejects(unit(work), (error: { code?: string; message?: string }) => {
        assert.equal(error.code, code)
        assert.equal(error.message, message)
        return true
    })
}

describe('providers by name', () => {
    test('an unknown provider, or a name that cannot be one, is a 404', async () => {
        for (const path of ['/auth/gitlab/redirect', '/auth/github.com/redirect', '/auth/-github/redirect']) {
            const response = await social.browser().withHeaders({ accept: 'application/json' }).get(path)
            assert.equal(response.status, 404, path)
        }
        await rejects(() => socialite.driver('nope'), 'E_SOCIALITE_UNKNOWN_PROVIDER', 'Not Found')
    })

    test('a provider without a client ID is a 404 that logs what to set', async () => {
        const logged = await unit(() => log.fake())
        const response = await social.browser().withHeaders({ accept: 'application/json' }).get('/auth/google/redirect')
        assert.equal(response.status, 404)
        logged.assertLogged(
            'warning',
            'Sign-in with Google is not set up: set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, or services.google in config/services.ts.',
        )
        await rejects(() => socialite.driver('google'), 'E_SOCIALITE_NOT_CONFIGURED', 'Not Found')
    })

    test("a factory that returns something else than a provider is the application's error", async () => {
        const response = await social.browser().withHeaders({ accept: 'application/json' }).get('/auth/broken/redirect')
        assert.equal(response.status, 500)
        assert.equal(
            response.json<{ message: string }>().message,
            'The "broken" social login provider\'s factory returned something that is not a provider. Return socialite.oauth2({ … }) or socialite.oidc({ … }).',
        )
    })
})

describe('the driver', () => {
    test('with() refuses the parameters social login sets itself, and values that are not text', async () => {
        for (const key of ['state', 'redirect_uri', 'Scope', 'nonce', 'code_challenge']) {
            await rejects(
                () => socialite.driver('github').with({ [key]: 'x' }),
                'E_SOCIALITE_RESERVED_PARAMETER',
                `with() cannot set "${key}": social login sets it itself. Ask for scopes with scopes(), and set the callback with redirectUrl().`,
            )
        }
        await rejects(
            () => socialite.driver('github').with({ prompt: 1 as never }),
            'E_SOCIALITE_INVALID_PARAMETER',
            'with() takes text values; "prompt" is number.',
        )
    })

    test('scopes() and setScopes() take names without spaces', async () => {
        for (const scopes of ['', 'repo gist', ['repo', ''], [1]] as never[]) {
            await rejects(
                () => socialite.driver('github').scopes(scopes),
                'E_SOCIALITE_INVALID_SCOPE',
                "scopes() takes a scope or a list of scopes, each a name without spaces: ['repo', 'gist'].",
            )
        }
        await rejects(
            () => socialite.driver('github').setScopes(['a b']),
            'E_SOCIALITE_INVALID_SCOPE',
            "setScopes() takes a scope or a list of scopes, each a name without spaces: ['repo', 'gist'].",
        )
    })

    test('redirectUrl() takes a path or a URL', async () => {
        await rejects(
            () => socialite.driver('github').redirectUrl(''),
            'E_SOCIALITE_REDIRECT_OFF_SITE',
            'redirectUrl() takes a path, such as /auth/github/callback, or a full URL on this site.',
        )
    })

    test('each modifier returns a new driver, so a configured one can be kept', async () => {
        await unit(() => {
            const base = socialite.driver('github')
            const more = base.scopes(['repo'])
            assert.notEqual(base, more)
            assert.notEqual(more.stateless(), more)
        })
        const response = await social.browser().get('/with/github?scope=repo&prompt=consent')
        const authorize = location(response)
        assert.equal(authorize.searchParams.get('scope'), 'user:email repo')
        assert.equal(authorize.searchParams.get('prompt'), 'consent')
        const only = location(await social.browser().get('/with/github?only=read:user'))
        assert.equal(only.searchParams.get('scope'), 'read:user')
    })
})

describe('socialite.fake()', () => {
    test('skips the provider: the redirect goes to a fake page, and the callback returns the user without a state', async () => {
        const fresh = await socialApp(noIdentityProvider)
        try {
            await fresh.instance.app.scope(async () =>
                socialite.fake('gitlab', { id: 7, name: 'Ada', email: 'ada@example.com', emailVerified: true }),
            )
            const browser = fresh.browser()
            assert.equal(location(await browser.get('/auth/gitlab/redirect')).href, 'https://socialite.fake/gitlab/authorize')
            const response = await browser.get('/auth/gitlab/callback')
            assert.equal(response.status, 200, response.text)
            const body = response.json<{ user: Record<string, unknown>; token: string; verifiedEmail: string }>()
            assert.equal(body.user.id, '7')
            assert.equal(body.user.provider, 'gitlab')
            assert.equal(body.token, 'fake-token')
            assert.equal(body.verifiedEmail, 'ada@example.com')
        } finally {
            await fresh.instance.app.close()
        }
    })

    test('throws the error it is given', async () => {
        const fresh = await socialApp(noIdentityProvider)
        try {
            await fresh.instance.app.scope(async () => socialite.fake('github', new AccessDeniedError('github')))
            const response = await fresh.browser().get('/auth/github/callback?error=access_denied')
            assert.equal(response.status, 403)
            assert.deepEqual(response.json(), { code: 'E_SOCIALITE_ACCESS_DENIED', message: 'The sign-in was cancelled.' })
        } finally {
            await fresh.instance.app.close()
        }
    })

    test('refuses a name that cannot be a provider, and a user without an id', async () => {
        await rejects(
            () => socialite.fake('git hub', { id: 1 }),
            'E_SOCIALITE_INVALID_PROVIDER',
            `socialite.fake() takes a provider's name, such as 'github', not "git hub".`,
        )
        for (const user of [{}, null, { id: true }] as never[]) {
            await rejects(
                () => socialite.fake('github', user),
                'E_SOCIALITE_INVALID_FAKE',
                "socialite.fake() takes the user the sign-in returns, with at least an id: socialite.fake('github', { id: '1', email: 'ada@example.com' }), or the error it throws.",
            )
        }
    })
})

describe('the user', () => {
    test('is frozen, keeps its tokens out of JSON, and has a verified email only when the provider verified one', () => {
        const user = new SocialUser(
            'github',
            { id: 42, nickname: 'ada', email: 'ada@example.com', emailVerified: true, raw: { plan: 'pro' } },
            { token: 'secret-token', refreshToken: 'secret-refresh', expiresIn: 3600, approvedScopes: ['user:email'] },
        )
        assert.equal(user.id, '42')
        assert.equal(user.verifiedEmail(), 'ada@example.com')
        assert.ok(Object.isFrozen(user) && Object.isFrozen(user.raw) && Object.isFrozen(user.approvedScopes))
        const json = JSON.stringify(user)
        assert.ok(!json.includes('secret-token') && !json.includes('secret-refresh'))
        assert.deepEqual(JSON.parse(json).raw, { plan: 'pro' })
        assert.equal(new SocialUser('github', { id: 1, email: 'ada@example.com' }, { token: 't' }).verifiedEmail(), null)
        assert.equal(new SocialUser('github', { id: 1, emailVerified: true }, { token: 't' }).emailVerified, false)
    })

    test('the errors say what happened', () => {
        assert.equal(new InvalidStateError().message, 'This sign-in has expired or was started elsewhere. Please try again.')
        assert.equal(new InvalidStateError().status, 403)
        assert.equal(new AccessDeniedError('github').provider, 'github')
        const failure = new ProviderError('github', 'GitHub is down.')
        assert.equal(failure.status, 502)
        assert.equal(failure.code, 'E_SOCIALITE_PROVIDER')
        assert.equal(failure.message, 'GitHub is down.')
    })
})

describe('socialite.oauth2() and socialite.oidc()', () => {
    const user = async () => ({ id: '1' })

    test('take absolute http or https URLs', () => {
        assert.throws(() => socialite.oauth2({ authorizeUrl: 'github.com/login', tokenUrl: 'https://github.com/token', user }), {
            code: 'E_SOCIALITE_INVALID_URL',
            message: 'The authorizeUrl of socialite.oauth2() must be an absolute http or https URL, not "github.com/login".',
        })
        assert.throws(() => socialite.oauth2({ authorizeUrl: 'https://github.com/login', tokenUrl: 'ftp://github.com/token', user }), {
            code: 'E_SOCIALITE_INVALID_URL',
            message: 'The tokenUrl of socialite.oauth2() must be an absolute http or https URL, not "ftp://github.com/token".',
        })
        assert.throws(() => socialite.oidc({ issuer: 'gitlab.com' }), {
            code: 'E_SOCIALITE_INVALID_URL',
            message: 'The issuer of socialite.oidc() must be an absolute http or https URL, not "gitlab.com".',
        })
    })

    test('oauth2() needs a user function, and both take scopes without spaces', () => {
        assert.throws(() => socialite.oauth2({ authorizeUrl: 'https://a.example', tokenUrl: 'https://a.example/token' } as never), {
            code: 'E_SOCIALITE_INVALID_PROVIDER',
            message:
                "socialite.oauth2() needs a user function that reads the user with the access token: user: (token) => http.withToken(token).get('https://…/me').",
        })
        assert.throws(
            () =>
                socialite.oauth2({ authorizeUrl: 'https://a.example', tokenUrl: 'https://a.example/token', scopes: ['read write'], user }),
            {
                code: 'E_SOCIALITE_INVALID_SCOPE',
                message: "socialite.oauth2() takes its scopes as a list of names without spaces: ['openid', 'email'].",
            },
        )
        assert.throws(
            () => socialite.oauth2({ authorizeUrl: 'https://a.example', tokenUrl: 'https://a.example/token', pkce: 'no' as never, user }),
            {
                code: 'E_SOCIALITE_INVALID_PROVIDER',
                message: 'The pkce option of socialite.oauth2() is true or false.',
            },
        )
        assert.throws(() => socialite.oidc({ issuer: 'https://gitlab.com', scopes: [''] }), {
            code: 'E_SOCIALITE_INVALID_SCOPE',
            message: "socialite.oidc() takes its scopes as a list of names without spaces: ['openid', 'email'].",
        })
    })
})
