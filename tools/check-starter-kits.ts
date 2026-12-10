// Checks that each starter kit is the base application plus files of its own. The base application (mimarjs/mimar)
// and the kits (mimarjs/react-starter-kit) copy the code they share, as Laravel's kits do, so a change to a shared file
// is made in every one of them. Every file the base application tracks must be in the kit and be the same there, except
// the few a kit changes by design: its routes, its welcome page, and what it tells people and agents about itself.
// CI runs it on checkouts of the same-named branches.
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

/** What differs between the base application and a kit. Empty when the kit is the base application plus its own files. */
export function checkStarterKit(base: string, kit: string, changes: readonly string[] = kitChanges): string[] {
    const name = basename(resolve(kit))
    const problems: string[] = []
    for (const path of trackedFiles(base)) {
        if (changes.includes(path)) continue
        if (!existsSync(join(kit, path))) {
            problems.push(
                `${path} is in the base application but not in ${name}: a kit is the base application plus its own files. Copy it over.`,
            )
        } else if (content(join(base, path)) !== content(join(kit, path))) {
            problems.push(`${path} differs between the base application and ${name}: make the same change in both.`)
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
    const problems = kits.flatMap((kit) => checkStarterKit(base, kit))
    for (const problem of problems) console.error(problem)
    if (problems.length > 0) process.exit(1)
    console.log(`${kits.map((kit) => basename(resolve(kit))).join(', ')}: the base application's files, the same.`)
}
