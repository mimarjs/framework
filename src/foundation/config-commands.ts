// `mimar config:show <section>` prints a section's values as config() reads them, with the variable each comes from,
// secrets hidden. `mimar config:publish <section>` writes config/<section>.ts, a change to a framework section that
// lists its settings and changes nothing until it is edited.
import { existsSync } from 'node:fs'
import {
    ConfigRepository,
    formatDuration,
    publishedConfig,
    type SectionDescription,
    sectionDescription,
    sectionDescriptions,
    settingEntries,
    settingVariables,
} from '../config/index.ts'
import { arg, defineCommand, flag } from '../console/index.ts'
import { currentApplication } from '../scope/index.ts'
import { formatList } from '../support/index.ts'
import type { Application } from './application.ts'
import { generate, Refusal, write } from './generators.ts'

function app(): Application {
    return currentApplication('a config: command') as Application
}

/** Laravel's names for the sections Mimar names otherwise. */
const laravelNames: Readonly<Record<string, string>> = Object.freeze({ filesystems: 'storage', logging: 'log', hashing: 'hash' })

/** What the error for an unknown section adds when the name is Laravel's. */
function laravelHint(name: string): string {
    const ours = Object.hasOwn(laravelNames, name) ? laravelNames[name] : undefined
    return ours === undefined ? '' : ` Laravel's ${name} section is ${ours} in Mimar.`
}

/** The framework's sections, in alphabetical order, for messages. */
function frameworkNames(): string[] {
    return sectionDescriptions.map((section) => section.name).sort()
}

/** The name `config:show` knows a section of the config folder by: its export's, or its file's for a default export. */
function ownName(entry: { name: string; file: string }): string {
    if (entry.name !== 'default') return entry.name
    const base = entry.file.slice(entry.file.lastIndexOf('/') + 1)
    return base.replace(/\.[cm]?[jt]s$/, '')
}

/** A setting whose name says it holds a secret. */
const secretName = /key|secret|password|token|credential|private|signature|authorization/i
const hidden = '[hidden]'

/** A URL with its credentials hidden: the password, or a user name standing alone (a DSN's key), and secret query values. */
function hideInUrl(text: string): string {
    if (!text.includes('://') || !URL.canParse(text)) return text
    const url = new URL(text)
    let changed = false
    if (url.password !== '') {
        url.password = '****'
        changed = true
    } else if (url.username !== '') {
        url.username = '****'
        changed = true
    }
    for (const name of [...url.searchParams.keys()]) {
        if (secretName.test(name) || name.toLowerCase() === 'sig') {
            url.searchParams.set(name, '****')
            changed = true
        }
    }
    return changed ? url.href : text
}

/** Whether a value holds something: an empty or missing secret is shown, so that it can be seen to be unset. */
function isSet(value: unknown): boolean {
    if (value === null || value === undefined || value === '') return false
    if (Array.isArray(value)) return value.length > 0
    if (typeof value === 'object' && !(value instanceof Temporal.Duration)) return Object.keys(value).length > 0
    return true
}

/** A copy of `value` with secrets hidden: values named like secrets, every header's value, and credentials in URLs. */
function hideSecrets(value: unknown, key = ''): unknown {
    if (secretName.test(key) && isSet(value)) return hidden
    if (typeof value === 'string') return hideInUrl(value)
    if (Array.isArray(value)) return value.map((item) => hideSecrets(item))
    if (value !== null && typeof value === 'object' && !(value instanceof Temporal.Duration)) {
        const copy: Record<string, unknown> = {}
        for (const [name, inner] of Object.entries(value)) {
            copy[name] = key === 'headers' && isSet(inner) ? hidden : hideSecrets(inner, name)
        }
        return copy
    }
    return value
}

/** A value as the text table writes it. */
function shown(value: unknown): string {
    if (value === undefined) return 'undefined'
    if (value === null) return 'null'
    if (value === '') return "''"
    if (value instanceof Temporal.Duration) return formatDuration(value)
    if (typeof value === 'object') return JSON.stringify(value)
    return String(value)
}

/** One source of a section's values: the framework's, or a file in the config folder. */
interface Block {
    readonly section: string
    readonly source: string
    readonly values: unknown
    /** Each setting's variables, for a framework section. */
    readonly variables?: Record<string, string[]>
}

