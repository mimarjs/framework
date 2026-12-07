// The built-in commands of this version: list, help, serve, dev, test, about, route:list, types, model:show,
// model:check, env, key:generate, eval, docs, down, up, the database, cache and queue commands, the make: generators and
// install:api.
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { inspect } from 'node:util'
import { config } from '../config/index.ts'
import { arg, defineCommand, flag } from '../console/index.ts'
import { generateKey } from '../crypt/index.ts'
import { log } from '../log/index.ts'
import { compareModels, describeModel, displayName } from '../model/index.ts'
import { currentApplication } from '../scope/index.ts'
import { studly } from '../str/index.ts'
import { now } from '../time/index.ts'
import { workflowCommands } from '../workflow/index.ts'
import { type Application, frameworkVersion } from './application.ts'
import { cacheCommands } from './cache-commands.ts'
import { featureCommands } from './feature-commands.ts'
import { databaseCommands } from './database-commands.ts'
import { devCommand } from './dev.ts'
import { generators } from './generators.ts'
import { installApi } from './install-api.ts'
import { installReverb } from './install-reverb.ts'
import { queueCommands } from './queue-commands.ts'
import { reverbCommands } from './reverb-commands.ts'
import { scheduleCommands } from './schedule-commands.ts'
import { routeTypes, routeTypesCurrent, routeTypesPath, writeRouteTypes } from './route-types.ts'
import { testCommand } from './test-command.ts'

function app(): Application {
    return currentApplication('a built-in command') as Application
}

const list = defineCommand({
    name: 'list',
    description: 'List the commands.',
    run({ io }) {
        io.write(app().console.listing())
    },
})

const help = defineCommand({
    name: 'help',
    description: 'Show how to use a command.',
    args: { command: arg.string('The command.').optional() },
    run({ args, io }) {
        const kernel = app().console
        const command = args.command === undefined ? kernel.get('help') : kernel.get(args.command)
        if (command === undefined) {
            io.error(`The command "${args.command}" does not exist. Run "npx mimar list" to see every command.`)
            return 1
        }
        io.write(kernel.help(command))
    },
})

const serve = defineCommand({
    name: 'serve',
    longRunning: true,
    description: 'Serve the application over HTTP until stopped (Ctrl+C, or SIGTERM).',
    flags: {
        host: flag.string('The address to listen on (SERVER_HOST).').optional(),
        port: flag.number('The port to listen on (SERVER_PORT).').optional(),
    },
    async run({ flags, io }) {
        const application = app()
        await application.serve({
            signal: io.signal,
            ...(flags.host !== undefined ? { host: flags.host } : {}),
            ...(flags.port !== undefined ? { port: flags.port } : {}),
            onListening: (url) => io.line(`Mimar is serving ${application.config.app.name} at ${url} (Ctrl+C to stop)`),
        })
    },
})

const about = defineCommand({
    name: 'about',
    description: 'Describe the application: versions, environment, drivers, providers, services, routes.',
    flags: { json: flag.boolean('Write JSON, for tools and agents.') },
    run({ flags, io }) {
        const application = app()
        const settings = application.config
        const bindings = application.container.describe().filter((binding) => !binding.internal)
        const report = {
            framework: { name: 'mimarjs', version: frameworkVersion() },
            node: process.version,
            environment: {
                name: settings.app.environment,
                debug: settings.app.debug,
                url: settings.app.url,
                timeZone: settings.app.timeZone,
            },
            drivers: { log: settings.log.channels },
            providers: application.providers.map((provider) => provider.name),
            services: bindings.map((binding) => ({ name: binding.name, lifetime: binding.lifetime, built: binding.built })),
            discovered: application.discovered,
            routes: application.routes.list().length,
            commands: application.console.all().length,
            problems: application.startupProblems.map((problem) => problem.message),
        }
        if (flags.json) {
            io.json(report)
            return
        }
        io.table(
            ['Application', ''],
            [
                ['Mimar', report.framework.version],
                ['Node', report.node],
                ['Environment', report.environment.name],
                ['Debug', String(report.environment.debug)],
                ['URL', report.environment.url],
                ['Time zone', report.environment.timeZone],
                ['Log channels', report.drivers.log.join(', ')],
                ['Routes', String(report.routes)],
                ['Commands', String(report.commands)],
            ],
        )
        io.newLine()
        io.table(['Provider'], report.providers.length > 0 ? report.providers.map((name) => [name]) : [['(none)']])
        io.newLine()
        io.table(
            ['Service', 'Lifetime', 'Built'],
            report.services.length > 0
                ? report.services.map((service) => [service.name, service.lifetime, service.built ? 'yes' : 'no'])
                : [['(none)', '', '']],
        )
        if (report.discovered.length > 0) {
            io.newLine()
            io.line('Discovered:')
            io.list(report.discovered)
        }
        if (report.problems.length > 0) {
            io.newLine()
            io.line('Problems that would stop the application from starting:')
            io.list(report.problems)
        }
    },
})

