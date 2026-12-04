// The SQLite driver, on Node's built-in `node:sqlite`. Its API is synchronous; each call is short, so it is wrapped in
// promises rather than moved to a thread. A file database has one writer connection and a few read-only connections
// (WAL lets readers run while the writer holds a transaction); an in-memory database is a single connection, since
// each connection to `:memory:` would be a different database.
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync, type StatementSync } from 'node:sqlite'
import { type BindStyle, bindValue, familyOf, readColumn, safeInteger, type ValueFamily } from '../codec.ts'
import type {
    AcquireOptions,
    Connection,
    DatabaseFailure,
    Driver,
    Pool,
    QueryOptions,
    QueryResult,
    ResolvedConnection,
    Row,
} from '../contract.ts'
import { DatabaseUnavailableError } from '../errors.ts'
import { SqliteGrammar } from '../grammars/sqlite.ts'
import { GenericPool } from '../pool.ts'

const style: BindStyle = { booleans: 'integer', bigints: 'native', instants: 'text', binary: 'buffer' }

/** Prepared statements kept per connection. */
const statementCacheSize = 200

interface Prepared {
    readonly statement: StatementSync
    readonly families: readonly ValueFamily[] | null
    readonly names: readonly string[]
    /** The keys a result row has: the names, each once. */
    readonly keys: ReadonlySet<string>
    /** An insert: its row id is reported. */
    readonly inserts: boolean
    /** An insert, update or delete with `returning`: its rows are the changed rows. */
    readonly writes: boolean
}

/** The minimal surface of a SQLite handle, so the `better-sqlite3` adapter can share this code. */
export interface SqliteHandle {
    prepare(sql: string): SqliteStatement
    exec(sql: string): void
    close(): void
}

export interface SqliteStatement {
    /** Reads every integer as a bigint (the driver turns safe ones back into numbers). */
    setReadBigInts(enabled: boolean): void
    columns(): { name: string; type: string | null }[]
    all(...values: unknown[]): unknown[]
    run(...values: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint }
    iterate(...values: unknown[]): Iterable<unknown>
}

/** Counts schema changes made through a pool's connections, so each connection knows when its statements are stale. */
export interface SchemaGeneration {
    value: number
}

export class SqliteConnection implements Connection {
    readonly #handle: SqliteHandle
    readonly #statements = new Map<string, Prepared>()
    readonly #release: (connection: SqliteConnection, broken: boolean) => void
    readonly #schema: SchemaGeneration
    #seen: number

    constructor(
        handle: SqliteHandle,
        release: (connection: SqliteConnection, broken: boolean) => void,
        schema: SchemaGeneration = { value: 0 },
    ) {
        this.#handle = handle
        this.#release = release
        this.#schema = schema
        this.#seen = schema.value
    }

    get handle(): SqliteHandle {
        return this.#handle
    }

    #prepare(sql: string): Prepared {
        // A statement prepared before a schema change keeps the old column names and types: start again.
        if (this.#seen !== this.#schema.value) {
            this.#statements.clear()
            this.#seen = this.#schema.value
        }
        if (/^\s*(create|alter|drop)\b/i.test(sql)) {
            this.#schema.value++
            this.#seen = this.#schema.value
        }
        const cached = this.#statements.get(sql)
        if (cached !== undefined) {
            this.#statements.delete(sql)
            this.#statements.set(sql, cached)
            return cached
        }
        const statement = this.#handle.prepare(sql) as unknown as StatementSync
        statement.setReadBigInts(true)
        const prepared = describe(sql, statement)
        this.#statements.set(sql, prepared)
        if (this.#statements.size > statementCacheSize) this.#statements.delete(this.#statements.keys().next().value!)
        return prepared
    }

    async query(sql: string, bindings: readonly unknown[], options: QueryOptions = {}): Promise<QueryResult> {
        options.signal?.throwIfAborted()
        const prepared = this.#prepare(sql)
        const values = bindings.map((value, index) => bindValue(value, index, style)) as never[]
        if (prepared.families === null) {
            const result = prepared.statement.run(...values)
            return {
                rows: [],
                affected: Number(result.changes),
                insertId: prepared.inserts ? (safeInteger(result.lastInsertRowid) as number | bigint) : null,
            }
        }
        const raw = prepared.statement.all(...values) as Row[]
        const current = raw.length > 0 ? this.#current(sql, prepared, raw[0]!) : prepared
        const rows = raw.map((row) => convertRow(row, current))
        return { rows, affected: prepared.writes ? rows.length : 0, insertId: null }
    }

