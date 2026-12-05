// The database commands: db:show, db:wipe, db:seed, and the migration commands (migrate, migrate:status,
// migrate:fresh, schema:dump).
import { rm } from 'node:fs/promises'
import { relative, sep } from 'node:path'
import { arg, defineCommand, flag, type Io } from '../console/index.ts'
import { type DatabaseConnection, DatabaseManager, db, describeConnection } from '../db/index.ts'
import { runSeeder } from '../factory/index.ts'
import {
    createDatabase,
    dumpSchema,
    isMissingDatabase,
    type MigrateResult,
    MigrationFailedError,
    type MigrationObserver,
    type MigrationState,
    Migrator,
} from '../migrations/index.ts'
import { compareModels } from '../model/index.ts'
import { currentApplication } from '../scope/index.ts'
import type { Application } from './application.ts'

const show = defineCommand({
    name: 'db:show',
    description: 'Describe a database connection: driver, where it points, server version, pool.',
    flags: {
        connection: flag.string('The connection to describe. Default: the default connection.').optional(),
        json: flag.boolean('Write JSON, for tools and agents.'),
    },
    async run({ flags, io }) {
        const manager = currentApplication('db:show').resolve(DatabaseManager)
        const connection = manager.connection(flags.connection ?? manager.defaultName)
        const { config } = connection
        let version: string
        let reachable = true
        try {
            version = await connection.version()
        } catch (error) {
            reachable = false
            version = (error as Error).message
        }
        const pool = connection.opened ? (await connection.pool()).stats() : { open: 0, idle: 0, waiting: 0 }
        const report = {
            connection: connection.name,
            default: connection.name === manager.defaultName,
            driver: config.driver,
            ...(config.driver === 'sqlite'
                ? { database: config.database }
                : { host: config.host, port: config.port, database: config.database, username: config.username, ssl: config.ssl }),
            where: describeConnection(config),
            reachable,
            version,
            pool: { ...pool, max: config.poolMax },
            connections: manager.names(),
        }
        if (flags.json) {
            io.json(report)
            return reachable ? 0 : 1
        }
        const rows: string[][] = [
            ['Connection', `${report.connection}${report.default ? ' (default)' : ''}`],
            ['Driver', report.driver],
        ]
        if (config.driver === 'sqlite') rows.push(['Database', config.database])
        else {
            rows.push(['Host', config.host], ['Port', String(config.port)], ['Database', config.database])
            rows.push(['Username', config.username], ['TLS', config.ssl])
        }
        rows.push(['Version', reachable ? version : 'unreachable'])
        rows.push(['Pool', `${pool.open} open, ${pool.idle} idle, at most ${config.poolMax}`])
        rows.push(['Connections', report.connections.join(', ')])
        io.table(['Database', ''], rows)
        if (!reachable) {
            io.newLine()
            io.error(version)
            return 1
        }
    },
})

function application(command: string): Application {
    return currentApplication(command) as Application
}

/** A path inside the application, as the console shows it. */
function shown(app: Application, path: string): string {
    const inside = relative(app.basePath, path)
    return inside.startsWith('..') ? path : inside.split(sep).join('/')
}

/** Where `schema:dump` writes a connection's dump, and `migrate` loads it from. */
function dumpPath(app: Application, connection: DatabaseConnection): string {
    return app.path('database', 'schema', `${connection.name}-schema.sql`)
}

function migratorFor(command: string, name: string | undefined): { app: Application; migrator: Migrator } {
    const app = application(command)
    const manager = app.resolve(DatabaseManager)
    const connection = manager.connection(name ?? manager.defaultName)
    return { app, migrator: new Migrator({ connection, sources: app.migrations, clock: app.clock, dump: dumpPath(app, connection) }) }
}

function duration(ms: number): string {
    return ms < 1000 ? `${ms.toFixed(2)}ms` : `${(ms / 1000).toFixed(2)}s`
}

/** Prints a run as it goes: one line per migration, with how long it took. */
function printer(io: Io, app: Application): MigrationObserver {
    let header = false
    return {
        waiting: () => io.warn('Another process is running migrations. Waiting for it to finish…'),
        dumpLoading: (file) => io.info(`Loading the schema dump ${shown(app, file)}.`),
        dumpLoaded: (file, ms) =>
            io.line(`  ${shown(app, file)} ${'.'.repeat(Math.max(3, 70 - shown(app, file).length))} ${duration(ms)} DONE`),
        started: () => {
            if (header) return
            header = true
            io.info('Running migrations.')
        },
        finished: (name, ms) => io.line(`  ${name} ${'.'.repeat(Math.max(3, 70 - name.length))} ${duration(ms)} DONE`),
    }
}

