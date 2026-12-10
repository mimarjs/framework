// Checks that each starter kit is the base application plus files of its own, and that the kits have the same server.
// The base application (mimarjs/mimar) and the kits (mimarjs/react-starter-kit, vue-starter-kit, svelte-starter-kit)
// copy the code they share, as Laravel's kits do, so a change to a shared file is made in every one of them.
//
// Every file the base application tracks must be in each kit and be the same there, except the few a kit changes by
// design: its routes, its welcome page, and what it tells people and agents about itself. A kit whose pages use another
// library than the base application's has its own page files as well: the pages and their entry points, the Vite,
// Svelte and Biome settings, and the packages for them in package.json, whose other fields stay the same. The kits'
// other files, their server, are the same in every kit: each kit is compared with the first one named. CI runs it on
// checkouts of the same-named branches.
//
//   node tools/check-starter-kits.ts <base> <kit>...     exits 1 and lists each difference
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'

/** The base application's files that a kit changes: the routes and pages it adds, and how it describes itself. */
export const kitChanges: readonly string[] = [
    'README.md',
    '.agents/skills/auth-and-authorization/SKILL.md',
    '.agents/skills/inertia-frontend/SKILL.md',
    '.agents/skills/testing-mimar-apps/SKILL.md',
    'bootstrap/app.ts',
    'routes/web.ts',
    'resources/js/pages/Welcome.tsx',
]

/** Besides `resources/js/`, the files that differ with the library a kit's pages use. */
const pageFiles: readonly string[] = [
    'README.md',
    'AGENTS.md',
    '.agents/skills/inertia-frontend/SKILL.md',
    'biome.json',
    'package.json',
    'resources/views/app.ts',
    'svelte.config.js',
    'vite.config.ts',
]

/**
 * The packages that differ with the library a kit's pages use. TypeScript is one of them: vue-tsc and svelte-check do
 * not run on TypeScript 7 yet.
 */
export const pagePackages: readonly string[] = [
    '@inertiajs/react',
    'react',
    'react-dom',
    '@types/react',
    '@types/react-dom',
    '@vitejs/plugin-react',
    '@inertiajs/vue3',
    'vue',
    '@vitejs/plugin-vue',
    'vue-tsc',
    '@inertiajs/svelte',
    'svelte',
    '@sveltejs/vite-plugin-svelte',
    'svelte-check',
    'typescript',
]

interface Manifest {
    dependencies?: Record<string, string>
    devDependencies?: Record<string, string>
    scripts?: Record<string, string>
}

/** The files Git tracks in a checkout, with `/` separators. */
function trackedFiles(folder: string): string[] {
    const listed = spawnSync('git', ['ls-files', '-z'], { cwd: folder, encoding: 'utf8' })
    if (listed.status !== 0) throw new Error(`${folder} is not a Git checkout: ${listed.stderr.trim()}`)
    return listed.stdout.split('\0').filter((path) => path !== '')
}

/** A text file's content with LF line endings, so a checkout with CRLF compares the same. */
function content(path: string): string {
    return readFileSync(path, 'utf8').replaceAll('\r\n', '\n')
}

/** Whether a file belongs to a kit's pages, and so differs with the library they use. */
function isPageFile(path: string): boolean {
    return path.startsWith('resources/js/') || pageFiles.includes(path)
}

/** A checkout's package.json, or nothing when it has none. */
function manifest(folder: string): Manifest | undefined {
    const path = join(folder, 'package.json')
    return existsSync(path) ? (JSON.parse(content(path)) as Manifest) : undefined
}

/** The Inertia adapter a checkout's pages use (`@inertiajs/react`, `@inertiajs/vue3`…), from its package.json. */
function adapter(folder: string): string | undefined {
    return Object.keys(manifest(folder)?.dependencies ?? {}).find((name) => name.startsWith('@inertiajs/'))
}

/** package.json without what the pages add to it: their packages, and the check script that runs their type-checker. */
function serverManifest(folder: string): string {
    const { dependencies = {}, devDependencies = {}, scripts = {}, ...fields } = manifest(folder) ?? {}
    const without = (entries: Record<string, string>, names: readonly string[]) =>
        Object.fromEntries(Object.entries(entries).filter(([name]) => !names.includes(name)))
    return JSON.stringify({
        ...fields,
        dependencies: without(dependencies, pagePackages),
        devDependencies: without(devDependencies, pagePackages),
        scripts: without(scripts, ['check']),
    })
}

/** What differs between the base application and a kit. Empty when the kit is the base application plus its own files. */
export function checkStarterKit(base: string, kit: string, changes: readonly string[] = kitChanges): string[] {
    const name = basename(resolve(kit))
    const ownPages = adapter(kit) !== adapter(base)
    const problems: string[] = []
    for (const path of trackedFiles(base)) {
        if (changes.includes(path) || (ownPages && isPageFile(path) && path !== 'package.json')) continue
        if (!existsSync(join(kit, path))) {
            problems.push(
                `${path} is in the base application but not in ${name}: a kit is the base application plus its own files. Copy it over.`,
            )
        } else if (ownPages && path === 'package.json') {
            if (serverManifest(base) !== serverManifest(kit)) {
                problems.push(
                    `package.json differs between the base application and ${name} beyond the packages for the pages: make the same change in both.`,
                )
            }
        } else if (content(join(base, path)) !== content(join(kit, path))) {
            problems.push(`${path} differs between the base application and ${name}: make the same change in both.`)
        }
    }
    return problems
}

/**
 * What differs between the kits' servers: the files outside their pages that are not the base application's, which
 * `checkStarterKit` checks. Each kit is compared with the first. Empty when every kit has the same ones, the same.
 */
export function checkKitServers(base: string, kits: readonly string[], changes: readonly string[] = kitChanges): string[] {
    const [first, ...others] = kits
    if (first === undefined) return []
    const shared = new Set(trackedFiles(base).filter((path) => !changes.includes(path)))
    const server = (kit: string) => new Set(trackedFiles(kit).filter((path) => !shared.has(path) && !isPageFile(path)))
    const reference = basename(resolve(first))
    const firstFiles = server(first)
    const problems: string[] = []
    for (const kit of others) {
        const name = basename(resolve(kit))
        const kitFiles = server(kit)
        for (const path of [...new Set([...firstFiles, ...kitFiles])].sort()) {
            if (!kitFiles.has(path)) {
                problems.push(`${path} is in ${reference} but not in ${name}: the kits have the same server, so add it to every kit.`)
            } else if (!firstFiles.has(path)) {
                problems.push(`${path} is in ${name} but not in ${reference}: the kits have the same server, so add it to every kit.`)
            } else if (content(join(first, path)) !== content(join(kit, path))) {
                problems.push(
                    `${path} differs between ${reference} and ${name}: the kits have the same server, so make the same change in every kit.`,
                )
            }
        }
    }
    return problems
}

if (import.meta.main) {
    const [base, ...kits] = process.argv.slice(2)
    if (base === undefined || kits.length === 0) {
        console.error('Usage: node tools/check-starter-kits.ts <base application> <kit>...')
        process.exit(2)
    }
    const problems = [...kits.flatMap((kit) => checkStarterKit(base, kit)), ...checkKitServers(base, kits)]
    for (const problem of problems) console.error(problem)
    if (problems.length > 0) process.exit(1)
    console.log(`${kits.map((kit) => basename(resolve(kit))).join(', ')}: the base application's files, and the same server.`)
}
