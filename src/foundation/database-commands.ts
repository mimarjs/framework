// The database commands of this version: db:show. The migration and seeding commands arrive with them.
import { defineCommand, flag } from '../console/index.ts'
import { DatabaseManager, describeConnection } from '../db/index.ts'
import { currentApplication } from '../scope/index.ts'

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

export const databaseCommands = Object.freeze([show])