    async *stream(sql: string, bindings: readonly unknown[], options: QueryOptions = {}): AsyncIterable<Row> {
        options.signal?.throwIfAborted()
        const prepared = this.#prepare(sql)
        const values = bindings.map((value, index) => bindValue(value, index, style)) as never[]
        let current: Prepared | null = null
        for (const row of prepared.statement.iterate(...values) as Iterable<Row>) {
            options.signal?.throwIfAborted()
            current ??= this.#current(sql, prepared, row)
            yield convertRow(row, current)
        }
    }

    /**
     * The statement's description, read again when a row's columns are not the ones it was prepared with: another
     * connection or process changed the table, and SQLite prepared the statement again when it ran.
     */
    #current(sql: string, prepared: Prepared, row: Row): Prepared {
        const keys = Object.keys(row)
        if (keys.length === prepared.keys.size && keys.every((key) => prepared.keys.has(key))) return prepared
        const fresh = describe(sql, prepared.statement)
        this.#statements.set(sql, fresh)
        return fresh
    }

    /** Runs several statements separated by semicolons, without results (a schema dump). */
    exec(sql: string): void {
        this.#handle.exec(sql)
    }

    release(broken = false): void {
        this.#release(this, broken)
    }

    close(): void {
        this.#statements.clear()
        this.#handle.close()
    }
}

function describe(sql: string, statement: StatementSync): Prepared {
    const columns = statement.columns()
    const names = columns.map((column) => column.name)
    return {
        statement,
        families: columns.length === 0 ? null : columns.map((column) => familyOf(column.type)),
        names,
        keys: new Set(names),
        inserts: /^\s*(insert|replace)\b/i.test(sql),
        writes: /^\s*(insert|update|delete|replace)\b/i.test(sql),
    }
}

function convertRow(row: Row, prepared: Prepared): Row {
    const converted: Row = {}
    const families = prepared.families!
    for (let index = 0; index < prepared.names.length; index++) {
        const name = prepared.names[index]!
        converted[name] = readColumn(name, row[name], families[index]!)
    }
    return converted
}

/** Opens a handle: `node:sqlite` by default, another implementation (the `better-sqlite3` adapter) when given. */
export type SqliteOpener = (path: string, options: { readOnly: boolean; timeoutMs: number }) => SqliteHandle

const openBuiltIn: SqliteOpener = (path, options) =>
    new DatabaseSync(path, { readOnly: options.readOnly, timeout: options.timeoutMs }) as unknown as SqliteHandle

class SqlitePool implements Pool {
    readonly #writer: GenericPool<SqliteConnection>
    readonly #readers: GenericPool<SqliteConnection> | null
    #initialized: Promise<void> | null = null

    constructor(config: ResolvedConnection, open: SqliteOpener) {
        const schema: SchemaGeneration = { value: 0 }
        const memory = config.database === ':memory:' || config.database === ''
        if (!memory) mkdirSync(dirname(config.database), { recursive: true })
        const connect = (readOnly: boolean, pool: () => GenericPool<SqliteConnection>) => async () => {
            let handle: SqliteHandle
            try {
                handle = open(memory ? ':memory:' : config.database, { readOnly, timeoutMs: 5000 })
            } catch (error) {
                throw new DatabaseUnavailableError(config, error)
            }
            if (!readOnly) {
                if (!memory) handle.exec('pragma journal_mode = wal')
                handle.exec('pragma foreign_keys = on')
            }
            return new SqliteConnection(handle, (connection, broken) => pool().release(connection, broken), schema)
        }
        const destroy = (connection: SqliteConnection) => connection.close()
        this.#writer = new GenericPool({
            name: config.name,
            max: 1,
            timeoutMs: config.poolTimeoutMs,
            create: connect(false, () => this.#writer),
            destroy,
        })
        this.#readers = memory
            ? null
            : new GenericPool({
                  name: config.name,
                  max: Math.max(1, Math.min(config.poolMax, 4)),
                  timeoutMs: config.poolTimeoutMs,
                  create: connect(true, () => this.#readers!),
                  destroy,
              })
    }

