// What the database suites share: a database manager on the database under test, and units of work whose application
// resolves it (and a hasher and an encrypter, for model columns), so `schema`, `db` and models find the connection.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseConnectionConfig } from '../../config/index.ts'
import { Encrypter, generateKey } from '../../crypt/index.ts'
import { type DatabaseConnection, DatabaseManager, type DriverFactory, resolveConnection } from '../../db/index.ts'
import { Hasher } from '../../hash/index.ts'
import { openScope, type ScopeApplication } from '../../scope/index.ts'
import { TestClock } from '../../time/index.ts'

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
    /** The units of work's clock: `now()` reads it. */
    readonly clock: TestClock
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
    const clock = new TestClock()
    const hasher = new Hasher('low')
    const encrypter = Encrypter.fromConfig({ key: generateKey(), previousKeys: [] })
    const applicationOf = (database: DatabaseManager): ScopeApplication => ({
        environment: 'testing',
        clock,
        timeZone: 'UTC',
        resolve: <T>(key: unknown) => {
            if (key === DatabaseManager) return database as T
            if (key === Hasher) return hasher as T
            if (key === Encrypter) return encrypter as T
            throw new Error('The conformance suite resolves only the database manager, the hasher and the encrypter.')
        },
        report: (error) => void reported.push(error),
    })
    return {
        basePath,
        manager,
        connection: manager.connection(),
        clock,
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
