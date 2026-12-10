// Checks that every public export of the package appears in at least one guide.
//
// The exports are read from the API snapshot (api/), entry by entry, in the order package.json's exports map lists the
// entries. A name counts as documented when a guide shows it in code, in a fenced block or an inline code span; the
// hidden setup of a sample does not count. So a change that adds an export adds it to a guide too: each guide's
// Reference section lists what its module exports.
//
// The docs checkout is found as tools/check-docs.ts finds it, and the check is skipped the same way without one.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, normalize } from 'node:path'
import { docsCheckout, readJson, report, repositoryRoot } from './lib.ts'

/** The files of the docs checkout that are not guides. */
const notGuides = new Set(['README.md', 'CONTRIBUTING.md'])

function declarationFile(from: string, specifier: string): string {
    return normalize(join(dirname(from), `${specifier.replace(/\.(js|ts)$/, '')}.d.ts`))
}

/** The names a declaration file exports, following `export * from` into the files it names. */
export function exportedNames(file: string, seen: Set<string> = new Set()): string[] {
    if (seen.has(file) || !existsSync(file)) return []
    seen.add(file)
    const text = readFileSync(file, 'utf8')
    const names: string[] = []
    for (const match of text.matchAll(/export\s*\{([^}]*)\}/g)) {
        for (const part of match[1]!.split(',')) {
            const name = part
                .trim()
                .replace(/^type\s+/, '')
                .split(/\s+as\s+/)
                .at(-1)!
                .trim()
            if (name) names.push(name)
        }
    }
    for (const match of text.matchAll(/export\s*\*\s*as\s+([\w$]+)\s+from/g)) names.push(match[1]!)
    for (const match of text.matchAll(/export\s*\*\s*from\s*['"]([^'"]+)['"]/g)) {
        names.push(...exportedNames(declarationFile(file, match[1]!), seen))
    }
    for (const match of text.matchAll(
        /^export\s+(?:declare\s+)?(?:abstract\s+)?(?:function|class|const|let|var|interface|type|namespace|enum)\s+([\w$]+)/gm,
    )) {
        names.push(match[1]!)
    }
    return [...new Set(names)].sort()
}

/** Each public entry (`mimarjs`, `mimarjs/cache`, …) and the names it exports, from the snapshot in api/. */
export function publicExports(root: string): Map<string, string[]> {
    const manifest = readJson<{ name: string; exports?: Record<string, string | Record<string, string>> }>(join(root, 'package.json'))
    const entries = new Map<string, string[]>()
    for (const [subpath, target] of Object.entries(manifest.exports ?? {})) {
        if (typeof target !== 'object' || !target.types) continue
        const snapshot = join(root, 'api', normalize(target.types).replace(/^dist[\\/]/, ''))
        entries.set(subpath === '.' ? manifest.name : `${manifest.name}/${subpath.slice(2)}`, exportedNames(snapshot))
    }
    return entries
}

/** Every identifier the guides show in code: fenced blocks and inline code spans, without HTML comments. */
export function documentedNames(docs: string): Set<string> {
    const names = new Set<string>()
    const guides = readdirSync(docs).filter((name) => name.endsWith('.md') && !notGuides.has(name))
    for (const guide of guides) {
        const text = readFileSync(join(docs, guide), 'utf8').replace(/<!--[\s\S]*?-->/g, '')
        const code: string[] = []
        const prose = text.replace(/^\s*(`{3,}|~{3,})[^\n]*\n([\s\S]*?)^\s*\1\s*$/gm, (_block, _fence, body: string) => {
            code.push(body)
            return ''
        })
        for (const match of prose.matchAll(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g)) code.push(match[2]!)
        for (const match of code.join('\n').matchAll(/[A-Za-z_$][\w$]*/g)) names.add(match[0])
    }
    return names
}

export interface CheckApiDocsResult {
    exports: number
    problems: string[]
}

export function checkApiDocs(root: string, docs: string): CheckApiDocsResult {
    const documented = documentedNames(docs)
    const problems: string[] = []
    let exports = 0
    for (const [entry, names] of publicExports(root)) {
        exports += names.length
        const missing = names.filter((name) => !documented.has(name))
        if (missing.length > 0) problems.push(`${entry}: ${missing.map((name) => `\`${name}\``).join(', ')}`)
    }
    if (problems.length > 0) {
        problems.push(
            "Each export above appears in no guide. Show it in the guide for its module, in that guide's Reference section at least.",
        )
    }
    return { exports, problems }
}

if (import.meta.main) {
    const root = repositoryRoot()
    const docs = docsCheckout(root)
    if (docs === null || !existsSync(docs)) {
        if (process.env.MIMAR_DOCS_PATH) {
            report('check-api-docs', [`MIMAR_DOCS_PATH is ${process.env.MIMAR_DOCS_PATH}, but there is no docs checkout there.`], '')
        } else {
            console.log(
                'check-api-docs: skipped, no docs checkout found (set MIMAR_DOCS_PATH, or clone mimarjs/docs next to this repository)',
            )
        }
    } else {
        const result = checkApiDocs(root, docs)
        report('check-api-docs', result.problems, `each of the ${result.exports} public exports appears in a guide in ${docs}`)
    }
}
