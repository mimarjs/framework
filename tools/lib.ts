// Small helpers shared by the repository checks. Node built-ins only.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'

export interface LayerConfig {
    layers: string[]
    /** `nested`: extra public subpaths inside a module (an optional part that should not load with its parent), subpath → folder. */
    modules: Record<string, { layer: number; subpath?: string; nested?: Record<string, string> }>
    sameLayer: { from: string; to: string; why: string }[]
    forbidden: { from: string; to: string; why: string }[]
    foundationImporters: string[]
    mutableStateAllowed: string[]
    /** Modules that browser code imports: they import other modules and packages with `import type` only. */
    browserSafe: string[]
}

/** The repository root: `--root <dir>` when given (the tools' own tests use it), else the parent of this folder. */
export function repositoryRoot(argv: readonly string[] = process.argv): string {
    const index = argv.indexOf('--root')
    if (index !== -1 && argv[index + 1]) return argv[index + 1]!
    return join(import.meta.dirname, '..')
}

/**
 * Finds the local checkout of a sibling repository (the docs or the application): the path in `variable` when it is
 * set, else the first of `candidates` (relative to the framework root) that exists. `null` when there is none.
 */
export function siblingCheckout(root: string, variable: string, candidates: readonly string[]): string | null {
    const configured = process.env[variable]
    if (configured) return resolve(root, configured)
    for (const candidate of candidates) {
        const path = resolve(root, candidate)
        if (existsSync(path)) return path
    }
    return null
}

/** Where the docs repository is checked out: `MIMAR_DOCS_PATH`, `../docs` or `../mimarjs/docs`. */
export function docsCheckout(root: string): string | null {
    return siblingCheckout(root, 'MIMAR_DOCS_PATH', ['../docs', '../mimarjs/docs'])
}

export function readJson<T>(path: string): T {
    return JSON.parse(readFileSync(path, 'utf8')) as T
}

export function readLayers(root: string): LayerConfig {
    return readJson<LayerConfig>(join(root, 'tools', 'layers.json'))
}

/** Every file under `directory` whose name passes `accept`, as sorted paths relative to `directory` with `/` separators. */
export function walk(directory: string, accept: (name: string) => boolean): string[] {
    const found: string[] = []
    const visit = (current: string) => {
        for (const entry of readdirSync(current)) {
            if (entry === 'node_modules' || entry.startsWith('.')) continue
            const path = join(current, entry)
            if (statSync(path).isDirectory()) visit(path)
            else if (accept(entry)) found.push(relative(directory, path).split(sep).join('/'))
        }
    }
    visit(directory)
    return found.sort()
}

/**
 * A guide without its HTML comments: the lines from one that starts `<!--` to the one that ends `-->`, outside code
 * blocks. A comment inside a code block is part of the sample and stays.
 */
export function withoutComments(markdown: string): string {
    const kept: string[] = []
    let fence: string | null = null
    let comment = false
    for (const line of markdown.split('\n')) {
        const trimmed = line.trim()
        if (comment) {
            if (trimmed.endsWith('-->')) comment = false
            continue
        }
        if (fence === null && trimmed.startsWith('<!--')) {
            comment = !trimmed.endsWith('-->')
            continue
        }
        const marker = /^(`{3,}|~{3,})/.exec(trimmed)?.[1]
        if (marker && fence === null) fence = marker
        else if (marker && trimmed === fence) fence = null
        kept.push(line)
    }
    return kept.join('\n')
}

/** Prints the problems and sets a failing exit code, or prints the success line. */
export function report(tool: string, problems: readonly string[], success: string): void {
    if (problems.length === 0) {
        console.log(`${tool}: ${success}`)
        return
    }
    console.error(`${tool}: ${problems.length} problem${problems.length === 1 ? '' : 's'}\n`)
    for (const problem of problems) console.error(`  ${problem}`)
    console.error('')
    process.exitCode = 1
}
