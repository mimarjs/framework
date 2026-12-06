// reverb:install: broadcasting to the browsers through the WebSocket server, as Laravel's `reverb:install` and
// `install:broadcasting` set it up. It writes the server's credentials into .env and points BROADCAST_CONNECTION at it;
// adds Echo, the Pusher client and the server's `ws` package to package.json; configures Echo in resources/js/app.tsx
// and hands it Inertia's live props; and creates routes/channels.ts, mounted in bootstrap/app.ts. Each step leaves what is already there as it is, so a
// second run changes nothing. A file that does not read as the starter wrote it is not edited: the lines to add are
// printed instead.
import { randomInt } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { defineCommand, type Io } from '../console/index.ts'
import { currentApplication } from '../scope/index.ts'
import type { Application } from './application.ts'
import { generate, write } from './generators.ts'

const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789'

/** Lowercase letters and digits, as Laravel Reverb makes an app's key and secret. */
function randomText(length: number): string {
    return Array.from({ length }, () => alphabet[randomInt(alphabet.length)]).join('')
}

/** A VITE_ variable repeating a server one, which Vite expands, so the page script can read it. */
function forVite(name: string): readonly [name: string, line: string] {
    return [`VITE_${name}`, `VITE_${name}="\${${name}}"`]
}

/** The .env lines, by variable; an empty name separates the groups. */
function environment(): readonly (readonly [name: string, line: string])[] {
    return [
        ['REVERB_APP_ID', `REVERB_APP_ID=${randomInt(100_000, 1_000_000)}`],
        ['REVERB_APP_KEY', `REVERB_APP_KEY=${randomText(20)}`],
        ['REVERB_APP_SECRET', `REVERB_APP_SECRET=${randomText(20)}`],
        ['REVERB_HOST', 'REVERB_HOST="localhost"'],
        ['REVERB_PORT', 'REVERB_PORT=8080'],
        ['REVERB_SCHEME', 'REVERB_SCHEME=http'],
        ['', ''],
        forVite('REVERB_APP_KEY'),
        forVite('REVERB_HOST'),
        forVite('REVERB_PORT'),
        forVite('REVERB_SCHEME'),
    ]
}

interface EnvironmentChange {
    readonly text: string
    /** The variables added. */
    readonly added: readonly string[]
    /** BROADCAST_CONNECTION's value before; null when it was not set. */
    readonly connection: string | null
}

