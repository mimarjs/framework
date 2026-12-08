// Audits what an application installs with the framework: its runtime dependencies and every optional peer, at the
// ranges package.json allows. npm resolves them into a lockfile in a temporary folder (nothing is downloaded or run),
// then `npm audit` checks that tree against the advisory database. The framework's own development tools are not
// part of it: an application never installs them. CI runs it on each pull request and on main.
//
//   node tools/audit.ts     exits 1 when an advisory of moderate severity or higher affects the tree
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readJson, repositoryRoot } from './lib.ts'

interface Manifest {
    dependencies?: Record<string, string>
    peerDependencies?: Record<string, string>
}

/** The packages an application can install with the framework, and the ranges the framework allows. */
export function auditedPackages(root: string): Record<string, string> {
    const manifest = readJson<Manifest>(join(root, 'package.json'))
    return { ...manifest.dependencies, ...manifest.peerDependencies }
}

function npm(args: readonly string[], cwd: string) {
    // npm is a .cmd file on Windows, which only a shell runs.
    return spawnSync('npm', args, { cwd, encoding: 'utf8', shell: process.platform === 'win32' })
}

if (import.meta.main) {
    const packages = auditedPackages(repositoryRoot())
    const folder = mkdtempSync(join(tmpdir(), 'mimar-audit-'))
    let status: number
    try {
        writeFileSync(join(folder, 'package.json'), `${JSON.stringify({ private: true, dependencies: packages }, null, 2)}\n`)
        const lock = npm(['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund'], folder)
        if (lock.status === 0) {
            const audit = npm(['audit', '--audit-level=moderate'], folder)
            process.stdout.write(audit.stdout)
            process.stderr.write(audit.stderr)
            console.log(`audit: ${Object.keys(packages).join(', ')} and what they depend on`)
            status = audit.status ?? 1
        } else {
            console.error(`audit: npm could not resolve the packages:\n${lock.stderr}`)
            status = 1
        }
    } finally {
        rmSync(folder, { recursive: true, force: true })
    }
    process.exit(status)
}
