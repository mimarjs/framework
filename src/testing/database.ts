// The test database behind `refreshDatabase`. Once per process it prepares a database: on SQLite one in memory; on
// PostgreSQL and MySQL a numbered copy of the configured database (`mimar_test_1`, `mimar_test_2`, …), the lowest one
// no other running process holds (a server lock taken for as long as the process runs), created when missing. A copy
// is rebuilt when its stamp (a hash of the migration files and the schema dump) differs from the current one, and
// reused otherwise. Each test then runs in a transaction held on it and rolled back at the end.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { type Connection, DatabaseConnection, DatabaseManager, type HeldTransaction, type Pool, type Sql, sql } from '../db/index.ts'
import { MimarError } from '../errors/index.ts'
import type { Application } from '../foundation/index.ts'
import { createDatabase, isMissingDatabase, Migrator } from '../migrations/index.ts'
import { scopeSlot } from '../scope/index.ts'

/** Set while the harness reads or builds the test database, so that the test's query log leaves its statements out. */
export const harnessSlot = scopeSlot<true>('testing.database')

/** How many copies of one database the harness tries before giving up. */
const maxCopies = 64

/** A test's transaction on the test database. */
export interface TestDatabaseLease {
    /** `:memory:`, or the copy's name: `mimar_test_2`. */
    readonly database: string
    /** Whether the database was built (or rebuilt) for this test, rather than reused. */
    readonly built: boolean
    /** Rolls back everything the test wrote. */
    release(): Promise<void>
}

interface Prepared {
    readonly database: string
    readonly pool: Pool
    readonly stamp: string
    /** Whether the database was built, until the first test takes the news. */
    built: boolean
    /** Closes the pool and lets go of the copy. */
    close(): Promise<void>
}

/** The name of a numbered copy: `<database>_<n>` for a name that ends in `_test`, else `<database>_test_<n>`. */
export function testDatabaseName(database: string, copy: number): string {
    return database.endsWith('_test') ? `${database}_${copy}` : `${database}_test_${copy}`
}

function dumpPath(app: Application, connection: string): string {
    return app.path('database', 'schema', `${connection}-schema.sql`)
}

/** A hash of what builds the database: each migration's name and contents, and the schema dump. */
export function testDatabaseStamp(app: Application, connection: string): string {
    const hash = createHash('sha256')
    const sources = [...app.migrations].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const source of sources) hash.update(`${source.name}\0`).update(readFileSync(source.file)).update('\0')
    const dump = dumpPath(app, connection)
    if (existsSync(dump)) hash.update('dump\0').update(readFileSync(dump))
    return hash.digest('hex')
}

/** Runs the harness's own statements in a unit of work of the application, left out of its query log. */
function quietly<T>(app: Application, work: () => Promise<T>): Promise<T> {
    return app.scope(() => harnessSlot.with(true, work), 'test')
}

async function readStamp(app: Application, connection: DatabaseConnection): Promise<string | null> {
    try {
        const { rows } = await quietly(app, () => connection.run(sql`select stamp from mimar_test_database`))
        return rows.length === 1 ? String(rows[0]?.stamp) : null
    } catch {
        return null
    }
}

/** Drops every table, runs every migration (or loads the schema dump, then the migrations after it), then stamps it. */
async function build(app: Application, connection: DatabaseConnection, stamp: string): Promise<void> {
    const migrator = new Migrator({ connection, sources: app.migrations, clock: app.clock, dump: dumpPath(app, connection.name) })
    await quietly(app, async () => {
        await migrator.fresh()
        await connection.run(sql`create table mimar_test_database (stamp varchar(64) not null)`)
        await connection.run(sql`insert into mimar_test_database (stamp) values (${stamp})`)
    })
}

/**
 * Takes the stamp row inside the test's transaction. The rollback puts it back; a test that commits (MySQL commits
 * around schema changes) takes it away for good, which tells the next test to rebuild.
 */
async function claim(held: HeldTransaction): Promise<boolean> {
    const { affected } = await held.run(sql`delete from mimar_test_database`)
    return affected > 0
}

function lockKey(database: string): string {
    return createHash('sha256').update(`mimar:test-database:${database}`).digest().readBigInt64BE(0).toString()
}

/** MySQL's lock names are server-wide and at most 64 characters. */
function lockName(database: string): string {
    const name = `mimar:test-database:${database}`
    return name.length <= 64 ? name : `mimar:test-database:${createHash('sha256').update(name).digest('hex').slice(0, 40)}`
}

/**
 * Takes the lowest-numbered copy of the configured database no other process holds: a session lock on the server
 * (PostgreSQL's advisory lock, MySQL's `get_lock`) held until `release()`. Creates the copy when it does not exist.
 */
