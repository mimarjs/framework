// Discovery: the application's convention folders are walked at boot and every export carrying a known brand is
// collected. Importing a file registers nothing by itself; this is the only place definitions are gathered.
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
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

/** Imports every `.ts` file in `folder`, sorted by path so the order is the same on every system. */
export async function discoverModules(basePath: string, folder: string): Promise<DiscoveredModule[]> {
    const found: DiscoveredModule[] = []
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

/** Imports every `.ts` file in `folder` and lists its exports. */
export async function discover(basePath: string, folder: string): Promise<Discovered[]> {
    const found: Discovered[] = []
    for (const { file, exports } of await discoverModules(basePath, folder)) {
        for (const [name, value] of Object.entries(exports)) found.push({ value, source: `${file} ${name}` })
    }
    return found
}
