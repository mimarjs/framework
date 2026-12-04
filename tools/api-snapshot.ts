// The public API snapshot. The declarations reachable from every public entry of packages/mimar are copied
// from dist/ into packages/mimar/api/. `--check` fails when they differ, so every change to the public surface is a
// visible diff in the same commit; `--update` (pnpm api:update) rewrites the snapshot after an intended change.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, normalize, relative, sep } from 'node:path'
import { readJson, report, repositoryRoot, walk } from './lib.ts'

/** Relative path inside dist/ → declaration text, for every .d.ts reachable from a public entry. */
export function collectDeclarations(packageDirectory: string): Map<string, string> {
    const dist = join(packageDirectory, 'dist')
    const manifest = readJson<{ exports?: Record<string, string | Record<string, string>> }>(join(packageDirectory, 'package.json'))
    const pending: string[] = []
    for (const target of Object.values(manifest.exports ?? {})) {
        if (typeof target === 'object' && target.types) pending.push(normalize(join(packageDirectory, target.types)))
    }

    const found = new Map<string, string>()
    while (pending.length > 0) {
        const file = pending.pop()!
        const key = relative(dist, file).split(sep).join('/')
        if (found.has(key)) continue
        if (!existsSync(file)) throw new Error(`${relative(packageDirectory, file)} does not exist. Run pnpm build first.`)
        const text = readFileSync(file, 'utf8')
            .replace(/\n?\/\/# sourceMappingURL=.*$/m, '')
            .trimEnd()
        found.set(key, `${text}\n`)
        for (const match of text.matchAll(/\b(?:from|import)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g)) {
            const specifier = match[1]!.replace(/\.js$/, '.d.ts').replace(/\.ts$/, '.ts')
            const declaration = specifier.endsWith('.d.ts') ? specifier : `${specifier}.d.ts`
            pending.push(normalize(join(dirname(file), declaration)))
        }
    }
    return new Map([...found].sort(([a], [b]) => a.localeCompare(b)))
}

function readSnapshot(snapshotDirectory: string): Map<string, string> {
    if (!existsSync(snapshotDirectory)) return new Map()
    return new Map(
        walk(snapshotDirectory, (name) => name.endsWith('.d.ts')).map((file) => [
            file,
            readFileSync(join(snapshotDirectory, file), 'utf8'),
        ]),
    )
}

function lineDiff(before: string, after: string): string[] {
    const old = before.split('\n')
    const now = after.split('\n')
    const lines: string[] = []
    const removed = old.filter((line) => !now.includes(line))
    const added = now.filter((line) => !old.includes(line))
    for (const line of removed.slice(0, 10)) lines.push(`      - ${line}`)
    for (const line of added.slice(0, 10)) lines.push(`      + ${line}`)
    if (removed.length + added.length > 20) lines.push('      …')
    return lines
}

export function compareSnapshot(packageDirectory: string): string[] {
    const current = collectDeclarations(packageDirectory)
    const snapshot = readSnapshot(join(packageDirectory, 'api'))
    const changes: string[] = []
    for (const [file, text] of current) {
        const recorded = snapshot.get(file)
        if (recorded === undefined) changes.push(`added: api/${file}`)
        else if (recorded !== text) changes.push(`changed: api/${file}\n${lineDiff(recorded, text).join('\n')}`)
    }
    for (const file of snapshot.keys()) {
        if (!current.has(file)) changes.push(`removed: api/${file}`)
    }
    if (changes.length > 0) {
        changes.push('The public API changed. If that is intended, run `pnpm api:update` and commit packages/mimar/api/ with the change.')
    }
    return changes
}

export function updateSnapshot(packageDirectory: string): number {
    const current = collectDeclarations(packageDirectory)
    const snapshotDirectory = join(packageDirectory, 'api')
    rmSync(snapshotDirectory, { recursive: true, force: true })
    for (const [file, text] of current) {
        const path = join(snapshotDirectory, file)
        mkdirSync(dirname(path), { recursive: true })
        writeFileSync(path, text)
    }
    writeFileSync(
        join(snapshotDirectory, 'README.md'),
        '# API snapshot\n\nThe declarations of every public entry of `mimar`, as emitted by `pnpm build`. Do not edit these files: run `pnpm api:update` after an intended change and commit the result with it. `pnpm check` fails when they differ from the build.\n',
    )
    return current.size
}

if (import.meta.main) {
    const packageDirectory = join(repositoryRoot(), 'packages', 'mimar')
    if (process.argv.includes('--update')) {
        const count = updateSnapshot(packageDirectory)
        console.log(`api-snapshot: wrote ${count} declaration files to packages/mimar/api/`)
    } else {
        report('api-snapshot', compareSnapshot(packageDirectory), 'the public API matches the snapshot')
    }
}