    async acquire(options: AcquireOptions = {}): Promise<SqliteConnection> {
        if (options.write !== false || this.#readers === null) return this.#writer.acquire(options.signal)
        // A read-only connection cannot create the file or switch it to WAL: the writer does that once, first.
        this.#initialized ??= this.#writer.acquire(options.signal).then((connection) => connection.release())
        try {
            await this.#initialized
        } catch (error) {
            this.#initialized = null
            throw error
        }
        return this.#readers.acquire(options.signal)
    }

    stats() {
        const writer = this.#writer.stats()
        const readers = this.#readers?.stats() ?? { open: 0, idle: 0, waiting: 0 }
        return { open: writer.open + readers.open, idle: writer.idle + readers.idle, waiting: writer.waiting + readers.waiting }
    }

    async close(): Promise<void> {
        await Promise.all([this.#writer.close(), this.#readers?.close()])
    }
}

const codes: Record<number, DatabaseFailure['kind']> = {
    1555: 'unique',
    2067: 'unique',
    787: 'foreignKey',
    1299: 'notNull',
    275: 'check',
    5: 'lockTimeout',
    6: 'lockTimeout',
    517: 'lockTimeout',
    14: 'connection',
}

/** Extended result codes by name, as `better-sqlite3` reports them. */
const names: Record<string, DatabaseFailure['kind']> = {
    SQLITE_CONSTRAINT_UNIQUE: 'unique',
    SQLITE_CONSTRAINT_PRIMARYKEY: 'unique',
    SQLITE_CONSTRAINT_FOREIGNKEY: 'foreignKey',
    SQLITE_CONSTRAINT_NOTNULL: 'notNull',
    SQLITE_CONSTRAINT_CHECK: 'check',
    SQLITE_BUSY: 'lockTimeout',
    SQLITE_LOCKED: 'lockTimeout',
    SQLITE_CANTOPEN: 'connection',
}

export function classifySqlite(error: unknown): DatabaseFailure {
    const failure = error as { errcode?: number; code?: string; message?: string }
    const message = failure?.message ?? String(error)
    const errcode = typeof failure?.errcode === 'number' ? failure.errcode : (error as { rawCode?: number })?.rawCode
    let kind: DatabaseFailure['kind'] =
        errcode !== undefined ? (codes[errcode] ?? 'other') : typeof failure?.code === 'string' ? (names[failure.code] ?? 'other') : 'other'
    if (kind === 'other') {
        if (/no such table/i.test(message)) kind = 'unknownTable'
        else if (/no such column|has no column named/i.test(message)) kind = 'unknownColumn'
        else if (/syntax error|incomplete input/i.test(message)) kind = 'syntax'
        else if (/UNIQUE constraint failed/.test(message)) kind = 'unique'
        else if (/FOREIGN KEY constraint failed/.test(message)) kind = 'foreignKey'
        else if (/NOT NULL constraint failed/.test(message)) kind = 'notNull'
    }
    return { kind, code: errcode !== undefined ? `SQLITE_${errcode}` : (failure?.code ?? 'SQLITE'), message }
}

export interface SqliteDriverOptions {
    /** Loads another SQLite implementation than `node:sqlite` (the `better-sqlite3` adapter). */
    readonly load?: () => Promise<SqliteOpener>
    /** The package `load` imports, checked at startup. */
    readonly packageName?: string
}

/** The SQLite driver, on `node:sqlite` unless `load` gives another implementation. */
export function sqliteDriver(options: SqliteDriverOptions = {}): Driver {
    return {
        name: 'sqlite',
        grammar: new SqliteGrammar(),
        singleWriter: true,
        ...(options.packageName !== undefined ? { packageName: options.packageName } : {}),
        connect: async (config) => new SqlitePool(config, options.load ? await options.load() : openBuiltIn),
        classify: classifySqlite,
        async version(connection) {
            const { rows } = await connection.query('select sqlite_version() as version', [])
            return `SQLite ${String(rows[0]?.version ?? '')}`
        },
    }
}
