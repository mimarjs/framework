// A kit's teams option, end to end (create-mimar --teams; see starter.e2e.ts): Chromium signs up and works in the
// personal team made for the new user, makes a team and invites someone as an admin. The invited person signs up in
// another browser, opens the mailed link, joins the team and works in it, then switches back to their own team with
// the menu at the top. The owner sees them on the team, with their role.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { type Browser, chromium, type Page } from 'playwright-core'
import { hasFile, mailedLink, noSignUp, person, type ServedApp, serveApp, signUp } from './app.ts'

const skip =
    noSignUp || (hasFile('app/http/handlers/settings/teams.ts') ? false : 'the application has no teams: make it with create-mimar --teams')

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

/** Waits until the team menu at the top shows `name` as the team the user works in. */
async function workingIn(page: Page, name: string): Promise<void> {
    await page.getByRole('combobox', { name: 'Team' }).locator('option:checked', { hasText: name }).waitFor({ state: 'attached' })
}

test('make a team and invite someone, who joins with the mailed link; each switches between their teams', { skip }, async () => {
    const { url } = app
    const ada = person('Ada Lovelace')
    const grace = person('Grace Hopper')
    const page = await browser.newPage()
    await signUp(page, app, ada)
    await workingIn(page, 'Ada’s Team')

    await page.getByRole('link', { name: 'Settings' }).click()
    await page.getByRole('link', { name: 'Teams' }).click()
    await page.waitForURL(`${url}/settings/teams`)
    await page.getByLabel('Name').fill('Engines')
    await page.getByRole('button', { name: 'Make the team' }).click()
    await page.waitForURL(new RegExp(`^${url}/settings/teams/\\d+$`))
    await page.getByText('Engines is made, and you are working in it.').waitFor()
    await workingIn(page, 'Engines')
    const team = page.url()

    await page.getByLabel('Email address').fill(grace.email)
    await page.getByLabel('Role', { exact: true }).selectOption('admin')
    const from = app.written()
    await page.getByRole('button', { name: 'Invite' }).click()
    await page.getByText(`An invitation is on its way to ${grace.email}.`).waitFor()
    await page.getByText(`${grace.email} · Admin`).waitFor()
    const [link] = await app.waitForOutput(mailedLink(app, '/team-invitations/'), 'invitation mail', from)

    // Grace, in a browser of her own, signs up with the address the invitation went to and opens its link.
    const other = await browser.newContext()
    const theirs = await other.newPage()
    await signUp(theirs, app, grace)
    await theirs.goto(link)
    await theirs.waitForURL(`${url}/dashboard`)
    await theirs.getByText('You have joined Engines.').waitFor()
    await workingIn(theirs, 'Engines')
    await theirs.getByRole('combobox', { name: 'Team' }).selectOption({ label: 'Grace’s Team' })
    await workingIn(theirs, 'Grace’s Team')
    await other.close()

    // Ada sees Grace on the team, as an admin, and no invitation waiting.
    await page.goto(team)
    assert.equal(await page.getByRole('combobox', { name: `${grace.name}’s role` }).inputValue(), 'admin')
    assert.equal(await page.getByText(`${grace.email} · Admin`).count(), 0)
    await page.close()
})
