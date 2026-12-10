// What the browser tests of a starter kit share: the application CI made with create-mimar (MIMAR_E2E_APP), served by
// itself (`node main.ts serve`) on a free port, and the steps of a person who signs up and in. Each test file serves its
// own copy of the server, with the variables it needs.
import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { Page } from 'playwright-core'

const configured = process.env.MIMAR_E2E_APP
if (configured === undefined || !existsSync(join(configured, 'main.ts'))) {
    throw new Error('Set MIMAR_E2E_APP to the folder of an application made with create-mimar, built (npm run build) and migrated.')
}
/** The application's folder. */
export const folder: string = configured

/** Whether the application has the file: a kit's page, or an option's. */
export function hasFile(path: string): boolean {
    return existsSync(join(folder, path))
}

/** Why a test of signing up is skipped: the base application has none. False on a starter kit. */
export const noSignUp: string | false = hasFile('app/http/handlers/auth/register.ts')
    ? false
    : 'the application has no sign-up: make it with create-mimar --starter react, vue or svelte'

/** A port nothing listens on, from the system. */
async function freePort(): Promise<number> {
    const probe = createServer()
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve))
    const address = probe.address()
    await new Promise<void>((resolve) => probe.close(() => resolve()))
    if (address === null || typeof address === 'string') throw new Error('No port from the system.')
    return address.port
}

export interface ServedApp {
    readonly url: string
    /** How much the server has written: pass it to waitForOutput() to look only at what comes after. */
    written(): number
    /** Waits until the server's output, from `from` on, matches, and returns the match. */
    waitForOutput(pattern: RegExp, what: string, from?: number): Promise<RegExpMatchArray>
    stop(): void
}

/** Serves the application with these variables over its .env, and waits until it says it serves. */
export async function serveApp(env: Record<string, string> = {}): Promise<ServedApp> {
    const port = await freePort()
    const url = `http://127.0.0.1:${port}`
    let output = ''
    const server: ChildProcess = spawn(process.execPath, ['main.ts', 'serve', '--host', '127.0.0.1', '--port', String(port)], {
        cwd: folder,
        // Links in mail, the verification link among them, are made from APP_URL.
        env: { ...process.env, APP_URL: url, ...env },
    })
    server.stdout?.on('data', (chunk: Buffer) => (output += chunk.toString()))
    server.stderr?.on('data', (chunk: Buffer) => (output += chunk.toString()))
    const app: ServedApp = {
        url,
        written: () => output.length,
        async waitForOutput(pattern, what, from = 0) {
            for (let waited = 0; waited < 30_000; waited += 100) {
                const match = output.slice(from).match(pattern)
                if (match !== null) return match
                if (server.exitCode !== null) break
                await delay(100)
            }
            throw new Error(`No ${what} from the application. Its output:\n${output}`)
        },
        stop: () => server.kill(),
    }
    await app.waitForOutput(/Mimar is serving/, 'line saying it serves')
    return app
}

/**
 * A link to `path` in mail the log mailer wrote to the output. The text part puts a link in brackets after the button's
 * label, and the closing bracket is not part of it: a signature with a character added is refused.
 */
export function mailedLink(app: ServedApp, path: string): RegExp {
    return new RegExp(`${app.url.replaceAll('.', '\\.')}${path}[^\\s"\\\\)]+`)
}

export interface Person {
    readonly name: string
    readonly email: string
    readonly password: string
}

/** Someone new, with an address no other test uses. */
export function person(name: string): Person {
    const first = name.split(' ')[0]!.toLowerCase()
    return {
        name,
        email: `${first}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}@example.com`,
        password: 'correct horse battery staple',
    }
}

/** Registers, opens the verification link from the logged mail, and lands on the dashboard. */
export async function signUp(page: Page, app: ServedApp, someone: Person): Promise<void> {
    await page.goto(`${app.url}/register`)
    await page.getByLabel('Name').fill(someone.name)
    await page.getByLabel('Email address').fill(someone.email)
    await page.getByLabel('Password', { exact: true }).fill(someone.password)
    await page.getByLabel('Confirm password').fill(someone.password)
    const from = app.written()
    await page.getByRole('button', { name: 'Create account' }).click()
    await page.waitForURL(`${app.url}/verify-email`)
    const [link] = await app.waitForOutput(mailedLink(app, '/verify-email/'), 'verification mail', from)
    await page.goto(link)
    await page.waitForURL(`${app.url}/dashboard`)
}

/** Fills in the sign-in form. */
export async function signIn(page: Page, app: ServedApp, someone: Pick<Person, 'email' | 'password'>): Promise<void> {
    await page.goto(`${app.url}/login`)
    await page.getByLabel('Email address').fill(someone.email)
    await page.getByLabel('Password', { exact: true }).fill(someone.password)
    await page.getByRole('button', { name: 'Sign in' }).click()
}

/** Signs out with the button at the top of the page. */
export async function signOut(page: Page, app: ServedApp): Promise<void> {
    await page.getByRole('button', { name: 'Sign out' }).click()
    await page.waitForURL(`${app.url}/`)
}
