// Connections and transactions. The manager turns the `database` configuration into named connections; each
// connection creates its pool on first use, runs statements (publishing each on `mimar:db.query`), and runs
// transactions. The open transaction lives in the scope, so every query of a unit of work, at any depth, uses it, and
// no other unit of work can.
import diagnostics from 'node:diagnostics_channel'
import { createRequire } from 'node:module'
import { isAbsolute, join } from 'node:path'
import type { DatabaseConfig, DatabaseConnectionConfig } from '../config/index.ts'
import { MimarError } from '../errors/index.ts'
import { currentScope, refuseOutsideStep, report, scopeSlot } from '../scope/index.ts'
import type {
    Connection,
    Driver,
    DriverFactory,
    Grammar,
    IsolationLevel,
    Pool,
    QueryResult,
    ResolvedConnection,
    Row,
    SslMode,
} from './contract.ts'
import { mysqlDriver } from './drivers/mysql.ts'
import { pgsqlDriver } from './drivers/pgsql.ts'
import { sqliteDriver } from './drivers/sqlite.ts'
import {
    InvalidQueryError,
    MissingDriverPackageError,
    QueryError,
    TransactionClosedError,
    UniqueConstraintError,
    UnknownConnectionError,
    UnsupportedByDatabaseError,
} from './errors.ts'
import { QueryBuilder } from './query/builder.ts'
import { emptyState } from './query/state.ts'
import { type CompiledSql, isSql, type Sql } from './sql.ts'

/** What `mimar:db.query` publishes for each statement. */
export interface QueryEvent {
    readonly connection: string
    /** The connection's driver: `sqlite`, `pgsql`, `mysql`, … */
    readonly driver: string
    /** The first keyword: `select`, `insert`, `update`, `delete`, `begin`, … */
    readonly operation: string
    readonly sql: string
    /** How many values were bound. */
    readonly bindings: number
    /** The bound values, only when APP_DEBUG is on. */
    readonly values?: readonly unknown[]
    readonly inTransaction: boolean
    /** Rows returned, or rows changed by a write; set when the statement finishes. */
    rows: number
    /** Set when the statement finishes. */
    durationMs: number
}

/** Publishes start, end and error events for every statement: `mimar:db.query`. */
export const databaseQueryChannel = diagnostics.tracingChannel<QueryEvent>('mimar:db.query')

/** The connection named by `db.usingConnection()` for the current unit of work. */
const connectionSlot = scopeSlot<string>('db.connection')

/**
 * The open transactions of the current unit of work, by connection name. `null`: outside every transaction, the
 * connection's held test transaction included (`outsideTransaction()`).
 */
const transactionsSlot = scopeSlot<ReadonlyMap<string, Transaction | null>>('db.transactions')

/** The name of the connection the current unit of work uses when none is named. */
export function ambientConnection(): string | undefined {
    return connectionSlot.get()
}

/** Runs `work` with `name` as the current connection (`db.usingConnection()`). */
export function withConnection<T>(name: string, work: () => T): T {
    return connectionSlot.with(name, work)
}

export interface TransactionOptions {
    /** Runs the work again after a deadlock or serialization failure, up to this many times in all. Default 1. */
    attempts?: number
    /** Where the database supports one. SQLite transactions are always serializable. */
    isolation?: IsolationLevel
}

/** An open savepoint, and what settles when it ends. */
interface OpenSavepoint {
    readonly name: string
    readonly ended: PromiseWithResolvers<void>
}

/** The statements of one pooled connection, in order, and the savepoints open on it. */
interface Line {
    tail: Promise<unknown>
    /** How many savepoints were made on the connection: each gets a name of its own. */
    made: number
    /** The open savepoints, innermost last. */
    readonly open: OpenSavepoint[]
}

function newLine(): Line {
    return { tail: Promise.resolve(), made: 0, open: [] }
}

/**
 * One open transaction (or savepoint) on one connection. Statements are queued: queries started in parallel inside a
 * transaction run one after another on its connection.
 */
class Transaction {
    readonly connection: Connection
    /** Not a transaction: a connection held by `dedicated()`, whose statements run in autocommit. */
    readonly pinned: boolean
    /** The savepoint this transaction is, inside another one: `mimar_savepoint_2`. */
    readonly savepoint: string | undefined
    readonly afterCommit: (() => unknown)[] = []
    readonly line: Line
    #closed = false