const routeList = defineCommand({
    name: 'route:list',
    description: 'List the routes.',
    flags: {
        json: flag.boolean('Write JSON, for tools and agents.'),
        middleware: flag.boolean("Show each route's middleware."),
    },
    run({ flags, io }) {
        const rows = app().routes.list()
        if (flags.json) {
            io.json(rows)
            return
        }
        if (rows.length === 0) {
            io.line('There are no routes.')
            return
        }
        const headers = flags.middleware ? ['Method', 'Path', 'Handler', 'Middleware'] : ['Method', 'Path', 'Handler']
        io.table(
            headers,
            rows.map((row) => {
                const base = [row.methods.join('|'), row.path, row.handler]
                return flags.middleware ? [...base, [row.group ?? '', ...row.middleware].filter(Boolean).join(', ')] : base
            }),
        )
    },
})

const types = defineCommand({
    name: 'types',
    description: 'Write .mimar/routes.ts, the typed links browser code imports from app/generated/routes.',
    flags: {
        check: flag.boolean('Write nothing; fail when the file is missing or out of date (for CI).'),
        verbose: flag.boolean('List the routes left out, whose handlers are not exports of the handlers folder.'),
    },
    async run({ flags, io }) {
        const application = app()
        const { source, skipped } = await routeTypes(application)
        if (flags.verbose && skipped.length > 0) {
            io.line(`Left out, because their handlers are not exports of ${application.handlersFolder || 'the handlers folder'}:`)
            io.list(skipped.map((route) => `${route.method} ${route.path} → ${route.handler}`))
        }
        if (flags.check) {
            if (routeTypesCurrent(application, source)) {
                io.success(`${routeTypesPath} is up to date.`)
                return 0
            }
            io.error(`${routeTypesPath} is missing or out of date. Run npx mimar types.`)
            return 1
        }
        io.success(writeRouteTypes(application, source) ? `Wrote ${routeTypesPath}.` : `${routeTypesPath} is up to date.`)
        return 0
    },
})

const modelShow = defineCommand({
    name: 'model:show',
    description: 'Describe a model: its table, columns, relationships and hooks.',
    args: { model: arg.string('The model, by class or table: Post, blog-post, posts.') },
    flags: { json: flag.boolean('Write JSON, for tools and agents.') },
    run({ args, flags, io }) {
        const application = app()
        const models = application.models
        const model = models.find((candidate) => displayName(candidate) === studly(args.model) || candidate.table === args.model)
        if (model === undefined) {
            io.error(
                models.length === 0
                    ? 'This application has no models. Create one: npx mimar make:model Post'
                    : `No model is named "${args.model}". The models are: ${models.map(displayName).join(', ')}.`,
            )
            return 1
        }
        const description = { ...describeModel(model), file: application.modelSource(model) ?? null }
        if (flags.json) {
            io.json(description)
            return
        }
        io.table(
            [description.name, ''],
            [
                ['Table', description.table],
                ['Primary key', description.primaryKey],
                ['File', description.file ?? ''],
                ['Hooks', description.hooks.length === 0 ? 'none' : description.hooks.join(', ')],
            ],
        )
        io.newLine()
        io.table(
            ['Property', 'Column', 'Type', 'Modifiers'],
            description.columns.map((column) => [
                column.property,
                column.column,
                column.type,
                [
                    column.nullable && 'nullable',
                    column.default && 'default',
                    column.hidden && 'hidden',
                    column.generated !== null && `generated (${column.generated})`,
                ]
                    .filter(Boolean)
                    .join(', '),
            ]),
        )
        if (description.relations.length > 0) {
            io.newLine()
            io.table(
                ['Relationship', 'Kind', 'Model', 'Keys'],
                description.relations.map((relation) => [relation.name, relation.kind, relation.related, relation.keys]),
            )
        }
    },
})

const environment = defineCommand({
    name: 'env',
    description: 'Print the current environment (APP_ENV).',
    run({ io }) {
        io.line(app().environment)
    },
})

const keyGenerate = defineCommand({
    name: 'key:generate',
    description: 'Generate the application key (APP_KEY) and write it into .env.',
    flags: {
        show: flag.boolean('Print the key instead of writing it.'),
        force: flag.boolean('Replace an existing key without asking.'),
    },
    async run({ flags, io }) {
        const key = generateKey()
        if (flags.show) {
            io.line(key)
            return
        }
        const file = app().path('.env')
        const contents = existsSync(file) ? readFileSync(file, 'utf8') : ''
        const existing = /^APP_KEY=(.*)$/m.exec(contents)
        if (existing && existing[1]!.trim() !== '' && !flags.force) {
            const replace = await io.confirmInProduction('Replacing APP_KEY signs everyone out and makes encrypted values unreadable.')
            if (!replace) return 1
        }
        const updated = existing
            ? contents.replace(/^APP_KEY=.*$/m, `APP_KEY=${key}`)
            : `${contents}${contents === '' || contents.endsWith('\n') ? '' : '\n'}APP_KEY=${key}\n`
        writeFileSync(file, updated)
        io.success('The application key was written to .env.')
    },
})

