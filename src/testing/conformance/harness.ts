// What the schema and migration suites share: a database manager on the database under test, and units of work whose
// application resolves it, so `schema` and `db` inside a migration find the connection.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseConnectionConfig } from '../../config/index.ts'
import { type DatabaseConnection, DatabaseManager, type DriverFactory, resolveConnection } from '../../db/index.ts'
import { openScope, type ScopeApplication } from '../../scope/index.ts'
import { systemClock } from '../../support/index.ts'

export interface ConformanceDatabase {
    /** Where the test database is: a URL or the separate fields. Every table in it may be dropped by the suite. */
    connection: DatabaseConnectionConfig
    /** The driver under test, when it is not the built-in one for the connection's driver name. */
    driver?: DriverFactory
}

export interface Harness {
    readonly basePath: string
    readonly manager: DatabaseManager
    readonly connection: DatabaseConnection
    /** Errors the units of work reported; the suites check it stays empty. */
    readonly reported: unknown[]
    /** A second manager on the same database, with pools of its own: another process, as far as locks go. */
    another(): DatabaseManager
    /** Runs `work` as one unit of work of an application whose database manager is `manager` (default: the harness's). */
    unit<T>(work: () => Promise<T>, manager?: DatabaseManager): Promise<T>
    close(): Promise<void>
}

export async function openHarness(options: ConformanceDatabase, prefix: string): Promise<Harness> {
    const basePath = await mkdtemp(join(tmpdir(), `mimar-${prefix}-`))
    const resolved = resolveConnection('conformance', options.connection, basePath)
    const managers: DatabaseManager[] = []
    const create = () => {
        const manager = new DatabaseManager({
            config: { default: 'conformance', connections: { conformance: options.connection } },
            basePath,
            ...(options.driver ? { drivers: new Map([[resolved.driver, options.driver]]) } : {}),
        })
        managers.push(manager)
        return manager
    }
    const manager = create()
    const reported: unknown[] = []
    const applicationOf = (database: DatabaseManager): ScopeApplication => ({
        clock: systemClock,
        timeZone: 'UTC',
        resolve: <T>(key: unknown) => {
            if (key === DatabaseManager) return database as T
            throw new Error('The conformance suite resolves only the database manager.')
        },
        report: (error) => void reported.push(error),
    })
    return {
        basePath,
        manager,
        connection: manager.connection(),
        reported,
        another: create,
        async unit<T>(work: () => Promise<T>, database: DatabaseManager = manager): Promise<T> {
            const handle = openScope(applicationOf(database), 'test')
            try {
                return await handle.run(work)
            } finally {
                await handle.finish()
            }
        },
        async close() {
            await Promise.all(managers.map((each) => each.close()))
            await rm(basePath, { recursive: true, force: true })
        },
    }
}
