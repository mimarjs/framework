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
    features?: string | false
    /** Migrations are only listed at boot, never imported by discovery: a migration's file is imported when it runs. */
    migrations?: string | false
    seeders?: string | false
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
})

/** One export found by discovery, with where it came from. */
export interface Discovered {
    readonly value: unknown
    /** `app/console/commands/publish-post.ts publishPost`, for messages and `mimar about`. */
    readonly source: string
}

function files(directory: string): string[] {
    if (!existsSync(directory)) return []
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

/** Imports every `.ts` file in `folder` (sorted by path, so the order is the same on every system) and lists its exports. */
export async function discover(basePath: string, folder: string): Promise<Discovered[]> {
    const found: Discovered[] = []
    for (const file of files(join(basePath, folder))) {
        const module = (await import(pathToFileURL(file).href)) as Record<string, unknown>
        const where = relative(basePath, file).split(sep).join('/')
        for (const [name, value] of Object.entries(module)) found.push({ value, source: `${where} ${name}` })
    }
    return found
}
