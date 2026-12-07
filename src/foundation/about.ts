// `mimar about`: what the application is made of, for people, and with --json for tools and agents. Providers add
// sections of their own with `app.about()`; `--only` keeps some sections.
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { defineCommand, flag } from '../console/index.ts'
import { DatabaseManager } from '../db/index.ts'
import { currentApplication } from '../scope/index.ts'
import { camel } from '../str/index.ts'
import { Tracer } from '../tracing/index.ts'
import { type Application, frameworkVersion } from './application.ts'
import { type Discovery, manifestFile } from './discovery.ts'
import { aboutReservedKeys } from './provider.ts'

type Value = string | number | boolean | null | readonly string[]

/** A section of labelled values: the environment, the drivers, or one a provider added. */
interface Section {
    readonly key: string
    readonly title: string
    readonly rows: [label: string, key: string, value: Value][]
}

/** What discovery lists, in the order about shows it; migrations come after features. */
const groups: readonly [kind: Discovery['kind'] | 'migration', key: string][] = [
    ['model', 'models'],
    ['job', 'jobs'],
    ['event', 'events'],
    ['listener', 'listeners'],
    ['command', 'commands'],
    ['workflow', 'workflows'],
    ['feature', 'features'],
    ['migration', 'migrations'],
    ['mail', 'mail'],
    ['notification', 'notifications'],
    ['schedule', 'schedule'],
    ['tick', 'ticks'],
    ['factory', 'factories'],
    ['seeder', 'seeders'],
]

/** The TypeScript the application has installed, or null. */
function typescriptVersion(basePath: string): string | null {
    try {
        const file = createRequire(join(basePath, 'package.json')).resolve('typescript/package.json')
        return (JSON.parse(readFileSync(file, 'utf8')) as { version: string }).version
    } catch {
        return null
    }
}

/**
 * Whether boot read the files of discovery from the manifest `mimar optimize` wrote: cached, not cached, or cached but
 * not read, because only a production boot reads it.
 */
function discoveryCache(application: Application): string {
    if (application.optimized) return 'cached'
    return existsSync(application.path(manifestFile)) ? 'cached, read only when APP_ENV=production' : 'not cached'
}

/** The driver of the default database connection, as the database manager reads it from the settings or the URL. */
function databaseDriver(application: Application): string {
    const settings = application.config.database
    try {
        return application.resolve(DatabaseManager).connection(settings.default).driver.name
    } catch {
        return settings.connections[settings.default]?.driver ?? settings.default
    }
}

/** Everything about reports: labelled sections, then the lists and counts, then the problems found at boot. */
async function collect(application: Application) {
    const settings = application.config
    const driverOf = (items: Readonly<Record<string, { readonly driver?: string | undefined }>>, name: string) =>
        items[name]?.driver ?? name
    const problems = application.startupProblems.map((problem) => problem.message)
    const sections: Section[] = [
        {
            key: 'environment',
            title: 'Environment',
            rows: [
                ['Application name', 'applicationName', settings.app.name],
                ['Mimar', 'mimar', frameworkVersion()],
                ['Node', 'node', process.version],
                ['TypeScript', 'typescript', typescriptVersion(application.basePath)],
                ['Environment', 'environment', settings.app.environment],
                ['Debug', 'debug', settings.app.debug],
                ['URL', 'url', settings.app.url],
                ['Maintenance', 'maintenance', existsSync(application.path('storage', 'framework', 'down'))],
                ['Time zone', 'timeZone', settings.app.timeZone],
                ['Locale', 'locale', settings.app.locale],
                ['Tracing', 'tracing', application.container.has(Tracer)],
            ],
        },
        {
            key: 'cache',
            title: 'Cache',
            rows: [['Discovery', 'discovery', discoveryCache(application)]],
        },
        {
            key: 'drivers',
            title: 'Drivers',
            rows: [
                ['Broadcasting', 'broadcasting', driverOf(settings.broadcasting.connections, settings.broadcasting.connection)],
                ['Cache', 'cache', settings.cache.store],
                ['Database', 'database', databaseDriver(application)],
                ['Features', 'features', settings.feature.store],
                ['Logs', 'logs', settings.log.channels],
                ['Mail', 'mail', settings.mail.mailers[settings.mail.mailer]?.transport ?? settings.mail.mailer],
                ['Queue', 'queue', driverOf(settings.queue.connections, settings.queue.default)],
                ['Session', 'session', settings.session.driver],
                ['Storage', 'storage', driverOf(settings.storage.disks, settings.storage.default)],
                ['Workflows', 'workflows', settings.workflow.store],
            ],
        },
    ]
    for (const added of application.aboutSections) {
        let values: Readonly<Record<string, Value>>
        try {
            values = typeof added.values === 'function' ? await added.values() : added.values
        } catch (error) {
            problems.push(`The "${added.section}" section of about failed: ${(error as Error).message}`)
            continue
        }
        const key = camel(added.section)
        const rows = Object.entries(values).map(([label, value]): Section['rows'][number] => [label, camel(label), value])
        const existing = sections.find((item) => item.key === key)
        if (existing) existing.rows.push(...rows)
        else sections.push({ key, title: added.section, rows })
    }
    const discovered: Record<string, { name: string; source: string }[]> = {}
    for (const [kind, key] of groups) {
        discovered[key] =
            kind === 'migration'
                ? application.migrations.map((migration) => ({ name: migration.name, source: migration.where }))
                : application.discovered.filter((item) => item.kind === kind).map(({ name, source }) => ({ name, source }))
    }
    return {
        sections,
        providers: application.providers.map((provider) => provider.name),
        services: application.container
            .describe()
            .filter((binding) => !binding.internal)
            .map(({ name, lifetime, built, provider }) => ({ name, lifetime, provider, built })),
        config: [...application.configFiles],
        discovered,
        routes: application.routes.list().length,
        commands: application.console.all().length,
        problems,
    }
}