const evaluate = defineCommand({
    name: 'eval',
    description: 'Evaluate one expression inside the application and print the result. Example: npx mimar eval "config().app.name"',
    args: {
        expression: arg.string(
            "The expression; it may use await, app, config, resolve, now, log and the application's files: (await import('app/models/user')).User.query().count().",
        ),
    },
    flags: { json: flag.boolean('Print the result as JSON.') },
    async run({ args, flags, io }) {
        const application = app()
        // A module in the application's folder, so import('app/…') resolves as it does in the application's own files.
        const file = application.path('.mimar', `eval-${process.pid}-${randomBytes(4).toString('hex')}.ts`)
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file, `export default async function (app, config, resolve, now, log) {\n    return (${args.expression})\n}\n`)
        let result: unknown
        try {
            const evaluate = ((await import(pathToFileURL(file).href)) as { default: (...values: unknown[]) => Promise<unknown> }).default
            result = await evaluate(application, config, (key: never) => application.resolve(key), now, log)
        } finally {
            rmSync(file, { force: true })
        }
        if (flags.json) io.json(result)
        else io.line(inspect(result, { depth: 6, colors: false }))
    },
})

/** Where this copy of the framework keeps its guides. */
export function docsDirectory(): string {
    return fileURLToPath(new URL('../../docs/', import.meta.url))
}

const docs = defineCommand({
    name: 'docs',
    description: 'Print the guides for the installed version: the index, or one guide by topic.',
    args: { topic: arg.string('A guide, such as routing or testing.').optional() },
    flags: { path: flag.boolean('Print the folder the guides are in.') },
    run({ args, flags, io }) {
        const directory = docsDirectory()
        if (flags.path) {
            io.line(directory)
            return
        }
        const file = join(directory, `${args.topic ?? 'documentation'}.md`)
        if (!existsSync(file)) {
            if (!existsSync(directory)) {
                io.error(
                    `The guides are not in this copy of mimarjs (${directory}). They are published with each release; in the framework repository run node tools/copy-docs.ts.`,
                )
                return 1
            }
            io.error(`There is no guide named "${args.topic}". Run "npx mimar docs" for the list.`)
            return 1
        }
        io.write(readFileSync(file, 'utf8'))
    },
})

const down = defineCommand({
    name: 'down',
    description: 'Put the application into maintenance mode: every request gets 503 until "npx mimar up".',
    flags: {
        secret: flag.string('A path segment that lets a browser in while the application is down (visit /<secret>).').optional(),
        'with-secret': flag.boolean('Generate the secret and print it.'),
        retry: flag.number('Seconds for the Retry-After header.').optional(),
    },
    run({ flags, io }) {
        const application = app()
        const file = application.path('storage', 'framework', 'down')
        const secret = flags['with-secret'] ? randomBytes(18).toString('base64url') : (flags.secret ?? null)
        if (secret !== null && !/^[\w-]+$/.test(secret)) {
            io.error('The secret may contain only letters, digits, - and _: it becomes a path, /<secret>.')
            return 1
        }
        mkdirSync(application.path('storage', 'framework'), { recursive: true })
        writeFileSync(file, `${JSON.stringify({ time: now().epochMilliseconds, secret, retry: flags.retry ?? null })}\n`)
        io.success('The application is now in maintenance mode.')
        if (secret !== null) io.line(`Visit ${new URL(`/${secret}`, application.config.app.url).href} to use it anyway.`)
    },
})

const up = defineCommand({
    name: 'up',
    description: 'Bring the application out of maintenance mode.',
    run({ io }) {
        const file = app().path('storage', 'framework', 'down')
        if (!existsSync(file)) {
            io.line('The application is not in maintenance mode.')
            return
        }
        rmSync(file, { force: true })
        io.success('The application is now live.')
    },
})

const modelCheck = defineCommand({
    name: 'model:check',
    description: "Compare each model's columns with its table: missing columns, nullability, types. Fails on a difference.",
    flags: { json: flag.boolean('Write JSON, for tools and agents.') },
    async run({ flags, io }) {
        const models = app().models
        const drift = await compareModels(models)
        if (flags.json) {
            io.json(drift)
            return drift.length === 0 ? 0 : 1
        }
        if (models.length === 0) {
            io.info('This application has no models.')
            return 0
        }
        if (drift.length === 0) {
            io.success(`${models.length === 1 ? 'The model matches its table' : `The ${models.length} models match their tables`}.`)
            return 0
        }
        for (const difference of drift) io.error(difference.message)
        io.line(
            `${drift.length} difference${drift.length === 1 ? '' : 's'} between the models and the database. The models are the source of the types: change the table in a migration, or the model.`,
        )
        return 1
    },
})

export const builtInCommands = Object.freeze([
    list,
    help,
    serve,
    devCommand,
    testCommand,
    about,
    routeList,
    types,
    modelShow,
    modelCheck,
    environment,
    keyGenerate,
    evaluate,
    docs,
    down,
    up,
    ...databaseCommands,
    ...cacheCommands,
    ...featureCommands,
    ...queueCommands,
    ...reverbCommands,
    ...scheduleCommands,
    ...workflowCommands,
    ...generators,
    installApi,
    installReverb,
])
