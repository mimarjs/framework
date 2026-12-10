// Broadcasting end to end, in the application a new user gets with `npx mimar reverb:install` run in it (CI does both;
// see starter.e2e.ts), with any of the starter kits. A copy of the application gains an event broadcast on the user's
// private channel, a job that changes a count and dispatches it, and a page whose count is a live prop, written in the
// kit's language (React, Vue or Svelte). Then the application, a queue worker and the WebSocket server run as separate
// processes, as `mimar dev` runs them; Chromium signs up and opens the page, whose Echo subscribes to the channel
// through /broadcasting/auth; the job is queued from another process, and the count on the page refreshes with a
// partial reload, without a page load.
import assert from 'node:assert/strict'
import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { after, before, test } from 'node:test'
import { type Browser, chromium } from 'playwright-core'

const folder = process.env.MIMAR_E2E_APP
if (folder === undefined || !existsSync(join(folder, 'main.ts'))) {
    throw new Error('Set MIMAR_E2E_APP to the folder of an application made with create-mimar, built (npm run build) and migrated.')
}
const installed = /^BROADCAST_CONNECTION=reverb$/m.test(readFileSync(join(folder, '.env'), 'utf8'))
// The page needs a signed-in user, so this runs on a starter kit; the base application has no sign-up.
const skip = !existsSync(join(folder, 'app/http/handlers/auth/register.ts'))
    ? 'the application has no sign-up: make it with create-mimar --starter react, vue or svelte'
    : installed
      ? false
      : 'the application broadcasts through no WebSocket server: run npx mimar reverb:install and npm install in it'

/** The page that shows the live count, in each kit's language, by the extension of its pages. */
const livePages: Record<string, string> = {
    tsx: `export default function Live({ userId, count }: { userId: number; count: number }) {
    return (
        <main>
            <h1>Live</h1>
            <p>
                User <span data-user>{userId}</span>
            </p>
            <p>
                Count: <output aria-label="Count">{count}</output>
            </p>
        </main>
    )
}
`,
    vue: `<script setup lang="ts">
defineProps<{ userId: number; count: number }>()
</script>

<template>
    <main>
        <h1>Live</h1>
        <p>User <span data-user>{{ userId }}</span></p>
        <p>Count: <output aria-label="Count">{{ count }}</output></p>
    </main>
</template>
`,
    svelte: `<script lang="ts">
    let { userId, count }: { userId: number; count: number } = $props()
</script>

<main>
    <h1>Live</h1>
    <p>User <span data-user>{userId}</span></p>
    <p>Count: <output aria-label="Count">{count}</output></p>
</main>
`,
}
const pageExtension = Object.keys(livePages).find((extension) => existsSync(join(folder, `resources/js/pages/Welcome.${extension}`)))

const files: Record<string, string> = {
    'app/live-count.ts': `import { existsSync, readFileSync, writeFileSync } from 'node:fs'

const file = \`\${import.meta.dirname}/../storage/app/live-count.txt\`

export function readCount(): number {
    return existsSync(file) ? Number(readFileSync(file, 'utf8')) : 0
}

export function bumpCount(): void {
    writeFileSync(file, String(readCount() + 1))
}
`,
    'app/events/count-changed.ts': `import { privateChannel } from 'mimarjs/broadcast'
import { defineEvent } from 'mimarjs/events'

export const CountChanged = defineEvent<{ userId: number }>('counts.changed', {
    broadcast: { on: ({ userId }) => privateChannel(\`users.\${userId}\`) },
})
`,
    'app/jobs/bump-count.ts': `import { defineJob } from 'mimarjs/queue'
import { CountChanged } from 'app/events/count-changed'
import { bumpCount } from 'app/live-count'

export const BumpCount = defineJob({
    name: 'bump-count',
    async handle({ userId }: { userId: number }) {
        bumpCount()
        await CountChanged.dispatch({ userId })
    },
})
`,
    'app/http/handlers/live.ts': `import { auth } from 'mimarjs/auth'
import type { HttpRequest } from 'mimarjs/http'
import { inertia } from 'mimarjs/inertia'
import { CountChanged } from 'app/events/count-changed'
import { readCount } from 'app/live-count'

export function show(_request: HttpRequest) {
    const userId = auth.userOrFail().id
    return inertia.render('Live', {
        userId,
        count: inertia.live(() => readCount()).on(CountChanged, { userId }),
    })
}
`,
    'database/migrations/2026_12_07_000000_create_jobs_table.ts': `import { queue } from 'mimarjs/queue'
import { defineMigration } from 'mimarjs/schema'

export default defineMigration(async () => {
    await queue.createTables()
})
`,
}