    constructor(connection: Connection, line: Line, pinned = false, savepoint?: string) {
        this.connection = connection
        this.line = line
        this.pinned = pinned
        this.savepoint = savepoint
    }

    get closed(): boolean {
        return this.#closed
    }

    close(): void {
        this.#closed = true
    }

    child(): Transaction {
        return new Transaction(this.connection, this.line, false, `mimar_savepoint_${++this.line.made}`)
    }

    /** A transaction on a pinned connection, sharing its queue. */
    root(): Transaction {
        return new Transaction(this.connection, this.line)
    }

    /** Queues a statement of the work. Fails once the transaction has finished. */
    run<T>(operation: () => Promise<T>): Promise<T> {
        if (this.#closed) return Promise.reject(new TransactionClosedError())
        return this.control(operation)
    }

    /** Queues a statement of the framework's own (begin, commit, savepoints), allowed after closing. */
    control<T>(operation: () => Promise<T>): Promise<T> {
        const next = this.line.tail.then(operation, operation)
        this.line.tail = next.catch(() => {})
        return next
    }
}

/** A transaction `hold()` opened for a test. */
export interface HeldTransaction {
    /** Runs a statement in it, unpublished. */
    run(query: Sql | CompiledSql): Promise<QueryResult>
    /** Rolls back everything written in it and returns its connection to the pool. */
    rollback(): Promise<void>
}

export interface DatabaseConnectionOptions {
    /** A pool opened elsewhere, used instead of opening one. Closing the connection leaves it open. */
    readonly pool?: Pool
}

function operationOf(text: string): string {
    return /^\s*\(*\s*([a-z]+)/i.exec(text)?.[1]?.toLowerCase() ?? 'statement'
}

/** A statement that only reads can use a SQLite reader connection. */
function isRead(text: string): boolean {
    return /^\s*\(*\s*select\b/i.test(text)
}

const sqlExpected = (helper: string, value: unknown) =>
    new MimarError(
        'E_SQL_EXPECTED',
        `${helper} takes a sql\`…\` query, not ${typeof value === 'string' ? 'a string' : String(typeof value)}. Write it as ${helper.replace('()', '')}(sql\`select … where id = \${id}\`): values in the sql tag are bound, never pasted into the text.`,
    )

/** One named connection: its settings, its driver and, once used, its pool. */
export class DatabaseConnection {
    readonly name: string
    readonly config: ResolvedConnection
    readonly driver: Driver
    readonly #debug: boolean
    /** Whether the pool was opened elsewhere (and is closed there). */
    readonly #shared: boolean
    #pool: Promise<Pool> | null = null
    /** Each table's columns, read once for UnknownColumnError messages. */
    readonly #columns = new Map<string, Promise<readonly string[]>>()
    /** The transaction a test holds open (`hold()`): every statement without a transaction of its own joins it. */
    #held: Transaction | undefined

    constructor(name: string, config: ResolvedConnection, driver: Driver, debug: boolean, options: DatabaseConnectionOptions = {}) {
        this.name = name
        this.config = config
        this.driver = driver
        this.#debug = debug
        this.#shared = options.pool !== undefined
        if (options.pool !== undefined) this.#pool = Promise.resolve(options.pool)
    }

    get grammar(): Grammar {
        return this.driver.grammar
    }

    /** The pool, created on first use. */
    pool(): Promise<Pool> {
        this.#pool ??= Promise.resolve(this.driver.connect(this.config)).catch((error: unknown) => {
            this.#pool = null
            throw error
        })
        return this.#pool
    }

    /** Whether the pool has been created (`db:show` reports connections that were never used). */
    get opened(): boolean {
        return this.#pool !== null
    }

    compile(query: Sql | CompiledSql, helper = 'db.select()'): CompiledSql {
        if (isSql(query)) return query.compile(this.grammar)
        if (query !== null && typeof query === 'object' && typeof (query as CompiledSql).sql === 'string') return query as CompiledSql
        throw sqlExpected(helper, query)
    }

    #transaction(): Transaction | undefined {
        const open = transactionsSlot.get()
        if (open?.has(this.name)) return open.get(this.name) ?? undefined
        return this.#held
    }

