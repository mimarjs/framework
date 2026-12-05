// The migration runner. Migrations run forward only, in name order, once each, under a lock that one runner at a time
// holds, so two deploys started together never run a migration twice. What a failure leaves behind depends on the
// database:
//
// - PostgreSQL: each migration runs in a transaction of its own, so a failed one is rolled back; those before it stay.
// - SQLite: every migration of the run is a savepoint in one `begin immediate` transaction (that transaction is the
//   lock). A failed migration is rolled back to its savepoint, the ones before it are committed, then the error is
//   raised. Foreign keys are off during the run and checked after each migration.
// - MySQL and MariaDB commit each schema statement as it runs. A failed migration keeps the statements before the
//   failure, and the error lists them.
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import {
    type CompiledSql,
    type DatabaseConnection,
    databaseQueryChannel,
    parseInstant,
    type QueryEvent,
    QueryError,
    sql,
    withConnection,
} from '../db/index.ts'
import { MimarError } from '../errors/index.ts'
import type { Migration } from '../schema/index.ts'
import { SchemaBuilder } from '../schema/index.ts'
import { currentScope, scopeSlot } from '../scope/index.ts'
import type { Clock } from '../support/index.ts'
import { loadSchema } from './dump.ts'
import type { MigrationSource } from './files.ts'

/** One row of the migrations table. */
export interface MigrationRecord {
    readonly name: string
    readonly batch: number
    readonly ranAt: Temporal.Instant | null
}

/**
 * - `ran`: recorded in the migrations table.
 * - `pending`: not run yet.
 * - `out of order`: not run yet, and older than a migration that ran (merged from a branch after a later one ran).
 * - `missing`: recorded as run, but its file is gone. A migration the schema dump records is not missing: its file was
 *   pruned after the dump (`schema:dump --prune`).
 */
export type MigrationState = 'ran' | 'pending' | 'out of order' | 'missing'

export interface MigrationStatus {
    readonly name: string
    readonly state: MigrationState
    readonly batch: number | null
    readonly ranAt: Temporal.Instant | null
    /** Where the file is; null for a missing one. */
    readonly where: string | null
}

/** What a run reports as it goes, for the console. */
export interface MigrationObserver {
    /** Another runner holds the lock: this one waits for it. */
    waiting?(): void
    dumpLoading?(file: string): void
    dumpLoaded?(file: string, durationMs: number): void
    started?(name: string): void
    finished?(name: string, durationMs: number): void
}

export interface MigrateResult {
    /** The migrations that ran, in order. */
    readonly ran: readonly string[]
    /** Their batch number, or null when nothing ran. */
    readonly batch: number | null
    /** The ones among them that were older than a migration that had already run. */
    readonly outOfOrder: readonly string[]
    /** The schema dump loaded first, if the database was empty and there was one. */
    readonly loadedDump: string | null
}

/** A migration failed. The message says what the database is left with. */
export class MigrationFailedError extends MimarError {
    /** The name of the migration that failed. */
    readonly migration: string
    /** Whether its changes were undone. */
    readonly rolledBack: boolean
    /** The statements it ran before failing that stay applied (MySQL, or a migration without a transaction). */
    readonly statements: readonly string[]
    /** The migrations of this run that ran before it, and stay recorded. */
    readonly ran: readonly string[]

    constructor(details: {
        migration: string
        where: string
        cause: unknown
        rolledBack: boolean
        statements: readonly string[]
        ran: readonly string[]
        database: string
    }) {
        const reason = details.cause instanceof Error ? details.cause.message : String(details.cause)
        const lines = [`The migration ${details.migration} failed: ${reason}`, '']
        if (details.rolledBack) lines.push('Its changes were rolled back: the database is as it was before it.')
        else if (details.statements.length === 0)
            lines.push('None of its statements ran before the failure: the database is as it was before it.')
        else {
            lines.push(
                `${details.database} applies each schema change as it runs, so the ${details.statements.length === 1 ? 'statement' : `${details.statements.length} statements`} it ran before failing stay applied:`,
            )
            for (const text of details.statements) lines.push(`  ${text.length > 300 ? `${text.slice(0, 300)}…` : text};`)
            lines.push('Undo them by hand, or make the migration skip what is already there, before running it again.')
        }
        if (details.ran.length > 0) {
            lines.push(
                `The ${details.ran.length === 1 ? 'migration' : `${details.ran.length} migrations`} before it in this run ${details.ran.length === 1 ? 'is' : 'are'} applied and recorded.`,
            )
        }
        lines.push(`Fix ${details.where}, then run: npx mimar migrate`)
        super('E_MIGRATION_FAILED', lines.join('\n'), { cause: details.cause })
        this.migration = details.migration
        this.rolledBack = details.rolledBack
        this.statements = details.statements
        this.ran = details.ran
    }
}