/** `Feature flags`, `featureFlags` and `feature-flags` name the same section. */
function searchKey(text: string): string {
    return text.toLowerCase().replace(/[^a-z0-9]/g, '')
}

function shown(value: Value): string {
    if (value === null) return '—'
    if (typeof value === 'string') return value
    if (typeof value === 'boolean') return value ? 'yes' : 'no'
    if (typeof value === 'number') return String(value)
    return value.join(', ')
}

export const aboutCommand = defineCommand({
    name: 'about',
    description: 'Describe the application: versions, environment, drivers, providers, services, what was discovered.',
    flags: {
        json: flag.boolean('Write JSON, for tools and agents.'),
        only: flag.string('Only these sections, separated by commas: --only=environment,drivers.').optional(),
    },
    async run({ flags, io }) {
        const report = await collect(currentApplication('mimar about') as Application)
        const keys = [...report.sections.map((item) => item.key), ...aboutReservedKeys]
        const wanted = (flags.only ?? '')
            .split(',')
            .map((name) => name.trim())
            .filter((name) => name !== '')
        const unknown = wanted.filter((name) => !keys.some((key) => searchKey(key) === searchKey(name)))
        if (unknown.length > 0) {
            io.error(`About has no section "${unknown[0]}". Its sections are: ${keys.join(', ')}.`)
            return 1
        }
        const keep = (key: string) => wanted.length === 0 || wanted.some((name) => searchKey(name) === searchKey(key))

        if (flags.json) {
            const json: Record<string, unknown> = {}
            for (const item of report.sections) {
                if (keep(item.key)) json[item.key] = Object.fromEntries(item.rows.map(([, key, value]) => [key, value]))
            }
            for (const key of aboutReservedKeys) if (keep(key)) json[key] = report[key as keyof typeof report]
            io.json(json)
            return 0
        }

        const blocks: (() => void)[] = []
        for (const item of report.sections) {
            if (keep(item.key))
                blocks.push(() =>
                    io.table(
                        [item.title, ''],
                        item.rows.map(([label, , value]) => [label, shown(value)]),
                    ),
                )
        }
        if (keep('providers')) {
            blocks.push(() => io.table(['Provider'], report.providers.length > 0 ? report.providers.map((name) => [name]) : [['(none)']]))
        }
        if (keep('services')) {
            blocks.push(() =>
                io.table(
                    ['Service', 'Lifetime', 'Provider', 'Built'],
                    report.services.length > 0
                        ? report.services.map((service) => [service.name, service.lifetime, service.provider ?? '—', shown(service.built)])
                        : [['(none)', '', '', '']],
                ),
            )
        }
        if (keep('config')) {
            blocks.push(() => io.table(['Config file'], report.config.length > 0 ? report.config.map((file) => [file]) : [['(none)']]))
        }
        if (keep('discovered')) {
            const rows = Object.entries(report.discovered)
                .filter(([, items]) => items.length > 0)
                .map(([key, items]) => [key, String(items.length), items.map((item) => item.name).join(', ')])
            blocks.push(() => io.table(['Discovered', 'Count', 'Names'], rows.length > 0 ? rows : [['(nothing)', '', '']]))
        }
        const counts = [
            ...(keep('routes') ? [['Routes', String(report.routes)]] : []),
            ...(keep('commands') ? [['Commands', String(report.commands)]] : []),
        ]
        if (counts.length > 0) blocks.push(() => io.table(['Registered', ''], counts))
        if (keep('problems') && report.problems.length > 0) {
            blocks.push(() => {
                io.line('Problems that would stop the application from starting:')
                io.list(report.problems)
            })
        }
        blocks.forEach((block, index) => {
            if (index > 0) io.newLine()
            block()
        })
        return 0
    },
})