    /** Whether the current unit of work is in a transaction of this connection (a test's held one does not count). */
    inTransaction(): boolean {
        const transaction = this.#transaction()
        return transaction !== undefined && !transaction.pinned && transaction !== this.#held
    }

    /**
     * For tests (`refreshDatabase`): opens a transaction that every statement of this connection joins, from any unit
     * of work, until `rollback()`. Inside it `transaction()` makes a savepoint, whose after-commit callbacks run when it
     * is released, as they would after a commit. On PostgreSQL each other statement gets a savepoint of its own, so
     * that a failed one leaves the transaction usable, as it would leave the database outside one.
     */
    async hold(): Promise<HeldTransaction> {
        if (this.#held !== undefined) {
            throw new MimarError('E_TRANSACTION_HELD', `The connection "${this.name}" already holds a test transaction.`)
        }
        const pool = await this.pool()
        const connection = await pool.acquire({ write: true })
        const held = new Transaction(connection, newLine())
        try {
            for (const statement of this.grammar.begin()) await held.control(() => this.#query(connection, statement, []))
        } catch (error) {
            connection.release(true)
            throw error
        }
        this.#held = held
        return {
            run: (query) => {
                const { sql, bindings } = this.compile(query, 'hold().run()')
                return held.run(() => this.#query(connection, sql, bindings))
            },
            rollback: async () => {
                if (held.closed) return
                held.close()
                if (this.#held === held) this.#held = undefined
                let broken = false
                try {
                    await held.control(() => this.#query(connection, 'rollback', []))
                } catch {
                    broken = true
                }
                connection.release(broken)
            },
        }
    }

    /**
     * Runs `work` with every statement of this connection on one connection from the pool, so a session setting
     * (MySQL's `foreign_key_checks`, a SQLite pragma, a PostgreSQL advisory lock) applies to all of them. A transaction
     * opened inside runs on that connection too. Inside a transaction `work` simply runs: it is on one connection already.
     */
    async dedicated<T>(work: () => T | Promise<T>): Promise<T> {
        if (this.#transaction() !== undefined) return work()
        const pool = await this.pool()
        const signal = currentScope()?.signal
        const connection = await pool.acquire({ ...(signal ? { signal } : {}), write: true })
        const pin = new Transaction(connection, newLine(), true)
        let broken = false
        try {
            return await this.#within(pin, work)
        } catch (error) {
            broken = error instanceof QueryError && error.kind === 'connection'
            throw error
        } finally {
            pin.close()
            await pin.control(async () => {})
            connection.release(broken)
        }
    }

    /** Runs one statement: in the current transaction if there is one, else on a pooled connection. */
    async run(query: Sql | CompiledSql, helper = 'db.execute()'): Promise<QueryResult> {
        refuseOutsideStep('ran a database query')
        const { sql, bindings } = this.compile(query, helper)
        const transaction = this.#transaction()
        const held = transaction !== undefined && transaction === this.#held
        const guarded = held && this.driver.failureAbortsTransaction === true
        const signal = currentScope()?.signal
        const event = this.#event(sql, bindings, transaction !== undefined && !held)
        const execute = async (): Promise<QueryResult> => {
            const started = performance.now()
            try {
                const result = transaction
                    ? await transaction.run(() =>
                          guarded
                              ? this.#guarded(transaction.connection, sql, bindings, signal)
                              : this.#query(transaction.connection, sql, bindings, signal),
                      )
                    : await this.#pooled(sql, bindings, signal)
                event.rows = result.rows.length > 0 ? result.rows.length : result.affected
                return result
            } finally {
                event.durationMs = performance.now() - started
            }
        }
        return databaseQueryChannel.hasSubscribers ? databaseQueryChannel.tracePromise(execute, event) : execute()
    }

    /** Streams the rows of a query. Inside a transaction the rows are read in one go (the connection is shared). */
    async *cursor(query: Sql | CompiledSql): AsyncIterable<Row> {
        refuseOutsideStep('ran a database query')
        const { sql, bindings } = this.compile(query, 'db.cursor()')
        if (this.#transaction() !== undefined) {
            yield* (await this.run({ sql, bindings }, 'db.cursor()')).rows
            return
        }
        const signal = currentScope()?.signal
        const pool = await this.pool()
        const connection = await pool.acquire({ ...(signal ? { signal } : {}), write: !isRead(sql) })
        // Published like a promise (start, end, then asyncStart and asyncEnd when the last row is read).
        const event = this.#event(sql, bindings, false)
        const traced = databaseQueryChannel.hasSubscribers
        const started = performance.now()
        let broken = false
        if (traced) {
            // The rows are read in the caller's code, so no span stays current while they are; a tracer still makes one.
            databaseQueryChannel.start.runStores(event, () => {})
            databaseQueryChannel.end.publish(event)
        }
        try {
            for await (const row of connection.stream(sql, bindings, signal ? { signal } : {})) {
                event.rows++
                yield row
            }
        } catch (error) {
            const failure = this.#failure(error, sql)
            broken = failure instanceof QueryError && failure.kind === 'connection'
            if (traced) databaseQueryChannel.error.publish(Object.assign(event, { error: failure }))
            throw failure
        } finally {
            event.durationMs = performance.now() - started
            if (traced) {
                databaseQueryChannel.asyncStart.publish(event)
                databaseQueryChannel.asyncEnd.publish(event)
            }
            connection.release(broken)
        }
    }

    #event(sql: string, bindings: readonly unknown[], inTransaction: boolean): QueryEvent {
        return {
            connection: this.name,
            driver: this.driver.name,
            operation: operationOf(sql),
            sql,
            bindings: bindings.length,
            ...(this.#debug ? { values: bindings } : {}),
            inTransaction,
            rows: 0,
            durationMs: 0,
        }
    }

    async #pooled(sql: string, bindings: readonly unknown[], signal: AbortSignal | undefined): Promise<QueryResult> {
        const pool = await this.pool()
        const connection = await pool.acquire({ ...(signal ? { signal } : {}), write: !isRead(sql) })
        let broken = false
        try {
            return await this.#query(connection, sql, bindings, signal)
        } catch (error) {
            broken = error instanceof QueryError && error.kind === 'connection'
            throw error
        } finally {
            connection.release(broken)
        }
    }

    /**
     * A statement on a test's held transaction, in a savepoint of its own: PostgreSQL refuses every statement after a
     * failed one until a rollback, and outside a transaction a failed statement leaves the next ones alone.
     */
    async #guarded(connection: Connection, sql: string, bindings: readonly unknown[], signal?: AbortSignal): Promise<QueryResult> {
        const name = 'mimar_statement'
        await this.#query(connection, this.grammar.savepoint(name), [])
        let result: QueryResult
        try {
            result = await this.#query(connection, sql, bindings, signal)
        } catch (error) {
            await this.#query(connection, this.grammar.rollbackToSavepoint(name), [])
            await this.#query(connection, this.grammar.releaseSavepoint(name), [])
            throw error
        }
        await this.#query(connection, this.grammar.releaseSavepoint(name), [])
        return result
    }

    async #query(connection: Connection, sql: string, bindings: readonly unknown[], signal?: AbortSignal): Promise<QueryResult> {
        try {
            return await connection.query(sql, bindings, signal ? { signal } : {})
        } catch (error) {
            throw this.#failure(error, sql)
        }
    }

    /** A driver error as a `QueryError`; the framework's own errors and an abort pass through. */
    #failure(error: unknown, sql: string): unknown {
        if (error instanceof MimarError) return error
        if (currentScope()?.signal.aborted && error === currentScope()?.signal.reason) return error
        if ((error as Error)?.name === 'AbortError') return error
        const failure = this.driver.classify(error)
        return failure.kind === 'unique'
            ? new UniqueConstraintError(failure, sql, this.name, error)
            : new QueryError(failure, sql, this.name, error)
    }

    /**
     * Runs `work` in a transaction: committed when it returns, rolled back when it throws. Inside another transaction
     * on this connection it is a savepoint.
     */
    async transaction<T>(work: () => T | Promise<T>, options: TransactionOptions = {}): Promise<T> {
        refuseOutsideStep('opened a database transaction')
        const parent = this.#transaction()
        if (parent !== undefined && parent === this.#held) {
            // Under a test's held transaction the application's outermost transaction is a savepoint: its after-commit
            // callbacks run when it is released, as they would after its commit.
            const committed: (() => unknown)[] = []
            const result = await this.#savepoint(parent, work, committed)
            await this.#afterCommitted(committed)
            return result
        }
        if (parent !== undefined && !parent.pinned) return this.#savepoint(parent, work)
        const attempts = Math.max(1, Math.floor(options.attempts ?? 1))
        for (let attempt = 1; ; attempt++) {
            try {
                return await this.#root(work, options.isolation, parent)
            } catch (error) {
                const retry = error instanceof QueryError && (error.kind === 'deadlock' || error.kind === 'serialization')
                if (!retry || attempt >= attempts) throw error
            }
        }
    }

    async #root<T>(work: () => T | Promise<T>, isolation: IsolationLevel | undefined, pin: Transaction | undefined): Promise<T> {
        let connection: Connection
        let transaction: Transaction
        if (pin === undefined) {
            const pool = await this.pool()
            const signal = currentScope()?.signal
            connection = await pool.acquire({ ...(signal ? { signal } : {}), write: true })
            transaction = new Transaction(connection, newLine())
        } else {
            connection = pin.connection
            transaction = pin.root()
        }
        // A pinned connection goes back to the pool when dedicated() ends, not here.
        const release = (broken = false) => {
            if (pin === undefined) connection.release(broken)
        }
        const control = (text: string) => transaction.control(() => this.#traced(connection, text, true))
        let broken = false
        try {
            for (const statement of this.grammar.begin(isolation)) await control(statement)
        } catch (error) {
            release(error instanceof QueryError && error.kind === 'connection')
            throw error
        }
        let result: T
        try {
            result = await this.#within(transaction, work)
            transaction.close()
            await control('commit')
        } catch (error) {
            transaction.close()
            try {
                await control('rollback')
            } catch {
                broken = true
            }
            release(broken)
            throw error
        }
        release()
        await this.#afterCommitted(transaction.afterCommit)
        return result
    }

    async #afterCommitted(callbacks: readonly (() => unknown)[]): Promise<void> {
        for (const callback of callbacks) {
            try {
                await callback()
            } catch (error) {
                report(error, { during: 'db.afterCommit()', connection: this.name })
            }
        }
    }

