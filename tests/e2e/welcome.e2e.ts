// What every new application has, the base one and each starter kit: CI makes it with create-mimar (see
// starter.e2e.ts), builds it, and passes its folder in MIMAR_E2E_APP. The application serves itself outside debug mode,
// as in production, and Chromium opens the welcome page, an address that does not exist, whose error page is the
// Inertia page Error, and goes home from there with an Inertia visit. The health route answers.
import assert from 'node:assert/strict'
import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { after, before, test } from 'node:test'
import { type Browser, chromium } from 'playwright-core'

const folder = process.env.MIMAR_E2E_APP
if (folder === undefined || !existsSync(join(folder, 'main.ts'))) {
    throw new Error('Set MIMAR_E2E_APP to the folder of an application made with create-mimar, built (npm run build) and migrated.')
}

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

before(async () => {
    const port = await freePort()
    url = `http://127.0.0.1:${port}`
    server = spawn(process.execPath, ['main.ts', 'serve', '--host', '127.0.0.1', '--port', String(port)], {
        cwd: folder,
        // Outside debug mode an error renders the error page instead of its details.
        env: { ...process.env, APP_URL: url, APP_DEBUG: 'false' },
    })
    server.stdout?.on('data', (chunk: Buffer) => (output += chunk.toString()))
    server.stderr?.on('data', (chunk: Buffer) => (output += chunk.toString()))
    for (let waited = 0; !/Mimar is serving/.test(output); waited += 100) {
        if (waited > 30_000 || server.exitCode !== null) throw new Error(`The application did not start. Its output:\n${output}`)
        await delay(100)
    }
    browser = await chromium.launch()
})

after(async () => {
    await browser?.close()
    server?.kill()
})

test('the welcome page, the error page of an unknown address, home again with Inertia, and /up', async () => {
    const page = await browser.newPage()

    const welcome = await page.goto(`${url}/`)
    assert.equal(welcome?.status(), 200)
    await page.getByRole('heading', { name: 'Your application is running.' }).waitFor()

    const missing = await page.goto(`${url}/nowhere`)
    assert.equal(missing?.status(), 404)
    await page.getByRole('heading', { name: 'Not found' }).waitFor()

    // An Inertia visit swaps the page without loading a new document, so a value set on window survives it.
    await page.evaluate(() => {
        ;(globalThis as { stayed?: boolean }).stayed = true
    })
    await page.getByRole('link', { name: 'Go home' }).click()
    await page.waitForURL(`${url}/`)
    await page.getByRole('heading', { name: 'Your application is running.' }).waitFor()
    assert.equal(await page.evaluate(() => (globalThis as { stayed?: boolean }).stayed), true, 'going home was an Inertia visit')
    await page.close()

    const health = await fetch(`${url}/up`)
    assert.equal(health.status, 200)
})
