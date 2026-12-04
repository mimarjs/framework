// `migrate` on a server whose database does not exist yet offers to create it, as Laravel's does.
import { DatabaseConnection, DatabaseUnavailableError } from '../db/index.ts'

/** Whether a connection failed because its database does not exist (PostgreSQL 3D000, MySQL 1049). */
export function isMissingDatabase(error: unknown): boolean {
    if (!(error instanceof DatabaseUnavailableError)) return false
    const cause = error.cause as { code?: unknown; errno?: unknown } | undefined
    return cause?.code === '3D000' || cause?.code === 'ER_BAD_DB_ERROR' || cause?.errno === 1049
}

/** Creates the connection's database, connecting to the server without it (PostgreSQL: through `postgres`). */
export async function createDatabase(connection: DatabaseConnection): Promise<void> {
    const { config } = connection
    const pgsql = connection.grammar.name === 'pgsql'
    const server = new DatabaseConnection(
        `${connection.name} (server)`,
        { ...config, database: pgsql ? 'postgres' : '', poolMax: 1 },
        connection.driver,
        false,
    )
    const name = pgsql ? `"${config.database.replaceAll('"', '""')}"` : `\`${config.database.replaceAll('`', '``')}\``
    try {
        await server.run({ sql: `create database ${name}`, bindings: [] }, 'migrate')
    } finally {
        await server.close()
    }
}