    /** A transaction inside `parent`. Once released, its after-commit callbacks go to `committed`. */
    async #savepoint<T>(parent: Transaction, work: () => T | Promise<T>, committed: (() => unknown)[] = parent.afterCommit): Promise<T> {
        const transaction = parent.child()
        const name = transaction.savepoint as string
        const open: OpenSavepoint = { name, ended: Promise.withResolvers<void>() }
        transaction.line.open.push(open)
        try {
            await parent.run(() => this.#traced(transaction.connection, this.grammar.savepoint(name), true))
        } catch (error) {
            ended(transaction.line, open)
            throw error
        }
        let result: T
        try {
            result = await this.#within(transaction, work)
        } catch (error) {
            transaction.close()
            await this.#end(transaction, open, [this.grammar.rollbackToSavepoint(name), this.grammar.releaseSavepoint(name)])
            throw error
        }
        transaction.close()
        await this.#end(transaction, open, [this.grammar.releaseSavepoint(name)])
        committed.push(...transaction.afterCommit)
        return result
    }

    /**
     * Ends a savepoint once the savepoints opened after it on the connection have ended. Ending one releases every
     * savepoint made after it, so transactions that ran side by side end innermost first.
     */
    async #end(transaction: Transaction, open: OpenSavepoint, statements: readonly string[]): Promise<void> {
        const { line } = transaction
        for (let last = line.open.at(-1); last !== undefined && last !== open; last = line.open.at(-1)) await last.ended.promise
        try {
            for (const statement of statements) await transaction.control(() => this.#traced(transaction.connection, statement, true))
        } finally {
            ended(line, open)
        }
    }