export interface MigratorOptions {
    /** The connection the migrations run on. Their `schema` and `db` calls use it. */
    readonly connection: DatabaseConnection
    /** Every migration, in any order: the migrator sorts them by name. */
    readonly sources: readonly MigrationSource[]
    /** For the `ran_at` column. */
    readonly clock: Clock
    /** The table that records which migrations ran. Default `migrations`. */
    readonly table?: string
    /** A schema dump to load into an empty database before migrating (`database/schema/<connection>-schema.sql`). */
    readonly dump?: string
}

/** The statements of the migration running in this unit of work, for the failure report. */
const statementsSlot = scopeSlot<QueryEvent[]>('migrations.statements')

/** Statements that change nothing, left out of a failure report. */
const readOnly: readonly string[] = Object.freeze(['select', 'show', 'pragma', 'describe', 'explain'])

function compiled(text: string): CompiledSql {
    return { sql: text, bindings: [] }
}

function instant(value: unknown): Temporal.Instant | null {
    if (value instanceof Temporal.Instant) return value
    if (typeof value === 'string' && value !== '') {
        try {
            return parseInstant(value)
        } catch {}
    }
    return null
}

export class Migrator {
    readonly connection: DatabaseConnection
    readonly table: string
    readonly #sources: readonly MigrationSource[]
    readonly #clock: Clock
    readonly #dump: string | undefined
    readonly #schema: SchemaBuilder

    constructor(options: MigratorOptions) {
        this.connection = options.connection
        this.table = options.table ?? 'migrations'
        this.#sources = [...options.sources].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
        this.#clock = options.clock
        this.#dump = options.dump
        this.#schema = new SchemaBuilder(options.connection)
    }

    get sources(): readonly MigrationSource[] {
        return this.#sources
    }

    /** Whether the migrations table exists. */
    repositoryExists(): Promise<boolean> {
        return this.#schema.hasTable(this.table)
    }

    /** The rows of the migrations table, in the order they ran. */
    async records(): Promise<MigrationRecord[]> {
        const { rows } = await this.connection.run(
            sql`select name, batch, ran_at from ${sql.identifier(this.table)} order by id`,
            'migrate:status',
        )
        return rows.map((row) => ({ name: String(row.name), batch: Number(row.batch), ranAt: instant(row.ran_at) }))
    }

    /** Every migration, run or not, and the recorded ones whose file is gone, in name order. */
    async status(): Promise<MigrationStatus[]> {
        const records = (await this.repositoryExists()) ? await this.records() : []
        return this.#status(records, await this.#dumped())
    }

