// defineInstallCommand: the command a package adds so that an application copies the package's page sources (Inertia
// pages, their components) into its own folders: `npx mimar billing:install`. Copying is right for pages, which are
// the application's UI to change; everything else a package brings stays in the package. Every file is checked before
// any is written, so a refusal leaves the application as it was.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type CommandDefinition, defineCommand, type Flag, flag } from '../console/index.ts'
import { MimarError } from '../errors/index.ts'
import { currentApplication } from '../scope/index.ts'
import { formatList, isHiddenPath } from '../support/index.ts'
import type { Application } from './application.ts'
import { generate, Refusal } from './generators.ts'

/** Files a package copies into the application. */
export interface InstallFiles {
    /** A file or a folder of the package: an absolute path, or a `file:` URL (`new URL('../pages', import.meta.url)`). */
    readonly from: string | URL
    /** Where it goes, relative to the application's root: `resources/js/pages/billing`. */
    readonly to: string
}

export interface InstallCommandDefinition {
    /** The command's name, the package's name and `install`: `billing:install`. */
    readonly name: string
    readonly description: string
    readonly files: readonly InstallFiles[]
    /** A line printed once the files are written: what to do next. */
    readonly next?: string
}

function invalid(name: unknown, message: string): MimarError {
    return new MimarError('E_INVALID_INSTALL_COMMAND', `defineInstallCommand(${JSON.stringify(name)}): ${message}`)
}

/** The files under `folder`, as paths relative to it written with `/`, without hidden ones (`.DS_Store`). */
function filesIn(folder: string): string[] {
    return readdirSync(folder, { recursive: true, encoding: 'utf8' })
        .map((path) => path.split(sep).join('/'))
        .filter((path) => !isHiddenPath(path) && statSync(join(folder, path)).isFile())
        .sort()
}

/**
 * Defines the command that copies a package's page sources into the application:
 *
 * ```ts
 * export const installBilling = defineInstallCommand({
 *     name: 'billing:install',
 *     description: 'Copy the billing pages into resources/js/pages/billing.',
 *     files: [{ from: new URL('../pages', import.meta.url), to: 'resources/js/pages/billing' }],
 * })
 * ```
 *
 * Add it in the package's provider with `app.add(installBilling)`. It refuses to replace a file unless given `--force`.
 */
export function defineInstallCommand(definition: InstallCommandDefinition): CommandDefinition<{}, { force: Flag<boolean> }> {
    const { name, description, files, next } = definition ?? ({} as InstallCommandDefinition)
    if (!Array.isArray(files) || files.length === 0) {
        throw invalid(
            name,
            "give the files to copy: files: [{ from: new URL('../pages', import.meta.url), to: 'resources/js/pages/billing' }].",
        )
    }
    const copies = files.map(({ from, to }) => {
        const source = from instanceof URL ? (from.protocol === 'file:' ? fileURLToPath(from) : null) : from
        if (typeof source !== 'string' || !isAbsolute(source)) {
            throw invalid(name, `copy from an absolute path or a file: URL made from import.meta.url, not ${JSON.stringify(String(from))}.`)
        }
        const target = typeof to === 'string' ? to.replace(/\/+$/, '') : ''
        if (
            target === '' ||
            target.startsWith('/') ||
            target.includes('\\') ||
            /^[A-Za-z]:/.test(target) ||
            target.split('/').includes('..')
        ) {
            throw invalid(name, `copy to a folder inside the application, such as resources/js/pages/billing, not ${JSON.stringify(to)}.`)
        }
        return { source, target }
    })
    return defineCommand({
        name,
        description,
        flags: { force: flag.boolean('Replace the files that already exist.') },
        run({ flags, io }) {
            return generate(io, () => {
                const application = currentApplication(name) as Application
                const writes: { source: string; target: string }[] = []
                for (const { source, target } of copies) {
                    if (!existsSync(source)) {
                        throw new Refusal(
                            `${name} copies ${source}, which the package does not have. Reinstall the package, or tell its author.`,
                        )
                    }
                    if (statSync(source).isDirectory()) {
                        for (const file of filesIn(source)) writes.push({ source: join(source, file), target: `${target}/${file}` })
                    } else writes.push({ source, target })
                }
                const existing = writes.map(({ target }) => target).filter((target) => existsSync(application.path(...target.split('/'))))
                if (existing.length > 0 && !flags.force) {
                    throw new Refusal(
                        `${name} has run here before: ${formatList(existing)} ${existing.length === 1 ? 'exists' : 'exist'}. Pass --force to replace ${existing.length === 1 ? 'it' : 'them'}.`,
                    )
                }
                for (const { source, target } of writes) {
                    const path = application.path(...target.split('/'))
                    const replaced = existsSync(path)
                    mkdirSync(dirname(path), { recursive: true })
                    writeFileSync(path, readFileSync(source))
                    io.line(`${replaced ? 'Replaced' : 'Created'} ${target}`)
                }
                if (next !== undefined) io.line(next)
            })
        },
    })
}
