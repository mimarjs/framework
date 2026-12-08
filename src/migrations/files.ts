// Migration files. A migration's name is its file name without `.ts`, and names sort in the order migrations run. A
// published package ships its migrations compiled, as `.js` files, since Node strips no types inside node_modules; the
// declarations and source maps compiled beside them are skipped. At boot only the names are read, so a broken name
// stops the application before anything runs; a migration's module is imported only when it is about to run.
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { MimarError } from '../errors/index.ts'
import { isMigration, type Migration } from '../schema/index.ts'

/** `2026_12_10_093000_create_posts_table.ts`, or `.js` compiled in a package. */
export const migrationFileName = /^(\d{4})_(\d{2})_(\d{2})_(\d{6})_([a-z0-9_]+)\.(?:ts|js)$/

/** What a compiler writes beside a compiled migration: `….d.ts`, `….js.map`, `….d.ts.map`. */
const compiledBeside = /\.(?:d\.ts|map)$/

/** One migration file, found but not yet imported. */
export interface MigrationSource {
    /** The file name without `.ts` (or `.js`): what the migrations table records. */
    readonly name: string
    /** The absolute path of the file. */
    readonly file: string
    /** `database/migrations/…` for the application's own files, or the package directory it came from. */
    readonly where: string
    /** Whether it is one of the application's own migrations (`schema:dump --prune` deletes only those). */
    readonly own: boolean
    /** Imports the file and returns its migration. */
    load(): Promise<Migration>
}

export class InvalidMigrationError extends MimarError {
    constructor(message: string) {
        super('E_INVALID_MIGRATION', message)
    }
}

/** Imports a migration file and checks that its default export is a migration. */
async function load(file: string, where: string): Promise<Migration> {
    const module = (await import(pathToFileURL(file).href)) as Record<string, unknown>
    const migration = module.default
    if (!isMigration(migration)) {
        const named = Object.entries(module).find(([, value]) => isMigration(value))?.[0]
        throw new InvalidMigrationError(
            named !== undefined
                ? `${where} exports its migration as "${named}". A migration is the file's default export: export default defineMigration(async () => { … }).`
                : `${where} does not export a migration. Write it as: export default defineMigration(async () => { await schema.create(…) }).`,
        )
    }
    return migration
}

/**
 * The migration files of one directory, and the problems with its contents. Files starting with a dot are ignored
 * (`.gitkeep`), and so are declarations and source maps; anything else that is not a migration file is a problem, so a
 * mistyped name never goes unnoticed.
 */
export function readMigrationDirectory(
    directory: string,
    options: { basePath: string; own: boolean },
): { sources: MigrationSource[]; problems: string[] } {
    const sources: MigrationSource[] = []
    const problems: string[] = []
    if (!existsSync(directory)) return { sources, problems }
    const shown = (path: string) => {
        const inside = relative(options.basePath, path)
        return inside.startsWith('..') ? path : inside.split(sep).join('/')
    }
    for (const entry of readdirSync(directory).sort()) {
        if (entry.startsWith('.') || compiledBeside.test(entry)) continue
        const file = join(directory, entry)
        const where = shown(file)
        if (statSync(file).isDirectory()) {
            problems.push(`${where}/ is a folder inside the migrations folder. Migrations are files directly in ${shown(directory)}/.`)
            continue
        }
        const match = migrationFileName.exec(entry)
        if (match === null) {
            problems.push(
                `${where} is not named like a migration. Migration files are named YYYY_MM_DD_HHMMSS_snake_name.ts (2026_12_10_093000_create_posts_table.ts), or .js in a published package; create one with: npx mimar make:migration create_posts_table`,
            )
            continue
        }
        const [, year, month, day, time] = match
        if (!validDate(Number(year), Number(month), Number(day), time!)) {
            problems.push(`${where} starts with a date and time that do not exist (${year}-${month}-${day} ${time}).`)
            continue
        }
        sources.push(
            Object.freeze({ name: entry.replace(/\.(?:ts|js)$/, ''), file, where, own: options.own, load: () => load(file, where) }),
        )
    }
    return { sources, problems }
}

function validDate(year: number, month: number, day: number, time: string): boolean {
    const hours = Number(time.slice(0, 2))
    const minutes = Number(time.slice(2, 4))
    const seconds = Number(time.slice(4, 6))
    if (hours > 23 || minutes > 59 || seconds > 59 || month < 1 || month > 12 || day < 1) return false
    return day <= Temporal.PlainYearMonth.from({ year, month }).daysInMonth
}

/** Every migration of the application and its packages, in the order they run; duplicate names are problems. */
export function collectMigrations(directories: readonly { directory: string; own: boolean }[], basePath: string) {
    const byName = new Map<string, MigrationSource>()
    const problems: string[] = []
    for (const { directory, own } of directories) {
        const found = readMigrationDirectory(directory, { basePath, own })
        problems.push(...found.problems)
        for (const source of found.sources) {
            const earlier = byName.get(source.name)
            if (earlier !== undefined) {
                if (earlier.file !== source.file) {
                    problems.push(
                        `Two migrations are named "${source.name}":\n  ${earlier.where}\n  ${source.where}\nMigration names are unique: rename one (make:migration gives a new timestamp).`,
                    )
                }
                continue
            }
            byName.set(source.name, source)
        }
    }
    const sources = [...byName.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    return { sources, problems }
}