/** Adds the variables .env lacks, and sets BROADCAST_CONNECTION=reverb. */
function updateEnvironment(text: string): EnvironmentChange {
    const newline = text.includes('\r\n') ? '\r\n' : '\n'
    const has = (name: string) => new RegExp(`^${name}=`, 'm').test(text)
    const current =
        /^BROADCAST_CONNECTION=(.*)$/m
            .exec(text)?.[1]
            ?.trim()
            .replace(/^(["'])(.*)\1$/, '$2') ?? null
    let updated =
        current === null || current === 'reverb' ? text : text.replace(/^BROADCAST_CONNECTION=.*$/m, 'BROADCAST_CONNECTION=reverb')
    const lines = environment().filter(([name]) => name === '' || !has(name))
    const added = lines.map(([name]) => name).filter((name) => name !== '')
    const block = [...(current === null ? ['BROADCAST_CONNECTION=reverb', ''] : []), ...lines.map(([, line]) => line)]
    // No blank line where a group was left out entirely, nor at either end.
    while (block[0] === '') block.shift()
    while (block.at(-1) === '') block.pop()
    if (block.length > 0) {
        const joined = block.join(newline)
        updated =
            updated === '' ? `${joined}${newline}` : `${updated}${updated.endsWith('\n') ? newline : newline + newline}${joined}${newline}`
    }
    return { text: updated, added, connection: current }
}

/** What package.json gains: Echo for the pages (its React hooks with React), the Pusher client, and the server's `ws`. */
function addPackages(file: string): { added: readonly string[]; react: boolean } {
    const text = readFileSync(file, 'utf8')
    const json = JSON.parse(text) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> }
    const installed = { ...json.devDependencies, ...json.dependencies }
    const react = installed.react !== undefined
    const wanted: [string, string][] = [
        [react ? '@laravel/echo-react' : 'laravel-echo', '^2.6.3'],
        ['pusher-js', '^8.6.0'],
        ['ws', '^8.18.0'],
    ]
    const missing = wanted.filter(([name]) => installed[name] === undefined)
    if (missing.length === 0) return { added: [], react }
    const dependencies = { ...json.dependencies, ...Object.fromEntries(missing) }
    json.dependencies = Object.fromEntries(Object.entries(dependencies).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
    const indent = /^([ \t]+)"/m.exec(text)?.[1] ?? '    '
    writeFileSync(file, `${JSON.stringify(json, null, indent)}\n`)
    return { added: missing.map(([name]) => name), react }
}

const echoImport = "import { configureEcho } from '@laravel/echo-react'"
const echoSetup = [
    '// Echo, which brings the broadcasts to the pages: it connects to the WebSocket server the VITE_REVERB_ variables name.',
    'configureEcho({',
    "    broadcaster: 'reverb',",
    '    key: import.meta.env.VITE_REVERB_APP_KEY,',
    '    wsHost: import.meta.env.VITE_REVERB_HOST,',
    '    wsPort: import.meta.env.VITE_REVERB_PORT,',
    '    wssPort: import.meta.env.VITE_REVERB_PORT,',
    "    forceTLS: import.meta.env.VITE_REVERB_SCHEME === 'https',",
    "    enabledTransports: ['ws', 'wss'],",
    '})',
]
/** Echo without React, for a page script of another kind. */
const plainEcho = [
    "import Echo from 'laravel-echo'",
    "import Pusher from 'pusher-js'",
    '',
    'window.Pusher = Pusher',
    'window.Echo = new Echo({',
    ...echoSetup.slice(2),
]

/** Where the last import of a page script ends; null when it has none. */
function importsEnd(text: string): number | null {
    const last = [...text.matchAll(/^import\s[^;]*?\sfrom\s+(['"])[^'"\n]+\1[ \t]*;?[ \t]*$/gm)].at(-1)
    return last === undefined ? null : last.index + last[0].length
}

/** Configures Echo in resources/js/app.tsx, after its imports. Returns what happened, or the lines to add. */
function configureEcho(application: Application, react: boolean): 'configured' | 'already' | readonly string[] {
    if (!react) return plainEcho
    const lines = [echoImport, '', ...echoSetup]
    const file = application.path('resources', 'js', 'app.tsx')
    if (!existsSync(file)) return lines
    const text = readFileSync(file, 'utf8')
    if (text.includes('configureEcho')) return 'already'
    const end = importsEnd(text)
    if (end === null) return lines
    const newline = text.includes('\r\n') ? '\r\n' : '\n'
    const rest = text.slice(end).replace(/^(?:\r?\n)+/, '')
    writeFileSync(
        file,
        `${text.slice(0, end)}${newline}${echoImport}${newline}${newline}${echoSetup.join(newline)}${newline}${newline}${rest}`,
    )
    return 'configured'
}

const liveImport = "import { echo } from '@inertiajs/react/echo'"
const liveOption = ['// Live props reload when an event they listen for is broadcast: Echo hears it.', 'live: echo(),']

/** Hands Inertia's live props to Echo: `live: echo()` in createInertiaApp(). Returns what happened, or the lines to add. */
function wireLiveProps(application: Application): 'wired' | 'already' | readonly string[] {
    const lines = [liveImport, '', 'createInertiaApp({', ...liveOption.map((line) => `    ${line}`), '    // …', '})']
    const file = application.path('resources', 'js', 'app.tsx')
    if (!existsSync(file)) return lines
    const text = readFileSync(file, 'utf8')
    if (text.includes("from '@inertiajs/react/echo'")) return 'already'
    const calls = [...text.matchAll(/createInertiaApp\(\{[ \t]*\r?\n([ \t]+)/g)]
    const call = calls[0]
    const end = importsEnd(text)
    if (calls.length !== 1 || call === undefined || end === null || end > call.index) return lines
    const newline = text.includes('\r\n') ? '\r\n' : '\n'
    const indent = call[1] ?? ''
    const at = call.index + call[0].length - indent.length
    const option = liveOption.map((line) => `${indent}${line}${newline}`).join('')
    writeFileSync(file, `${text.slice(0, end)}${newline}${liveImport}${text.slice(end, at)}${option}${text.slice(at)}`)
    return 'wired'
}

const channelsStub = `// Who may listen on each private and presence channel: /broadcasting/auth asks these callbacks before the WebSocket
// server lets a browser in. A user's own channel, users.{id}, is theirs alone.
import type { Channels } from 'mimarjs/broadcast'

export default (channel: Channels) => {
    channel.private('users.{id}', (user, { id }) => String(user.id) === id)
}
`

const channelsImport = "import channels from 'app/routes/channels'"

/** Mounts routes/channels.ts in bootstrap/app.ts. Returns what happened, or the lines to add when the file reads otherwise. */
function mountChannels(application: Application): 'mounted' | 'already' | readonly string[] {
    const lines = [channelsImport, 'routing.web(web).channels(channels)']
    const file = application.path('bootstrap', 'app.ts')
    if (!existsSync(file)) return lines
    const text = readFileSync(file, 'utf8')
    if (text.includes("from 'app/routes/channels'")) return 'already'
    const webImport = "import web from 'app/routes/web'"
    const call = 'routing.web(web)'
    const once = (part: string) => text.split(part).length === 2
    if (!once(webImport) || !once(call) || text.includes('.channels(')) return lines
    const newline = text.includes('\r\n') ? '\r\n' : '\n'
    writeFileSync(file, text.replace(webImport, `${channelsImport}${newline}${webImport}`).replace(call, `${call}.channels(channels)`))
    return 'mounted'
}

function printLines(io: Io, where: string, lines: readonly string[]): void {
    io.line(`${where}:`)
    io.newLine()
    for (const line of lines) io.line(line === '' ? '' : `    ${line}`)
    io.newLine()
}

function list(names: readonly string[]): string {
    return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
}

export const installReverb = defineCommand({
    name: 'reverb:install',
    description:
        'Set up broadcasting through the WebSocket server: its credentials in .env, Echo in package.json and resources/js/app.tsx, and routes/channels.ts.',
    run({ io }) {
        return generate(io, () => {
            const application = currentApplication('reverb:install') as Application
            let changed = false

            const envFile = application.path('.env')
            if (existsSync(envFile)) {
                const before = readFileSync(envFile, 'utf8')
                const { text, added, connection } = updateEnvironment(before)
                if (text !== before) writeFileSync(envFile, text)
                if (added.length > 0) io.line(`Added ${list(added)} to .env`)
                if (connection !== 'reverb') {
                    io.line(`Set BROADCAST_CONNECTION=reverb in .env${connection === null ? '' : ` (it was ${connection})`}`)
                }
                changed ||= text !== before
            } else {
                printLines(io, 'There is no .env file. Add these lines to the one you create', [
                    'BROADCAST_CONNECTION=reverb',
                    '',
                    ...environment().map(([, line]) => line),
                ])
                changed = true
            }

            const packageFile = application.path('package.json')
            const { added, react } = existsSync(packageFile) ? addPackages(packageFile) : { added: [], react: false }
            if (added.length > 0) io.line(`Added ${list(added)} to package.json`)
            changed ||= added.length > 0

            const echo = configureEcho(application, react)
            if (echo === 'configured') io.line('Configured Echo in resources/js/app.tsx')
            else if (echo !== 'already') printLines(io, 'Configure Echo where the page script starts', echo)
            changed ||= echo === 'configured'
            if (react) {
                const live = wireLiveProps(application)
                if (live === 'wired') io.line('Handed live props to Echo in resources/js/app.tsx')
                else if (live !== 'already') printLines(io, 'Hand live props to Echo in createInertiaApp()', live)
                changed ||= live === 'wired'
            }

            if (!existsSync(application.path('routes', 'channels.ts'))) {
                io.line(`Created ${write('routes/channels.ts', channelsStub, false)}`)
                changed = true
            }
            const mounted = mountChannels(application)
            if (mounted === 'mounted') io.line('Mounted routes/channels.ts in bootstrap/app.ts')
            else if (mounted !== 'already') printLines(io, 'Mount routes/channels.ts in bootstrap/app.ts', mounted)
            changed ||= mounted === 'mounted'

            if (!changed) {
                io.line('Broadcasting through the WebSocket server is set up already.')
                return
            }
            io.line(
                added.length > 0
                    ? 'Next: npm install, then npx mimar dev runs the WebSocket server beside the application.'
                    : 'Next: npx mimar dev runs the WebSocket server beside the application.',
            )
        })
    },
})
