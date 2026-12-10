// The application a new user gets with a starter kit, end to end: the same test for the React, Vue and Svelte kits, so
// it finds what it uses by label, role and text, never by a kit's markup. CI makes the application with create-mimar
// from this commit, the installer and the kit, all packed as npm would publish them, builds it and runs its tests, then
// passes its folder in MIMAR_E2E_APP. Here the application serves itself (`node main.ts serve`) and Chromium uses it as
// a person would: registers, opens the verification link from the logged mail, signs out and in again, moves between
// pages with Inertia, submits a form the server refuses and sees the field's error, and signs out. The base
// application has no sign-in, so on it this test is skipped; welcome.e2e.ts covers what every application has.
import assert from 'node:assert/strict'
import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { after, before, test } from 'node:test'
import { type Browser, chromium, type Page } from 'playwright-core'

const folder = process.env.MIMAR_E2E_APP
if (folder === undefined || !existsSync(join(folder, 'main.ts'))) {
    throw new Error('Set MIMAR_E2E_APP to the folder of an application made with create-mimar, built (npm run build) and migrated.')
}
const skip = existsSync(join(folder, 'app/http/handlers/auth/register.ts'))
    ? false
    : 'the application has no sign-up: make it with create-mimar --starter react, vue or svelte'

let server: ChildProcess
let output = ''
let url = ''
let browser: Browser

/** A port nothing listens on, from the system. */
async function freePort(): Promise<number> {
    const probe = createServer()
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve))
    const address = probe.address()
    await new Promise<void>((resolve) => probe.close(() => resolve()))
    if (address === null || typeof address === 'string') throw new Error('No port from the system.')
    return address.port
}

/** Waits until the server's output matches, and returns the match. */
async function waitForOutput(pattern: RegExp, what: string): Promise<RegExpMatchArray> {
    for (let waited = 0; waited < 30_000; waited += 100) {
        const match = output.match(pattern)
        if (match !== null) return match
        if (server.exitCode !== null) break
        await delay(100)
    }
    throw new Error(`No ${what} from the application. Its output:\n${output}`)
}

before(async () => {
    if (skip !== false) return
    const port = await freePort()
    url = `http://127.0.0.1:${port}`
    server = spawn(process.execPath, ['main.ts', 'serve', '--host', '127.0.0.1', '--port', String(port)], {
        cwd: folder,
        // Links in mail, the verification link among them, are made from APP_URL.
        env: { ...process.env, APP_URL: url },
    })
    server.stdout?.on('data', (chunk: Buffer) => (output += chunk.toString()))
    server.stderr?.on('data', (chunk: Buffer) => (output += chunk.toString()))
    await waitForOutput(/Mimar is serving/, 'line saying it serves')
    browser = await chromium.launch()
})

after(async () => {
    await browser?.close()
    server?.kill()
})

async function signIn(page: Page, email: string, password: string): Promise<void> {
    await page.goto(`${url}/login`)
    await page.getByLabel('Email address').fill(email)
    await page.getByLabel('Password', { exact: true }).fill(password)
    await page.getByRole('button', { name: 'Sign in' }).click()
}

test('register, verify, sign out and in, move with Inertia, see a field error, sign out', { skip }, async () => {
    const page = await browser.newPage()
    const email = `ada.${Date.now()}@example.com`
    const password = 'correct horse battery staple'

    // Registering signs the user in; the dashboard waits for a verified address.
    await page.goto(`${url}/register`)
    await page.getByLabel('Name').fill('Ada Lovelace')
    await page.getByLabel('Email address').fill(email)
    await page.getByLabel('Password', { exact: true }).fill(password)
    await page.getByLabel('Confirm password').fill(password)
    await page.getByRole('button', { name: 'Create account' }).click()
    await page.waitForURL(`${url}/verify-email`)
    await page.getByText('Verify your email address').waitFor()

    // The log mailer writes the message to the application's output, link included. The text part puts the link in
    // brackets after the button's label, and the closing bracket is not part of it: a signature with a character
    // added is refused.
    const [link] = await waitForOutput(new RegExp(`${url.replaceAll('.', '\\.')}/verify-email/[^\\s"\\\\)]+`), 'verification mail')
    await page.goto(link)
    await page.waitForURL(`${url}/dashboard`)
    await page.getByText('Your email address is verified.').waitFor()

    await page.getByRole('button', { name: 'Sign out' }).click()
    await page.waitForURL(`${url}/`)
    await page.goto(`${url}/dashboard`)
    await page.waitForURL(`${url}/login`)

    await signIn(page, email, password)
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

    await page.getByRole('button', { name: 'Sign out' }).click()
    await page.waitForURL(`${url}/`)
    await page.goto(`${url}/settings/profile`)
    await page.waitForURL(`${url}/login`)
    await page.close()
})
