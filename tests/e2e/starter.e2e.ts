// The application a new user gets with a starter kit, end to end: the same test for the React, Vue and Svelte kits, so
// it finds what it uses by label, role and text, never by a kit's markup. CI makes the application with create-mimar
// from this commit, the installer and the kit, all packed as npm would publish them, builds it and runs its tests, then
// passes its folder in MIMAR_E2E_APP. Here the application serves itself (`node main.ts serve`) and Chromium uses it as
// a person would: registers, opens the verification link from the logged mail, signs out and in again, moves between
// pages with Inertia, submits a form the server refuses and sees the field's error, and signs out. The base
// application has no sign-in, so on it this test is skipped; welcome.e2e.ts covers what every application has. The
// kits' options have tests of their own: teams.e2e.ts, two-factor.e2e.ts and social-login.e2e.ts.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { type Browser, chromium } from 'playwright-core'
import { mailedLink, noSignUp, person, type ServedApp, serveApp, signIn, signOut } from './app.ts'

let app: ServedApp
let browser: Browser

before(async () => {
    if (noSignUp !== false) return
    app = await serveApp()
    browser = await chromium.launch()
})

after(async () => {
    await browser?.close()
    app?.stop()
})

test('register, verify, sign out and in, move with Inertia, see a field error, sign out', { skip: noSignUp }, async () => {
    const page = await browser.newPage()
    const { url } = app
    const ada = person('Ada Lovelace')

    // Registering signs the user in; the dashboard waits for a verified address.
    await page.goto(`${url}/register`)
    await page.getByLabel('Name').fill(ada.name)
    await page.getByLabel('Email address').fill(ada.email)
    await page.getByLabel('Password', { exact: true }).fill(ada.password)
    await page.getByLabel('Confirm password').fill(ada.password)
    const from = app.written()
    await page.getByRole('button', { name: 'Create account' }).click()
    await page.waitForURL(`${url}/verify-email`)
    await page.getByText('Verify your email address').waitFor()

    // The log mailer writes the message to the application's output, link included.
    const [link] = await app.waitForOutput(mailedLink(app, '/verify-email/'), 'verification mail', from)
    await page.goto(link)
    await page.waitForURL(`${url}/dashboard`)
    await page.getByText('Your email address is verified.').waitFor()

    await signOut(page, app)
    await page.goto(`${url}/dashboard`)
    await page.waitForURL(`${url}/login`)

    await signIn(page, app, ada)
    await page.waitForURL(`${url}/dashboard`)

    // An Inertia visit swaps the page without loading a new document, so a value set on window survives it.
    await page.evaluate(() => {
        ;(globalThis as { stayed?: boolean }).stayed = true
    })
    await page.getByRole('link', { name: 'Settings' }).click()
    await page.waitForURL(`${url}/settings/profile`)
    await page.getByRole('link', { name: 'Password' }).click()
    await page.waitForURL(`${url}/settings/password`)
    assert.equal(await page.evaluate(() => (globalThis as { stayed?: boolean }).stayed), true, 'the visits were Inertia visits')

    // The server refuses a wrong current password, and the form shows the message under that field.
    await page.getByLabel('Current password').fill('not the password')
    await page.getByLabel('New password', { exact: true }).fill('another long passphrase')
    await page.getByLabel('Confirm new password').fill('another long passphrase')
    await page.getByRole('button', { name: 'Save' }).click()
    const field = page.getByLabel('Current password')
    await page.getByText('The password is incorrect.').waitFor()
    assert.equal(await field.getAttribute('aria-invalid'), 'true')
    assert.equal(await page.evaluate(() => (globalThis as { stayed?: boolean }).stayed), true, 'the error came back without a page load')

    await signOut(page, app)
    await page.goto(`${url}/settings/profile`)
    await page.waitForURL(`${url}/login`)
    await page.close()
})
