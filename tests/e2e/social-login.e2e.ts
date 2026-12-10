// A kit's social login option, end to end (create-mimar --social; see starter.e2e.ts), with a local OpenID Connect
// provider standing in for GitLab (GITLAB_HOST): Chromium signs up with "Continue with GitLab", lands on the dashboard
// with the address the provider verified, and sets a password, so the email address and password sign in too. A
// sign-in the user cancels at the provider comes back to the sign-in page, and the next one signs in to the same user.
import { after, before, test } from 'node:test'
import { type Browser, chromium, type Page } from 'playwright-core'
import { IdentityProvider } from '../fixtures/identity-provider.ts'
import { hasFile, noSignUp, person, type ServedApp, serveApp, signIn, signOut } from './app.ts'

const skip =
    noSignUp ||
    (hasFile('app/http/handlers/auth/social-login.ts') ? false : 'the application has no social login: make it with create-mimar --social')

let provider: IdentityProvider
let app: ServedApp
let browser: Browser

before(async () => {
    if (skip !== false) return
    provider = await IdentityProvider.start()
    app = await serveApp({
        GITLAB_CLIENT_ID: provider.clientId,
        GITLAB_CLIENT_SECRET: provider.clientSecret,
        GITLAB_HOST: provider.issuer,
    })
    browser = await chromium.launch()
})

after(async () => {
    await browser?.close()
    app?.stop()
    await provider?.close()
})

/** Clicks "Continue with GitLab" on the sign-in page; the provider approves at once, or declines. */
async function continueWithGitLab(page: Page): Promise<void> {
    await page.goto(`${app.url}/login`)
    await page.getByRole('link', { name: 'Continue with GitLab' }).click()
}

test('sign up with GitLab, set a password, sign in with either; a cancelled sign-in signs no one in', { skip }, async () => {
    const { url } = app
    const ada = person('Ada Lovelace')
    provider.user = { sub: `gitlab-${ada.email}`, name: ada.name, email: ada.email, email_verified: true }
    const page = await browser.newPage()

    await continueWithGitLab(page)
    await page.waitForURL(`${url}/dashboard`)

    // No password yet: the settings offer to set one instead of changing it.
    await page.getByRole('link', { name: 'Settings' }).click()
    await page.getByRole('link', { name: 'Password' }).click()
    await page.getByText('Set a password').waitFor()
    await page.getByLabel('New password', { exact: true }).fill(ada.password)
    await page.getByLabel('Confirm new password').fill(ada.password)
    await page.getByRole('button', { name: 'Save' }).click()
    await page.getByText('Your password has been set. You can sign in with it too.').waitFor()
    await signOut(page, app)

    await signIn(page, app, ada)
    await page.waitForURL(`${url}/dashboard`)
    await signOut(page, app)

    provider.deny = true
    await continueWithGitLab(page)
    await page.waitForURL(`${url}/login`)
    await page.getByText('The sign-in was cancelled.').waitFor()
    provider.deny = false

    await continueWithGitLab(page)
    await page.waitForURL(`${url}/dashboard`)
    await page.close()
})