    #within<T>(transaction: Transaction, work: () => T | Promise<T>): Promise<T> {
        const open = new Map(transactionsSlot.get())
        open.set(this.name, transaction)
        return transactionsSlot.with(open, async () => work())
    }

    /** A transaction-control statement, published like any other. */
    async #traced(connection: Connection, text: string, inTransaction: boolean): Promise<QueryResult> {
        const event = this.#event(text, [], inTransaction)
        const execute = async () => {
            const started = performance.now()
            try {
                return await this.#query(connection, text, [])
            } finally {
                event.durationMs = performance.now() - started
            }
        }
        return databaseQueryChannel.hasSubscribers ? databaseQueryChannel.tracePromise(execute, event) : execute()
    }

    /** Runs `callback` after the outermost transaction commits, or now when there is none. Never after a rollback. */
    async afterCommit(callback: () => unknown): Promise<void> {
        const transaction = this.#transaction()
        if (transaction === undefined || transaction.pinned || transaction === this.#held) {
            await callback()
            return
        }
        if (transaction.closed) throw new TransactionClosedError()
        transaction.afterCommit.push(callback)
    }

    /**
     * Runs `work` on connections of its own, outside the open transactions of this unit of work. Under a test's held
     * transaction, outside the application's transactions is the held one; inside one of them, PostgreSQL and MySQL
     * use another connection, which does not see the test's rows.
     */
    async outsideTransaction<T>(work: () => T | Promise<T>): Promise<T> {
        const open = transactionsSlot.get()
        if (open === undefined || open.size === 0) return work()
        const mine = open.get(this.name)
        if (this.driver.singleWriter && mine) {
            throw new UnsupportedByDatabaseError(
                'db.outsideTransaction() while a transaction is open',
                'SQLite',
                'SQLite has one writer connection, and the open transaction holds it. Use db.afterCommit() to write once the transaction ends.',
            )
        }
        // Under a test's held transaction, leaving an application transaction (or staying outside, nested) skips the held one too.
        const outside = new Map<string, Transaction | null>()
        if (this.#held !== undefined && open.has(this.name)) outside.set(this.name, null)
        return transactionsSlot.with(outside, async () => work())
    }

    /** A query builder on a table of this connection: `db.connection('reporting').table('orders')`. */
    table<T extends object = Row>(name: string): QueryBuilder<T> {
        return new QueryBuilder<T>({ runner: () => this }, { ...emptyState, from: { type: 'table', name: tableName(name) } })
    }

    /** Forgets the columns read for `table` (every table when none is named), after the schema changed. */
    forgetColumns(table?: string): void {
        if (table === undefined) this.#columns.clear()
        else this.#columns.delete(table)
    }

    /** A table's columns, in order. Read once per table and kept: the builder lists them when a query names one that is not there. */
    columns(table: string): Promise<readonly string[]> {
        let columns = this.#columns.get(table)
        if (columns === undefined) {
            columns = this.#readColumns(table)
            this.#columns.set(table, columns)
            columns.catch(() => this.#columns.delete(table))
        }
        return columns
    }

    async #readColumns(table: string): Promise<readonly string[]> {
        const read = () => this.run(this.grammar.compileColumns(table), 'columns()')
        // After a failed statement PostgreSQL refuses the rest of the transaction: read outside it. SQLite has one writer,
        // and its transactions survive a failed statement.
        const { rows } = this.inTransaction() && !this.driver.singleWriter ? await this.outsideTransaction(read) : await read()
        return rows.map((row) => String(row.name))
    }

    /** The server's version, for `db:show`. Opens a connection. */
    async version(): Promise<string> {
        const held = this.#held
        if (held !== undefined) return held.run(() => this.driver.version(held.connection))
        const pool = await this.pool()
        const connection = await pool.acquire({ write: false })
        try {
            return await this.driver.version(connection)
        } finally {
            connection.release()
        }
    }

    /** Closes the pool, unless it was opened elsewhere. */
    async close(): Promise<void> {
        if (this.#shared) return
        const pool = this.#pool
        this.#pool = null
        if (pool !== null) await (await pool.catch(() => null))?.close()
    }
}

/** Marks an open savepoint as ended. */
function ended(line: Line, open: OpenSavepoint): void {
    const index = line.open.indexOf(open)
    if (index >= 0) line.open.splice(index, 1)
    open.ended.resolve()
}

/** Checks a table name given to `table()`. */
export function tableName(name: unknown): string {
    if (typeof name !== 'string' || name.trim().length === 0) {
        throw new InvalidQueryError(`table() takes a table name, not ${typeof name === 'string' ? 'an empty string' : typeof name}.`)
    }
    return name
}

/** The built-in drivers. A driver object is cheap: it imports its package when it first connects. */
export function builtInDriver(name: string): DriverFactory | undefined {
    switch (name) {
        case 'sqlite':
            return () => sqliteDriver()
        case 'pgsql':
            return () => pgsqlDriver()
        case 'mysql':
        case 'mariadb':
            return () => mysqlDriver(name)
        default:
            return undefined
    }
}

const schemes: Readonly<Record<string, string>> = {
    'postgres:': 'pgsql',
    'postgresql:': 'pgsql',
    'pgsql:': 'pgsql',
    'mysql:': 'mysql',
    'mariadb:': 'mariadb',
    'sqlite:': 'sqlite',
}

function isLocalHost(host: string): boolean {
    return (
        host === 'localhost' ||
        host === '127.0.0.1' ||
        host === '::1' ||
        host === '[::1]' ||
        host.endsWith('.localhost') ||
        host.startsWith('/')
    )
}

/** Thrown for a connection whose settings cannot be used; collected as startup problems. */
export class InvalidConnectionError extends MimarError {
    constructor(name: string, message: string) {
        super('E_INVALID_CONNECTION', `The database connection "${name}" ${message}`)
    }
}

/** Resolves one connection's settings: the URL, then the separate fields, then the driver's defaults. */
export function resolveConnection(name: string, config: DatabaseConnectionConfig, basePath: string): ResolvedConnection {
    let driver = config.driver ?? 'sqlite'
    let host = config.host
    let port = config.port
    let database = config.database
    let username = config.username
    let password = config.password
    let ssl: SslMode | undefined = config.ssl
    const options: Record<string, string> = { ...config.options }
    if (config.url !== undefined && config.url !== '') {
        const scheme = /^([a-z][a-z0-9+.-]*:)/i.exec(config.url)?.[1]?.toLowerCase() ?? ''
        const fromScheme = schemes[scheme]
        if (fromScheme === undefined) {
            throw new InvalidConnectionError(
                name,
                `has a URL starting with "${scheme || config.url.slice(0, 12)}", which names no database. Use postgres://, mysql://, mariadb:// or sqlite:.`,
            )
        }
        driver = fromScheme
        if (driver === 'sqlite') {
            let path = config.url.slice(scheme.length)
            if (path.startsWith('//')) path = path.slice(2)
            database = decodeURIComponent(path.split('?')[0] ?? '')
        } else {
            if (!URL.canParse(config.url))
                throw new InvalidConnectionError(
                    name,
                    'has a URL that cannot be read. Write it like postgres://user:secret@host:5432/name.',
                )
            const url = new URL(config.url)
            host = url.hostname ? decodeURIComponent(url.hostname) : host
            port = url.port ? Number(url.port) : port
            database = url.pathname.length > 1 ? decodeURIComponent(url.pathname.slice(1)) : database
            username = url.username ? decodeURIComponent(url.username) : username
            password = url.password ? decodeURIComponent(url.password) : password
            for (const [key, value] of url.searchParams) {
                if (key === 'sslmode' || key === 'ssl') {
                    const mode =
                        value === 'true' ? 'require' : value === 'false' ? 'disable' : value === 'verify-ca' ? 'verify-full' : value
                    if (!['prefer', 'require', 'verify-full', 'disable'].includes(mode)) {
                        throw new InvalidConnectionError(
                            name,
                            `has ${key}=${value} in its URL. Use prefer, require, verify-full or disable.`,
                        )
                    }
                    ssl = mode as SslMode
                } else options[key] = value
            }
        }
    }
    const defaults = driver === 'pgsql' ? { port: 5432, username: 'postgres' } : { port: 3306, username: 'root' }
    if (driver === 'sqlite') {
        const file = database === undefined || database === '' ? join('database', 'database.sqlite') : database
        database = file === ':memory:' || isAbsolute(file) ? file : join(basePath, file)
        host = ''
        port = 0
    }
    const resolvedHost = host ?? '127.0.0.1'
    return {
        name,
        driver,
        host: resolvedHost,
        port: port ?? defaults.port,
        database: database ?? 'mimar',
        username: username ?? (driver === 'sqlite' ? '' : defaults.username),
        password: password ?? '',
        poolMax: Math.max(1, Math.floor(config.poolMax ?? 10)),
        poolTimeoutMs: config.poolTimeout?.total('milliseconds') ?? 10_000,
        statementTimeoutMs: config.statementTimeout?.total('milliseconds') ?? 30_000,
        ssl: ssl ?? (driver === 'sqlite' || isLocalHost(resolvedHost) ? 'disable' : 'prefer'),
        options,
    }
}

export interface DatabaseManagerOptions {
    readonly config: DatabaseConfig
    readonly basePath: string
    /** Drivers beside the built-in ones, by name (a custom database; the conformance suite). */
    readonly drivers?: ReadonlyMap<string, DriverFactory>
    /** Publishes bound values on `mimar:db.query` (APP_DEBUG). */
    readonly debug?: boolean
}

/** The application's database connections. */
export class DatabaseManager {
    readonly #options: DatabaseManagerOptions
    readonly #connections = new Map<string, DatabaseConnection>()

    constructor(options: DatabaseManagerOptions) {
        this.#options = options
    }

    /** The name of the connection used when none is named. */
    get defaultName(): string {
        return this.#options.config.default
    }

    names(): string[] {
        return Object.keys(this.#options.config.connections)
    }

    /** A connection by name; the current unit of work's connection (`db.usingConnection`) or the default when omitted. */
    connection(name: string = ambientConnection() ?? this.defaultName): DatabaseConnection {
        const existing = this.#connections.get(name)
        if (existing !== undefined) return existing
        const settings = this.#options.config.connections[name]
        if (settings === undefined) throw new UnknownConnectionError(name, this.names())
        const resolved = resolveConnection(name, settings, this.#options.basePath)
        const driver = this.#driver(resolved.driver, name)
        const connection = new DatabaseConnection(name, resolved, driver, this.#options.debug ?? false)
        this.#connections.set(name, connection)
        return connection
    }

    #driver(driverName: string, connection: string): Driver {
        const factory = this.#options.drivers?.get(driverName) ?? builtInDriver(driverName)
        if (factory === undefined) {
            const known = ['sqlite', 'pgsql', 'mysql', 'mariadb', ...(this.#options.drivers?.keys() ?? [])]
            throw new InvalidConnectionError(
                connection,
                `uses the driver "${driverName}", which does not exist. Use ${known.slice(0, -1).join(', ')} or ${known.at(-1)}, or register one with app.db().extend().`,
            )
        }
        return factory()
    }

    /** Checks every connection without connecting: settings, drivers, driver packages. Returns the problems. */
    problems(): string[] {
        const found: string[] = []
        if (this.#options.config.connections[this.defaultName] === undefined) {
            found.push(
                `The default database connection is "${this.defaultName}", which is not configured. The connections are: ${this.names().join(', ')}.`,
            )
        }
        const require = createRequire(join(this.#options.basePath, 'package.json'))
        for (const name of this.names()) {
            try {
                const { driver } = this.connection(name)
                if (driver.packageName !== undefined) {
                    try {
                        require.resolve(driver.packageName)
                    } catch {
                        found.push(new MissingDriverPackageError(driver.name, driver.packageName).message)
                    }
                }
            } catch (error) {
                found.push((error as Error).message)
            }
        }
        return found
    }

    /**
     * Makes the connection `name` run on `pool`, opened and closed by someone else, with `settings` over its own: the
     * test harness shares one database among a process's tests this way. Returns the new connection.
     */
    async usePool(name: string, pool: Pool, settings: Partial<ResolvedConnection> = {}): Promise<DatabaseConnection> {
        const current = this.connection(name)
        const connection = new DatabaseConnection(name, { ...current.config, ...settings }, current.driver, this.#options.debug ?? false, {
            pool,
        })
        this.#connections.set(name, connection)
        await current.close()
        return connection
    }

    async close(): Promise<void> {
        const connections = [...this.#connections.values()]
        this.#connections.clear()
        await Promise.all(connections.map((connection) => connection.close()))
    }
}