let copy = ''
let url = ''
let browser: Browser | undefined
const processes: { name: string; child: ChildProcess; output: string }[] = []

/** A port nothing listens on, from the system. */
async function freePort(): Promise<number> {
    const probe = createServer()
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve))
    const address = probe.address()
    await new Promise<void>((resolve) => probe.close(() => resolve()))
    if (address === null || typeof address === 'string') throw new Error('No port from the system.')
    return address.port
}

/** Sets a variable in .env text, in place or at the end. */
function setVariable(text: string, name: string, value: string): string {
    const line = `${name}=${value}`
    const pattern = new RegExp(`^${name}=.*$`, 'm')
    return pattern.test(text) ? text.replace(pattern, line) : `${text.replace(/\n*$/, '\n')}${line}\n`
}

/** Replaces `from` once in a file of the copy, failing when the starter reads otherwise. */
function insert(file: string, from: string, to: string): void {
    const path = join(copy, file)
    const text = readFileSync(path, 'utf8')
    if (text.split(from).length !== 2) throw new Error(`${file} no longer has ${JSON.stringify(from)} once; update this test.`)
    writeFileSync(path, text.replace(from, to))
}

/** Runs a command of the copy to its end. */
function run(args: readonly string[]): string {
    const result = spawnSync(process.execPath, args, { cwd: copy, encoding: 'utf8' })
    if (result.status !== 0) throw new Error(`${args.join(' ')} failed:\n${result.stdout}${result.stderr}`)
    return result.stdout
}

function start(name: string, args: readonly string[]): (typeof processes)[number] {
    const entry = { name, child: spawn(process.execPath, ['main.ts', ...args], { cwd: copy }), output: '' }
    entry.child.stdout?.on('data', (chunk: Buffer) => (entry.output += chunk.toString()))
    entry.child.stderr?.on('data', (chunk: Buffer) => (entry.output += chunk.toString()))
    processes.push(entry)
    return entry
}

/** Waits until a process's output matches, and returns the match. */
async function waitFor(entry: (typeof processes)[number], pattern: RegExp, what: string): Promise<RegExpMatchArray> {
    for (let waited = 0; waited < 30_000; waited += 100) {
        const match = entry.output.match(pattern)
        if (match !== null) return match
        if (entry.child.exitCode !== null) break
        await delay(100)
    }
    const outputs = processes.map(({ name, output }) => `${name}:\n${output}`).join('\n')
    throw new Error(`No ${what}. The processes' output:\n${outputs}`)
}

