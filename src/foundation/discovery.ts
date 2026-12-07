// Discovery: the application's convention folders are walked at boot and every export carrying a known brand is
// collected. Importing a file registers nothing by itself; this is the only place definitions are gathered.
// `mimar optimize` writes the files found into a manifest, which a production boot reads instead of walking the folders.
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

/** The folders discovery walks, relative to the application root. */
export interface DiscoveryOptions {
    config?: string | false
    models?: string | false
    jobs?: string | false
    events?: string | false
    listeners?: string | false
    commands?: string | false
    workflows?: string | false
    /** Feature flags: checked for duplicate names, and kept by `feature:purge --except-defined`. */
    features?: string | false
    /** Migrations are only listed at boot, never imported by discovery: a migration's file is imported when it runs. */
    migrations?: string | false
    seeders?: string | false
    factories?: string | false
    /** Handler files: checked at boot for inputs that do not say who may send them. */
    handlers?: string | false
    /** Shared inputs: checked at boot like the handlers. */
    inputs?: string | false
    /** Mailables: named by their export in messages, and checked for duplicate names. */
    mail?: string | false
    /** Notifications: named by their export when they have no name, and checked for duplicate names. */
    notifications?: string | false
    /** The schedule: a file, not a folder. */
    schedule?: string | false
}

export const defaultDiscovery: Readonly<Required<DiscoveryOptions>> = Object.freeze({
    config: 'config',
    models: 'app/models',
    jobs: 'app/jobs',
    events: 'app/events',
    listeners: 'app/listeners',
    commands: 'app/console/commands',
    workflows: 'app/workflows',
    features: 'app/features',
    migrations: 'database/migrations',
    seeders: 'database/seeders',
    factories: 'database/factories',
    handlers: 'app/http/handlers',
    inputs: 'app/http/inputs',
    mail: 'app/mail',
    notifications: 'app/notifications',
    schedule: 'app/console/schedule.ts',
})

/** One export found by discovery, with where it came from. */
export interface Discovered {
    readonly value: unknown
    /** `app/console/commands/publish-post.ts publishPost`, for messages and `mimar about`. */
    readonly source: string
}

function files(directory: string): string[] {
    if (!existsSync(directory)) return []
    if (statSync(directory).isFile()) return [directory]
    const found: string[] = []
    const visit = (current: string) => {
        for (const entry of readdirSync(current).sort()) {
            if (entry.startsWith('.') || entry === 'node_modules') continue
            const path = join(current, entry)
            if (statSync(path).isDirectory()) visit(path)
            else if (/\.ts$/.test(entry) && !/\.(test|test-d|d)\.ts$/.test(entry)) found.push(path)
        }
    }
    visit(directory)
    return found
}

/** One imported file: where it is, and its exports by name. */
export interface DiscoveredModule {
    /** `app/models/post.ts`. */
    readonly file: string
    readonly exports: Readonly<Record<string, unknown>>
}

/** The manifest `mimar optimize` writes, relative to the application root. */
export const manifestFile = 'bootstrap/cache/manifest.ts'

/** The manifest's format; a manifest of another format is written again by `mimar optimize`. */
export const manifestVersion = 1

/**
 * What `mimar optimize` writes: for each discovery folder, its files in the order discovery imports them, each with an
 * import of a fixed path, so the folders need not be walked and a bundler can follow every import.
 */
export interface DiscoveryManifest {
    readonly version: number
    readonly folders: Readonly<Record<string, readonly (readonly [file: string, load: () => Promise<unknown>])[]>>
}

export function isDiscoveryManifest(value: unknown): value is DiscoveryManifest {
    if (typeof value !== 'object' || value === null) return false
    const { version, folders } = value as Partial<DiscoveryManifest>
    return typeof version === 'number' && typeof folders === 'object' && folders !== null
}

/** The files of each folder, relative to the application root, as discovery would import them. */
export function manifestEntries(basePath: string, folders: readonly string[]): Map<string, string[]> {
    const entries = new Map<string, string[]>()
    for (const folder of folders) {
        if (entries.has(folder)) continue
        entries.set(
            folder,
            files(join(basePath, folder)).map((file) => relative(basePath, file).split(sep).join('/')),
        )
    }
    return entries
}

/** Writes the manifest of these folders into the application and gives the number of files it lists. */
export function writeManifest(basePath: string, folders: readonly string[]): number {
    const entries = manifestEntries(basePath, folders)
    const lines = [
        '// Written by `mimar optimize`. A production boot (APP_ENV=production) imports what discovery found from here instead',
        '// of walking the folders, so a file added since is not seen: run `mimar optimize` on every release, and',
        '// `mimar optimize:clear` to remove this file.',
        'export default {',
        `    version: ${manifestVersion},`,
        '    folders: {',
    ]
    let count = 0
    for (const [folder, list] of entries) {
        lines.push(`        ${JSON.stringify(folder)}: [`)
        for (const file of list) {
            lines.push(`            [${JSON.stringify(file)}, () => import(${JSON.stringify(`../../${file}`)})],`)
            count++
        }
        lines.push('        ],')
    }
    lines.push('    },', '}', '')
    const path = join(basePath, manifestFile)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, lines.join('\n'))
    return count
}

/** Removes the manifest; true when there was one. */
export function removeManifest(basePath: string): boolean {
    const path = join(basePath, manifestFile)
    if (!existsSync(path)) return false
    rmSync(path)
    return true
}

/**
 * Imports every `.ts` file in `folder`, sorted by path so the order is the same on every system; with a manifest that
 * lists the folder, the files it lists.
 */
export async function discoverModules(
    basePath: string,
    folder: string,
    manifest: DiscoveryManifest | null = null,
): Promise<DiscoveredModule[]> {
    const found: DiscoveredModule[] = []
    const listed = manifest?.folders[folder]
    if (listed !== undefined) {
        for (const [file, load] of listed) {
            let exports: Record<string, unknown>
            try {
                exports = (await load()) as Record<string, unknown>
            } catch (error) {
                throw new Error(
                    `${file}, listed in ${manifestFile}, could not be imported: ${(error as Error).message}. Run \`mimar optimize\` again after adding, moving or deleting a file.`,
                )
            }
            found.push({ file, exports })
        }
        return found
    }
    for (const file of files(join(basePath, folder))) {
        const exports = (await import(pathToFileURL(file).href)) as Record<string, unknown>
        found.push({ file: relative(basePath, file).split(sep).join('/'), exports })
    }
    return found
}

/** What discovery found, for `mimar about`: a definition's kind, its name, and where it was found. */
export interface Discovery {
    readonly kind:
        | 'command'
        | 'event'
        | 'factory'
        | 'feature'
        | 'job'
        | 'listener'
        | 'mail'
        | 'model'
        | 'notification'
        | 'schedule'
        | 'seeder'
        | 'tick'
        | 'workflow'
    /** The definition's name; a listener's is its event's, a scheduled task's its description. */
    readonly name: string
    /** The file and export it was found in (`app/jobs/fulfil.ts fulfil`), or `app.add()`. */
    readonly source: string
}

/** Imports every `.ts` file in `folder` (or the files the manifest lists for it) and lists its exports. */
export async function discover(basePath: string, folder: string, manifest: DiscoveryManifest | null = null): Promise<Discovered[]> {
    const found: Discovered[] = []
    for (const { file, exports } of await discoverModules(basePath, folder, manifest)) {
        for (const [name, value] of Object.entries(exports)) found.push({ value, source: `${file} ${name}` })
    }
    return found
}