async function leaseCopy(configured: DatabaseConnection): Promise<{ database: string; pool: Pool; release(): Promise<void> }> {
    const { config, driver, grammar } = configured
    const pgsql = grammar.name === 'pgsql'
    const server = await driver.connect({ ...config, database: pgsql ? 'postgres' : '', poolMax: 1 })
    let session: Connection
    try {
        session = await server.acquire({ write: true })
    } catch (error) {
        await server.close()
        throw error
    }
    const release = async () => {
        session.release()
        await server.close()
    }
    const run = (query: Sql) => {
        const compiled = query.compile(grammar)
        return session.query(compiled.sql, compiled.bindings)
    }
    try {
        for (let copy = 1; copy <= maxCopies; copy++) {
            const database = testDatabaseName(config.database, copy)
            const { rows } = await run(
                pgsql
                    ? sql`select pg_try_advisory_lock(${lockKey(database)}::bigint) as locked`
                    : sql`select get_lock(${lockName(database)}, 0) as locked`,
            )
            const locked = rows[0]?.locked
            if (locked !== true && Number(locked) !== 1) continue
            const settings = { ...config, database }
            let pool = await driver.connect(settings)
            try {
                ;(await pool.acquire({ write: true })).release()
            } catch (error) {
                await pool.close()
                if (!isMissingDatabase(error)) throw error
                await createDatabase(new DatabaseConnection(config.name, settings, driver, false))
                pool = await driver.connect(settings)
            }
            return { database, pool, release }
        }
    } catch (error) {
        await release()
        throw error
    }
    await release()
    throw new MimarError(
        'E_TEST_DATABASE',
        `Every copy of the test database ${config.database} (${testDatabaseName(config.database, 1)} to ${testDatabaseName(config.database, maxCopies)}) is held by another running test process.`,
    )
}

/** The test databases of one test process: one for each database the tests' default connections name, made on first use. */
export class TestDatabases {
    readonly #prepared = new Map<string, Promise<Prepared>>()

    /**
     * Prepares the test database of `app`'s default connection (once per process), points the connection at it, and
     * opens the test's transaction there. `note` hears when the database is built.
     */
    async hold(app: Application, note: (message: string) => void = () => {}): Promise<TestDatabaseLease> {
        const manager = app.resolve(DatabaseManager)
        const name = manager.defaultName
        const { config } = manager.connection(name)
        const key = JSON.stringify([config.driver, config.host, config.port, config.database, config.username])
        let preparing = this.#prepared.get(key)
        if (preparing === undefined) {
            preparing = this.#prepare(app, manager, name, note)
            this.#prepared.set(key, preparing)
            preparing.catch(() => this.#prepared.delete(key))
        }
        const prepared = await preparing
        const connection = await manager.usePool(name, prepared.pool, { database: prepared.database })
        let built = prepared.built
        prepared.built = false
        let held = await connection.hold()
        if (!(await claim(held))) {
            await held.rollback()
            note(`Rebuilt the test database ${prepared.database}: a test before this one committed what it wrote.`)
            await build(app, connection, prepared.stamp)
            built = true
            held = await connection.hold()
            if (!(await claim(held))) {
                await held.rollback()
                throw new MimarError('E_TEST_DATABASE', `The test database ${prepared.database} lost its stamp as soon as it was built.`)
            }
        }
        return { database: prepared.database, built, release: () => held.rollback() }
    }

    async #prepare(app: Application, manager: DatabaseManager, name: string, note: (message: string) => void): Promise<Prepared> {
        const configured = manager.connection(name)
        const kind = configured.grammar.name
        let database: string
        let pool: Pool
        let release = async () => {}
        if (kind === 'sqlite') {
            database = ':memory:'
            pool = await configured.driver.connect({ ...configured.config, database })
        } else if (kind === 'pgsql' || kind === 'mysql' || kind === 'mariadb') {
            ;({ database, pool, release } = await leaseCopy(configured))
        } else {
            throw new MimarError(
                'E_TEST_DATABASE',
                `refreshDatabase works on sqlite, pgsql, mysql and mariadb connections. The connection "${name}" uses ${kind}.`,
            )
        }
        const close = async () => {
            await pool.close()
            await release()
        }
        try {
            const connection = await manager.usePool(name, pool, { database })
            const stamp = testDatabaseStamp(app, name)
            const current = await readStamp(app, connection)
            const built = current !== stamp
            if (built) {
                if (kind !== 'sqlite') {
                    note(
                        current === null
                            ? `Building the test database ${database}.`
                            : `Rebuilding the test database ${database}: the migrations changed since it was built.`,
                    )
                }
                await build(app, connection, stamp)
            }
            return { database, pool, stamp, built, close }
        } catch (error) {
            await close()
            throw error
        }
    }

    /** Closes every test database's pool and lets go of the copies. */
    async close(): Promise<void> {
        const prepared = [...this.#prepared.values()]
        this.#prepared.clear()
        for (const preparing of prepared) await (await preparing.catch(() => null))?.close()
    }
}