const configShow = defineCommand({
    name: 'config:show',
    description: "Print a configuration section's values as config() reads them, with the variable each comes from. Secrets are hidden.",
    args: { section: arg.string('A framework section, such as database, or a section a file in config/ exports, such as services.') },
    flags: { json: flag.boolean('Write JSON, for tools and agents: one entry per source of the section.') },
    run({ args, flags, io }) {
        const application = app()
        const repository = application.resolve(ConfigRepository)
        const blocks: Block[] = []
        const described = sectionDescription(args.section)
        if (described !== undefined) {
            const variables: Record<string, string[]> = {}
            for (const row of described.settings) {
                const names = settingVariables(row)
                if (names.length > 0) variables[row[0]] = names
            }
            blocks.push({
                section: described.name,
                source: 'framework',
                values: hideSecrets(application.config[described.name]),
                variables,
            })
        }
        for (const entry of application.configSections) {
            if (ownName(entry) !== args.section) continue
            blocks.push({ section: args.section, source: entry.file, values: hideSecrets(repository.section(entry.section)) })
        }
        if (blocks.length === 0) {
            const own = [...new Set(application.configSections.map(ownName))].sort()
            io.error(
                `There is no configuration section "${args.section}".${laravelHint(args.section)} The framework's sections are ${formatList(frameworkNames(), 30)}` +
                    (own.length > 0 ? `; the application's are ${formatList(own)}.` : '.'),
            )
            return 1
        }
        if (flags.json) {
            io.json(blocks)
            return 0
        }
        blocks.forEach((block, index) => {
            if (index > 0) io.newLine()
            const entries = settingEntries(block.values, block.source === 'framework' ? described?.settings : undefined).filter(
                ([path]) => path !== '',
            )
            if (block.variables === undefined) {
                const rows = entries.map(([path, value]) => [path, shown(value)])
                io.table([`${block.section} (${block.source})`, 'Value'], rows.length > 0 ? rows : [['(no settings)', '']])
            } else {
                const variables = block.variables
                io.table(
                    [block.section, 'Value', 'Variable'],
                    entries.map(([path, value]) => [path, shown(value), (variables[path] ?? []).join(', ')]),
                )
            }
        })
        return 0
    },
})

const configPublish = defineCommand({
    name: 'config:publish',
    description:
        'Write config/<section>.ts: a change to a framework section that lists its settings, their variables and defaults, and changes nothing until it is edited.',
    args: { section: arg.string('The framework section, such as database.').optional() },
    flags: {
        all: flag.boolean('Publish every framework section. A file that exists is kept unless --force is given.'),
        force: flag.boolean('Replace a file that exists.'),
    },
    run({ args, flags, io }) {
        const application = app()
        const folder = application.configFolder
        if (folder === false) {
            io.error(
                'This application does not read a config folder (its discovery of config files is off), so a published file would change nothing.',
            )
            return 1
        }
        if ((args.section === undefined) === !flags.all) {
            io.error(`Name one section, or pass --all for every one. The sections are ${formatList(frameworkNames(), 30)}.`)
            return 1
        }
        let sections: readonly SectionDescription[] = sectionDescriptions
        if (!flags.all) {
            const one = sectionDescription(args.section!)
            if (one === undefined) {
                io.error(
                    `There is no framework section "${args.section}".${laravelHint(args.section!)} The sections are ${formatList(frameworkNames(), 30)}.`,
                )
                return 1
            }
            sections = [one]
        }
        return generate(io, () => {
            for (const one of sections) {
                const relative = `${folder.replace(/\/+$/, '')}/${one.name}.ts`
                const existed = existsSync(application.path(...relative.split('/')))
                try {
                    write(relative, publishedConfig(one), flags.force)
                } catch (error) {
                    if (!(error instanceof Refusal) || !flags.all) throw error
                    io.line(`Kept ${relative}, which exists. Pass --force to replace it.`)
                    continue
                }
                io.line(`${existed ? 'Replaced' : 'Created'} ${relative}`)
            }
        })
    },
})

export const configCommands = Object.freeze([configShow, configPublish])
