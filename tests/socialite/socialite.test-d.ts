import { type SocialiteDriver, type SocialUser, socialite } from 'mimarjs/socialite'
import type { HttpResponse } from 'mimarjs/http'
import { assertTrue, assertType, type Equal } from '../../src/support/index.ts'

export async function signIn() {
    const driver = socialite.driver('github').scopes(['read:org']).with({ prompt: 'consent' }).redirectUrl('/login/github/callback')
    assertType<SocialiteDriver>(driver)
    assertType<SocialiteDriver>(socialite.driver('gitlab').stateless())
    assertTrue<Equal<Awaited<ReturnType<typeof driver.redirect>>, HttpResponse<null>>>()
    const user = await driver.user()
    assertTrue<Equal<typeof user, SocialUser>>()
    assertType<string>(user.id)
    assertType<string | null>(user.nickname)
    assertType<string | null>(user.verifiedEmail())
    assertType<string>(user.token)
    // @ts-expect-error — parameters are text
    driver.with({ prompt: 1 })
    // @ts-expect-error — the user is read-only
    user.email = 'someone@example.com'
}

socialite.fake('github', { id: 1, email: 'ada@example.com', emailVerified: true })
socialite.fake('github', new Error('declined'))
// @ts-expect-error — a fake user has an id
socialite.fake('github', { email: 'ada@example.com' })

socialite.oauth2({
    authorizeUrl: 'https://a.example/authorize',
    tokenUrl: 'https://a.example/token',
    user: async (token) => ({ id: token }),
})
// @ts-expect-error — an OAuth 2.0 provider reads its user
socialite.oauth2({ authorizeUrl: 'https://a.example/authorize', tokenUrl: 'https://a.example/token' })
socialite.oidc({ issuer: 'https://gitlab.com', label: 'GitLab' })