/** Runs migrations, offering to create a missing database first; a failed migration is printed, with exit code 1. */
async function runMigrations(io: Io, migrator: Migrator, work: () => Promise<MigrateResult>): Promise<number> {
    let result: MigrateResult
    try {
        try {
            result = await work()
        } catch (error) {
            if (!isMissingDatabase(error)) throw error
            const { connection } = migrator
            io.warn(`The database "${connection.config.database}" does not exist on the "${connection.name}" connection.`)
            if (!(await io.confirm('Create it?', { default: true }))) return 1
            await createDatabase(connection)
            io.info(`Created the database "${connection.config.database}".`)
            result = await work()
        }
    } catch (error) {
        if (!(error instanceof MigrationFailedError)) throw error
        io.error(error.message)
        return 1
    }
    if (result.ran.length === 0) io.info('Nothing to migrate.')
    else io.success(`Ran ${result.ran.length} migration${result.ran.length === 1 ? '' : 's'} (batch ${result.batch}).`)
    if (result.outOfOrder.length > 0) {
        io.warn(
            `${result.outOfOrder.length === 1 ? 'This migration was' : 'These migrations were'} older than one that had already run, so ${result.outOfOrder.length === 1 ? 'it' : 'they'} ran out of order: ${result.outOfOrder.join(', ')}. Check that ${result.outOfOrder.length === 1 ? 'it does' : 'they do'} not depend on running before the later ones.`,
        )
    }
    return 0
}

/** In `local` and `testing`, after migrating the default connection: a warning for each model that differs from its table. */
async function warnDrift(io: Io, app: Application, connection: string | undefined): Promise<void> {
    if (app.environment !== 'local' && app.environment !== 'testing') return
    const manager = app.resolve(DatabaseManager)
    if (connection !== undefined && connection !== manager.defaultName) return
    if (app.models.length === 0) return
    for (const difference of await compareModels(app.models)) io.warn(difference.message)
}

const connectionFlag = () => flag.string('The connection to use. Default: the default connection.').optional()

/** Runs a seeder by name in one transaction, printing what ran. Returns the exit code. */
async function runSeederNamed(io: Io, app: Application, name: string, connection: string | undefined): Promise<number> {
    const seeder = app.seeders.find((each) => each.name === name)
    if (seeder === undefined) {
        const names = app.seeders.map((each) => each.name)
        io.error(
            `No seeder is named "${name}". ${names.length === 0 ? 'There are none in database/seeders/.' : `The seeders are: ${names.join(', ')}.`} Make one: npx mimar make:seeder ${name}`,
        )
        return 1
    }
    const started = performance.now()
    const manager = app.resolve(DatabaseManager)
    const ran = await db.usingConnection(connection ?? manager.defaultName, () => runSeeder(seeder))
    const ms = performance.now() - started
    for (const each of ran) io.line(`  ${each} ${'.'.repeat(Math.max(3, 70 - each.length))} DONE`)
    io.success(`Seeded the database with ${ran.length === 1 ? `the ${name} seeder` : `${ran.length} seeders`} in ${duration(ms)}.`)
    return 0
}

const migrate = defineCommand({
    name: 'migrate',
    description: 'Run the migrations that have not run yet. On an empty database, loads the schema dump first.',
    flags: {
        connection: connectionFlag(),
        force: flag.boolean('Run in production without asking.'),
    },
    async run({ flags, io }) {
        if (!(await io.confirmInProduction('This changes the database schema.'))) return 1
        const { app, migrator } = migratorFor('migrate', flags.connection)
        const code = await runMigrations(io, migrator, () => migrator.migrate(printer(io, app)))
        if (code === 0) await warnDrift(io, app, flags.connection)
        return code
    },
})

const fresh = defineCommand({
    name: 'migrate:fresh',
    description: 'Drop every table and view, then run every migration. For development databases.',
    flags: {
        connection: connectionFlag(),
        seed: flag.boolean('Then run the database seeder, as db:seed does.'),
        force: flag.boolean('Run in production without asking.'),
    },
    async run({ flags, io }) {
        if (!(await io.confirmInProduction('This drops every table of the database.'))) return 1
        const { app, migrator } = migratorFor('migrate:fresh', flags.connection)
        const code = await runMigrations(io, migrator, () => migrator.fresh(printer(io, app)))
        if (code !== 0) return code
        await warnDrift(io, app, flags.connection)
        return flags.seed ? runSeederNamed(io, app, 'database', flags.connection) : 0
    },
})