    /** The migrations the schema dump records. */
    async #dumped(): Promise<ReadonlySet<string>> {
        if (this.#dump === undefined || !existsSync(this.#dump)) return new Set()
        return new Set((await readFile(this.#dump, 'utf8')).match(/\d{4}_\d{2}_\d{2}_\d{6}_[a-z0-9_]+/g) ?? [])
    }

    #status(records: readonly MigrationRecord[], dumped: ReadonlySet<string> = new Set()): MigrationStatus[] {
        const ran = new Map(records.map((record) => [record.name, record]))
        const last = records.reduce<string | null>(
            (latest, record) => (latest === null || record.name > latest ? record.name : latest),
            null,
        )
        const entries: MigrationStatus[] = this.#sources.map((source) => {
            const record = ran.get(source.name)
            if (record !== undefined)
                return { name: source.name, state: 'ran', batch: record.batch, ranAt: record.ranAt, where: source.where }
            const state = last !== null && source.name < last ? 'out of order' : 'pending'
            return { name: source.name, state, batch: null, ranAt: null, where: source.where }
        })
        const known = new Set(this.#sources.map((source) => source.name))
        for (const record of records) {
            if (!known.has(record.name) && !dumped.has(record.name))
                entries.push({ name: record.name, state: 'missing', batch: record.batch, ranAt: record.ranAt, where: null })
        }
        return entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    }

    /** Runs the migrations that have not run, as one batch. */
    migrate(observer: MigrationObserver = {}): Promise<MigrateResult> {
        return this.#run(observer, false)
    }

    /** Drops every table and view, then runs every migration. For development databases. */
    fresh(observer: MigrationObserver = {}): Promise<MigrateResult> {
        return this.#run(observer, true)
    }

    /** Drops every table and view of the connection's database. */
    async wipe(): Promise<void> {
        await this.#schema.dropAllTables()
    }

    async #run(observer: MigrationObserver, wipe: boolean): Promise<MigrateResult> {
        if (currentScope() === undefined) {
            throw new MimarError(
                'E_OUTSIDE_SCOPE',
                'Migrations run inside a unit of work, so that schema and db inside them find their connection. The migrate commands open one; in a test, run the migrator inside the test.',
            )
        }
        const outcome = await withConnection(this.connection.name, () =>
            this.#locked(observer, async () => {
                if (wipe) await this.#schema.dropAllTables()
                return this.#migrateLocked(observer)
            }),
        )
        if (outcome.failure !== null) throw outcome.failure
        return outcome.result
    }

    /** Runs `work` holding the database's migration lock. Statement time limits are lifted: a migration can be slow. */
    async #locked<T>(observer: MigrationObserver, work: () => Promise<T>): Promise<T> {
        const connection = this.connection
        const run = (query: CompiledSql | ReturnType<typeof sql>) => connection.run(query, 'migrate')
        switch (connection.grammar.name) {
            case 'pgsql':
                return connection.dedicated(async () => {
                    const key = this.#lockKey()
                    await run(compiled('set statement_timeout = 0'))
                    try {
                        const { rows } = await run(sql`select pg_try_advisory_lock(${key}::bigint) as locked`)
                        if (rows[0]?.locked !== true) {
                            observer.waiting?.()
                            await run(sql`select pg_advisory_lock(${key}::bigint)`)
                        }
                        try {
                            return await work()
                        } finally {
                            await run(sql`select pg_advisory_unlock(${key}::bigint)`)
                        }
                    } finally {
                        await run(compiled('reset statement_timeout'))
                    }
                })
            case 'mysql':
            case 'mariadb':
                return connection.dedicated(async () => {
                    const mariadb = connection.grammar.name === 'mariadb'
                    const limit = mariadb ? 'max_statement_time' : 'max_execution_time'
                    const configured = mariadb
                        ? connection.config.statementTimeoutMs / 1000
                        : Math.round(connection.config.statementTimeoutMs)
                    const name = this.#lockName()
                    await run(compiled(`set session ${limit} = 0`))
                    try {
                        const lock = async (seconds: number) => {
                            const { rows } = await run(sql`select get_lock(${name}, ${seconds}) as locked`)
                            const locked = rows[0]?.locked
                            if (locked === null || locked === undefined) {
                                throw new MimarError(
                                    'E_MIGRATION_LOCK',
                                    `MySQL could not take the migration lock "${name}" (get_lock returned null).`,
                                )
                            }
                            return Number(locked) === 1
                        }
                        if (!(await lock(0))) {
                            observer.waiting?.()
                            while (!(await lock(31_536_000))) {}
                        }
                        try {
                            return await work()
                        } finally {
                            await run(sql`select release_lock(${name})`)
                        }
                    } finally {
                        await run(compiled(`set session ${limit} = ${configured}`))
                    }
                })
            case 'sqlite':
                // The lock is the write lock of one `begin immediate` transaction around the whole run.
                return connection.dedicated(async () => {
                    await run(compiled('pragma foreign_keys = off'))
                    try {
                        for (;;) {
                            let began = false
                            try {
                                return await connection.transaction(() => {
                                    began = true
                                    return work()
                                })
                            } catch (error) {
                                if (began || !(error instanceof QueryError) || error.kind !== 'lockTimeout') throw error
                                observer.waiting?.()
                            }
                        }
                    } finally {
                        await run(compiled('pragma foreign_keys = on'))
                    }
                })
            default:
                throw new MimarError(
                    'E_MIGRATION_UNSUPPORTED',
                    `The connection "${connection.name}" uses the grammar "${connection.grammar.name}", which the migrator cannot lock. Migrations run on sqlite, pgsql, mysql and mariadb connections.`,
                )
        }
    }

    /** PostgreSQL's advisory lock key: a 64-bit number from the table's name, the same for every runner. */
    #lockKey(): string {
        return createHash('sha256').update(`mimar:migrations:${this.table}`).digest().readBigInt64BE(0).toString()
    }

    /** MySQL's lock names are server-wide, so the name holds the database's; at most 64 characters. */
    #lockName(): string {
        const name = `mimar:migrations:${this.connection.config.database}:${this.table}`
        return name.length <= 64 ? name : `mimar:migrations:${createHash('sha256').update(name).digest('hex').slice(0, 40)}`
    }

    async #migrateLocked(observer: MigrationObserver): Promise<{ result: MigrateResult; failure: MigrationFailedError | null }> {
        let loadedDump: string | null = null
        if (!(await this.repositoryExists())) {
            if (this.#dump !== undefined && existsSync(this.#dump)) {
                observer.dumpLoading?.(this.#dump)
                const started = performance.now()
                await loadSchema(this.connection, this.#dump, { table: this.table })
                observer.dumpLoaded?.(this.#dump, performance.now() - started)
                loadedDump = this.#dump
            }
            if (!(await this.repositoryExists())) await this.#createRepository()
        }
        const records = await this.records()
        const status = this.#status(records)
        const pending = status.filter((entry) => entry.state === 'pending' || entry.state === 'out of order')
        const outOfOrder = pending.filter((entry) => entry.state === 'out of order').map((entry) => entry.name)
        const batch = records.reduce((highest, record) => Math.max(highest, record.batch), 0) + 1
        const ran: string[] = []
        const sources = new Map(this.#sources.map((source) => [source.name, source]))
        for (const entry of pending) {
            const source = sources.get(entry.name)!
            const failure = await this.#runOne(source, batch, ran, observer)
            if (failure !== null) {
                return {
                    result: {
                        ran,
                        batch: ran.length > 0 ? batch : null,
                        outOfOrder: outOfOrder.filter((name) => ran.includes(name)),
                        loadedDump,
                    },
                    failure,
                }
            }
            ran.push(source.name)
        }
        return {
            result: { ran, batch: ran.length > 0 ? batch : null, outOfOrder: outOfOrder.filter((name) => ran.includes(name)), loadedDump },
            failure: null,
        }
    }

    async #createRepository(): Promise<void> {
        await this.#schema.create(this.table, (table) => {
            table.id()
            table.string('name').unique()
            table.integer('batch')
            table.timestamp('ran_at')
        })
    }

    /** Runs one migration; returns its failure instead of throwing, so SQLite's run can commit what went before. */
    async #runOne(
        source: MigrationSource,
        batch: number,
        ran: readonly string[],
        observer: MigrationObserver,
    ): Promise<MigrationFailedError | null> {
        const connection = this.connection
        const failed = (cause: unknown, rolledBack: boolean, statements: readonly string[] = []) =>
            new MigrationFailedError({
                migration: source.name,
                where: source.where,
                cause,
                rolledBack,
                statements,
                ran,
                database:
                    connection.grammar.name === 'mariadb'
                        ? 'MariaDB'
                        : connection.grammar.name === 'mysql'
                          ? 'MySQL'
                          : connection.grammar.name === 'pgsql'
                            ? 'PostgreSQL'
                            : 'SQLite',
            })
        let migration: Migration
        try {
            migration = await source.load()
        } catch (error) {
            return failed(error, true)
        }
        observer.started?.(source.name)
        const started = performance.now()
        const record = () =>
            connection.run(
                sql`insert into ${sql.identifier(this.table)} (name, batch, ran_at) values (${source.name}, ${batch}, ${this.#clock.now()})`,
                'migrate',
            )
        const sqlite = connection.grammar.name === 'sqlite'
        const transactional = this.#schema.grammar.transactionalDdl && (migration.transaction || sqlite)
        if (transactional) {
            try {
                await connection.transaction(async () => {
                    await migration.run()
                    if (sqlite) await this.#checkForeignKeys(source.name)
                    await record()
                })
            } catch (error) {
                return failed(error, true)
            } finally {
                connection.forgetColumns()
            }
        } else {
            const statements: QueryEvent[] = []
            const handlers = {
                start: (event: QueryEvent) => {
                    if (statementsSlot.get() === statements) statements.push(event)
                },
            }
            databaseQueryChannel.subscribe(handlers)
            try {
                await statementsSlot.with(statements, async () => {
                    await migration.run()
                })
            } catch (error) {
                const applied = statements
                    .filter(
                        (event) => (event as QueryEvent & { error?: unknown }).error === undefined && !readOnly.includes(event.operation),
                    )
                    .map((event) => event.sql)
                return failed(error, false, applied)
            } finally {
                databaseQueryChannel.unsubscribe(handlers)
                connection.forgetColumns()
            }
            await record()
        }
        observer.finished?.(source.name, performance.now() - started)
        return null
    }

    /** SQLite runs migrations with foreign keys off: after each one, every row must still point at a row. */
    async #checkForeignKeys(migration: string): Promise<void> {
        const { rows } = await this.connection.run(compiled('pragma foreign_key_check'), 'migrate')
        if (rows.length === 0) return
        const shown = rows
            .slice(0, 5)
            .map((row) => `row ${String(row.rowid)} of "${String(row.table)}" points at a missing row of "${String(row.parent)}"`)
        throw new MimarError(
            'E_FOREIGN_KEY_VIOLATION',
            `After ${migration}, ${rows.length} row${rows.length === 1 ? '' : 's'} break${rows.length === 1 ? 's' : ''} a foreign key: ${shown.join('; ')}${rows.length > 5 ? '; …' : ''}. Fix or delete those rows in the migration.`,
        )
    }
}