before(async () => {
    if (skip !== false) return
    const appPort = await freePort()
    const socketPort = await freePort()
    url = `http://127.0.0.1:${appPort}`

    copy = realpathSync(mkdtempSync(join(tmpdir(), 'mimar-e2e-live-')))
    cpSync(folder, copy, { recursive: true, filter: (source) => !/[\\/]node_modules$/.test(source) })
    symlinkSync(join(folder, 'node_modules'), join(copy, 'node_modules'), 'junction')
    if (pageExtension === undefined) throw new Error('The application has no resources/js/pages/Welcome.tsx, .vue or .svelte.')
    const pages = { ...files, [`resources/js/pages/Live.${pageExtension}`]: livePages[pageExtension]! }
    for (const [file, text] of Object.entries(pages)) {
        mkdirSync(dirname(join(copy, file)), { recursive: true })
        writeFileSync(join(copy, file), text)
    }
    insert(
        'routes/web.ts',
        "import * as dashboard from 'app/http/handlers/dashboard'\n",
        "import * as dashboard from 'app/http/handlers/dashboard'\nimport * as live from 'app/http/handlers/live'\n",
    )
    insert(
        'routes/web.ts',
        "        route.get('/verify-email', verification.show)\n",
        "        route.get('/verify-email', verification.show)\n        route.get('/live', live.show)\n",
    )

    // The browser reaches the WebSocket server where VITE_REVERB_ says, which the build bakes into the page script.
    let env = readFileSync(join(copy, '.env'), 'utf8')
    for (const [name, value] of [
        ['APP_URL', url],
        ['QUEUE_CONNECTION', 'database'],
        ['REVERB_HOST', '"127.0.0.1"'],
        ['REVERB_PORT', String(socketPort)],
        ['REVERB_SERVER_HOST', '127.0.0.1'],
        ['REVERB_SERVER_PORT', String(socketPort)],
    ] as const) {
        env = setVariable(env, name, value)
    }
    writeFileSync(join(copy, '.env'), env)

    run(['main.ts', 'migrate'])
    const vite = join(copy, 'node_modules', 'vite', 'bin', 'vite.js')
    run([vite, 'build'])
    run([vite, 'build', '--ssr'])

    const server = start('serve', ['serve', '--host', '127.0.0.1', '--port', String(appPort)])
    const worker = start('queue:work', ['queue:work'])
    const sockets = start('reverb:start', ['reverb:start', '--debug'])
    await waitFor(server, /Mimar is serving/, 'line saying the application serves')
    await waitFor(worker, /Working the queue/, 'line saying the worker works')
    await waitFor(sockets, /The WebSocket server listens on/, 'line saying the WebSocket server listens')
    browser = await chromium.launch()
})

after(async () => {
    await browser?.close()
    for (const { child } of processes) child.kill()
    await Promise.all(
        processes.map(({ child }) => (child.exitCode === null ? new Promise((resolve) => child.once('exit', resolve)) : null)),
    )
    if (copy !== '') rmSync(copy, { recursive: true, force: true, maxRetries: 10 })
})

test('a queued job broadcasts on the private channel through the WebSocket server, and the live prop refreshes', { skip }, async () => {
    assert.ok(browser)
    const page = await browser.newPage()
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    const reloads: string[] = []
    page.on('request', (request) => {
        const only = request.headers()['x-inertia-partial-data']
        if (only !== undefined) reloads.push(only)
    })

    const password = 'correct horse battery staple'
    await page.goto(`${url}/register`)
    await page.getByLabel('Name').fill('Ada Lovelace')
    await page.getByLabel('Email address').fill(`ada.${Date.now()}@example.com`)
    await page.getByLabel('Password', { exact: true }).fill(password)
    await page.getByLabel('Confirm password').fill(password)
    await page.getByRole('button', { name: 'Create account' }).click()
    await page.waitForURL(`${url}/verify-email`)

    await page.goto(`${url}/live`)
    const count = page.getByLabel('Count')
    assert.equal(await count.textContent(), '0')
    const userId = Number(await page.locator('[data-user]').textContent())
    assert.ok(userId > 0)

    // Echo asked /broadcasting/auth, and the WebSocket server let it in.
    const [sockets] = processes.filter(({ name }) => name === 'reverb:start')
    assert.ok(sockets)
    await waitFor(sockets, new RegExp(`subscribed to private-users\\.${userId}\\.`), 'subscription to the user channel')
    await page.evaluate(() => {
        ;(globalThis as { stayed?: boolean }).stayed = true
    })

    run(['main.ts', 'eval', `await (await import('app/jobs/bump-count')).BumpCount.dispatch({ userId: ${userId} })`])
    await waitFor(sockets, new RegExp(`Event "counts\\.changed" sent on private-users\\.${userId} to 1 connection\\.`), 'broadcast')
    await page.getByLabel('Count').filter({ hasText: '1' }).waitFor({ timeout: 15_000 })

    assert.deepEqual(reloads, ['count'], 'one partial reload of the live prop')
    assert.equal(await page.evaluate(() => (globalThis as { stayed?: boolean }).stayed), true, 'no page load')
    assert.deepEqual(errors, [])
    await page.close()
})