const seedCommand = defineCommand({
    name: 'db:seed',
    description: 'Seed the database: run the database seeder from database/seeders/, or the one named, in one transaction.',
    args: { name: arg.string('The seeder. Default: database.').optional() },
    flags: {
        connection: connectionFlag(),
        force: flag.boolean('Run in production without asking.'),
    },
    async run({ args, flags, io }) {
        if (!(await io.confirmInProduction('This writes rows to the database.'))) return 1
        return runSeederNamed(io, application('db:seed'), args.name ?? 'database', flags.connection)
    },
})

const stateLabels: Readonly<Record<MigrationState, string>> = {
    ran: 'Ran',
    pending: 'Pending',
    'out of order': 'Pending, out of order',
    missing: 'Ran, file missing',
}

const status = defineCommand({
    name: 'migrate:status',
    description: 'List the migrations: which ran (and in which batch), which are pending, and which are out of order or missing.',
    flags: {
        connection: connectionFlag(),
        pending: flag.boolean('List only the migrations that have not run, and exit with code 1 when there are any.'),
        json: flag.boolean('Write JSON, for tools and agents.'),
    },
    async run({ flags, io }) {
        const { migrator } = migratorFor('migrate:status', flags.connection)
        const exists = await migrator.repositoryExists()
        const all = await migrator.status()
        const waiting = all.filter((entry) => entry.state === 'pending' || entry.state === 'out of order')
        const listed = flags.pending ? waiting : all
        const code = flags.pending && waiting.length > 0 ? 1 : 0
        if (flags.json) {
            io.json({
                connection: migrator.connection.name,
                table: exists,
                migrations: listed.map((entry) => ({ ...entry, ranAt: entry.ranAt?.toString() ?? null })),
            })
            return code
        }
        if (!exists) io.info(`The ${migrator.table} table does not exist yet: no migration has run on "${migrator.connection.name}".`)
        if (listed.length === 0) {
            io.info(flags.pending ? 'Nothing to migrate.' : 'There are no migrations.')
            return code
        }
        io.table(
            ['Migration', 'Batch', 'Status'],
            listed.map((entry) => [entry.name, entry.batch ?? '', stateLabels[entry.state]]),
        )
        return code
    },
})

const wipe = defineCommand({
    name: 'db:wipe',
    description: "Drop every table and view of a connection's database.",
    flags: {
        connection: connectionFlag(),
        force: flag.boolean('Run in production without asking.'),
    },
    async run({ flags, io }) {
        if (!(await io.confirmInProduction('This drops every table of the database.'))) return 1
        const { migrator } = migratorFor('db:wipe', flags.connection)
        await migrator.wipe()
        io.success(`Dropped every table and view of "${migrator.connection.name}".`)
    },
})

const dump = defineCommand({
    name: 'schema:dump',
    description: 'Write the database schema, and the list of migrations that ran, to database/schema/<connection>-schema.sql.',
    flags: {
        connection: connectionFlag(),
        prune: flag.boolean("Delete the application's migration files the dump covers."),
    },
    async run({ flags, io }) {
        const { app, migrator } = migratorFor('schema:dump', flags.connection)
        const { connection } = migrator
        if (!(await migrator.repositoryExists())) {
            io.error(
                `The ${migrator.table} table does not exist on "${connection.name}", so there is nothing to dump. Run npx mimar migrate first.`,
            )
            return 1
        }
        const file = dumpPath(app, connection)
        await dumpSchema(connection, file, { table: migrator.table, signal: io.signal })
        io.success(`Dumped the schema of "${connection.name}" to ${shown(app, file)}.`)
        if (flags.prune) {
            const ran = new Set((await migrator.records()).map((record) => record.name))
            const covered = migrator.sources.filter((source) => source.own && ran.has(source.name))
            for (const source of covered) await rm(source.file)
            io.info(
                covered.length === 0
                    ? 'No migration file to prune.'
                    : `Deleted ${covered.length} migration file${covered.length === 1 ? '' : 's'} the dump covers.`,
            )
        }
    },
})

export const databaseCommands = Object.freeze([show, wipe, seedCommand, migrate, fresh, status, dump])
