// A kit's two-factor authentication option, end to end (create-mimar --two-factor; see starter.e2e.ts): Chromium signs
// up, confirms the password to open the settings, turns two-factor authentication on with a code made from the setup
// key as an authenticator app makes it, and keeps a recovery code. Signing in then asks for a code: a wrong one is
// refused, the next one from the app signs in, and so, once each, do recovery codes. Last, it turns it off, and the
// password alone signs in again. Codes are made here, from the key the page shows, so the test waits for no clock.
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { after, before, test } from 'node:test'
import { type Browser, chromium, type Page } from 'playwright-core'
import { hasFile, noSignUp, person, type ServedApp, serveApp, signIn, signOut, signUp } from './app.ts'

const skip =
    noSignUp ||
    (hasFile('app/http/handlers/auth/two-factor-challenge.ts')
        ? false
        : 'the application has no two-factor authentication: make it with create-mimar --two-factor')

let app: ServedApp
let browser: Browser

before(async () => {
    if (skip !== false) return
    app = await serveApp()
    browser = await chromium.launch()
})

after(async () => {
    await browser?.close()
    app?.stop()
})

/** The authenticator app's code for a 30-second step: RFC 6238, SHA-1, six digits. */
function code(key: string, step: number): string {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
    let bits = ''
    for (const character of key.replace(/\s/g, '').toUpperCase()) bits += alphabet.indexOf(character).toString(2).padStart(5, '0')
    const secret = Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2)))
    const counter = Buffer.alloc(8)
    counter.writeBigUInt64BE(BigInt(step))
    const hmac = createHmac('sha1', secret).update(counter).digest()
    const offset = hmac[hmac.length - 1]! & 0x0f
    return ((hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).toString().padStart(6, '0')
}

const currentStep = () => Math.floor(Date.now() / 30_000)

/** Enters a code on the challenge page and submits it. */
async function answer(page: Page, label: 'Code' | 'Recovery code', value: string): Promise<void> {
    await page.getByLabel(label, { exact: true }).fill(value)
    await page.getByRole('button', { name: 'Sign in' }).click()
}

test('turn two-factor authentication on, sign in with a code and with a recovery code, turn it off', { skip }, async () => {
    const page = await browser.newPage()
    const { url } = app
    const ada = person('Ada Lovelace')
    await signUp(page, app, ada)

    // The two-factor settings ask for the password first, then come back.
    await page.getByRole('link', { name: 'Settings' }).click()
    await page.getByRole('link', { name: 'Two-factor authentication' }).click()
    await page.waitForURL(`${url}/confirm-password`)
    await page.getByLabel('Password', { exact: true }).fill(ada.password)
    await page.getByRole('button', { name: 'Confirm' }).click()
    await page.waitForURL(`${url}/settings/two-factor`)

    await page.getByRole('button', { name: 'Turn on' }).click()
    await page.getByText('Setup key:').waitFor()
    const key = (await page.getByText('Setup key:').textContent())!.replace('Setup key:', '').trim()
    const confirmed = currentStep()
    await page.getByLabel('Code', { exact: true }).fill(code(key, confirmed))
    await page.getByRole('button', { name: 'Confirm' }).click()
    await page.getByText('Two-factor authentication is on.', { exact: true }).waitFor()
    const codes = page.getByRole('list', { name: 'Recovery codes' }).getByRole('listitem')
    await codes.first().waitFor()
    assert.equal(await codes.count(), 8)
    const [recovery = '', another = ''] = (await codes.allTextContents()).map((text) => text.trim())
    await signOut(page, app)

    // The password alone no longer signs in; a code that is not the app's is refused.
    await signIn(page, app, ada)
    await page.waitForURL(`${url}/two-factor-challenge`)
    await answer(page, 'Code', code(key, confirmed - 5))
    await page.getByText('The code is invalid.').waitFor()
    // The code used to turn it on cannot be used again; the app's next one can.
    await answer(page, 'Code', code(key, confirmed + 1))
    await page.waitForURL(`${url}/dashboard`)
    await signOut(page, app)

    // A recovery code signs in once.
    await signIn(page, app, ada)
    await page.waitForURL(`${url}/two-factor-challenge`)
    await page.getByRole('button', { name: 'Use a recovery code instead' }).click()
    await answer(page, 'Recovery code', recovery)
    await page.waitForURL(`${url}/dashboard`)
    await signOut(page, app)
    await signIn(page, app, ada)
    await page.waitForURL(`${url}/two-factor-challenge`)
    await page.getByRole('button', { name: 'Use a recovery code instead' }).click()
    await answer(page, 'Recovery code', recovery)
    await page.getByText('The recovery code is invalid.').waitFor()
    await answer(page, 'Recovery code', another)
    await page.waitForURL(`${url}/dashboard`)

    // Turned off, after the password again, signing in takes the password alone.
    await page.goto(`${url}/settings/two-factor`)
    await page.waitForURL(`${url}/confirm-password`)
    await page.getByLabel('Password', { exact: true }).fill(ada.password)
    await page.getByRole('button', { name: 'Confirm' }).click()
    await page.waitForURL(`${url}/settings/two-factor`)
    await page.getByRole('button', { name: 'Turn off' }).click()
    await page.getByText('Two-factor authentication is off.').waitFor()
    await signOut(page, app)
    await signIn(page, app, ada)
    await page.waitForURL(`${url}/dashboard`)
    await page.close()
})
