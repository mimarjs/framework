// The database module's errors. Each says what happened, where, and what to do.
import { MimarError } from '../errors/index.ts'
import type { DatabaseFailure, DatabaseFailureKind, ResolvedConnection } from './contract.ts'

/** Where a connection points, for messages: never its password. */
export function describeConnection(config: ResolvedConnection): string {
    if (config.driver === 'sqlite') return config.database === ':memory:' ? 'an in-memory SQLite database' : config.database
    return `${config.host}${config.host.startsWith('/') ? '' : `:${config.port}`}/${config.database}`
}

/** A database could not be reached. */
export class DatabaseUnavailableError extends MimarError {
    constructor(config: ResolvedConnection, cause: unknown) {
        super(
            'E_DATABASE_UNAVAILABLE',
            `The database connection "${config.name}" could not reach ${describeConnection(config)}: ${((cause as Error)?.message ?? String(cause)).replace(/\.$/, '')}. Check that the database server is running and that DATABASE_URL (or DB_HOST, DB_PORT, DB_DATABASE, DB_USERNAME, DB_PASSWORD) points at it.`,
            { cause, status: 503 },
        )
    }
}

/** No connection became free in time. */
export class PoolTimeoutError extends MimarError {
    constructor(connection: string, timeoutMs: number, max: number) {
        super(
            'E_POOL_TIMEOUT',
            `No connection of "${connection}" became free within ${timeoutMs} ms (the pool holds ${max}). Something is holding connections: a long transaction, or work awaited inside one. Raise DB_POOL_MAX or DB_POOL_TIMEOUT only once you know which.`,
            { status: 503 },
        )
    }
}

/** A configured driver needs a package that is not installed. */
export class MissingDriverPackageError extends MimarError {
    constructor(driver: string, packageName: string) {
        super(
            'E_MISSING_DRIVER_PACKAGE',
            `The ${driver} database driver needs the "${packageName}" package, which is not installed. Install it: npm install ${packageName}`,
        )
    }
}

/** A connection name that is not configured. */
export class UnknownConnectionError extends MimarError {
    constructor(name: string, known: readonly string[]) {
        super(
            'E_UNKNOWN_CONNECTION',
            `There is no database connection named "${name}". The connections are: ${known.join(', ')}. Add one in config/database.ts.`,
        )
    }
}

/** A feature the current database does not have. */
export class UnsupportedByDatabaseError extends MimarError {
    constructor(feature: string, database: string, alternative: string) {
        super('E_UNSUPPORTED_BY_DATABASE', `${feature} is not supported by ${database}. ${alternative}`)
    }
}

/** A statement failed. `kind` says how; `sql` is the statement (its values are never included). */
export class QueryError extends MimarError {
    readonly kind: DatabaseFailureKind
    readonly databaseCode: string
    readonly sql: string

    constructor(failure: DatabaseFailure, sql: string, connection: string, cause: unknown) {
        super(
            failure.kind === 'unique' ? 'E_UNIQUE_VIOLATION' : 'E_QUERY_FAILED',
            `${failure.message}\n  Connection: ${connection}\n  SQL: ${sql.length > 500 ? `${sql.slice(0, 500)}…` : sql}`,
            { cause, context: { connection, databaseCode: failure.code } },
        )
        this.kind = failure.kind
        this.databaseCode = failure.code
        this.sql = sql
    }
}

/** A unique index refused a value: the row already exists. */
export class UniqueConstraintError extends QueryError {}

/** Raised by `db.transaction` callers that read the transaction outside one. */
export class TransactionClosedError extends MimarError {
    constructor() {
        super(
            'E_TRANSACTION_CLOSED',
            'A query ran on a transaction that has already finished. Await every query inside the db.transaction() callback before it returns.',
        )
    }
}

/** A query builder call that cannot make a valid query: an unknown operator, a negative limit, rows that do not match. */
export class InvalidQueryError extends MimarError {
    constructor(message: string) {
        super('E_INVALID_QUERY', message)
    }
}

/** `firstOrFail()` or `sole()` found no row. Renders as 404. */
export class RecordNotFoundError extends MimarError {
    readonly table: string

    constructor(table: string) {
        super('E_RECORD_NOT_FOUND', `No row of "${table}" matches the query.`, { status: 404, context: { table } })
        this.table = table
    }
}

/** `sole()` found more than one row. */
export class MultipleRecordsFoundError extends MimarError {
    readonly table: string

    constructor(table: string) {
        super(
            'E_MULTIPLE_RECORDS',
            `sole() expected one row of "${table}" and found more. Narrow the query, or use first() when any matching row will do.`,
            { context: { table } },
        )
        this.table = table
    }
}

/** `update()` or `delete()` without a where clause, and without `.all()`. */
export class UnscopedWriteError extends MimarError {
    constructor(operation: string, table: string) {
        super(
            'E_UNSCOPED_WRITE',
            `${operation} has no where clause, so it would change every row of "${table}". Add a where(), or call all() first to say that every row is meant: db.table('${table}').all().${operation}`,
        )
    }
}

/** A query named a column its table does not have. The message lists the columns there are. */
export class UnknownColumnError extends MimarError {
    /** The column named in the database's message, when it gives one. */
    readonly column: string | undefined
    /** Each table of the query, with its columns. */
    readonly tables: Readonly<Record<string, readonly string[]>>

    constructor(column: string | undefined, tables: Readonly<Record<string, readonly string[]>>, cause: QueryError) {
        const listed = Object.entries(tables).map(([table, columns]) => `\n  "${table}" has: ${columns.join(', ')}`)
        super(
            'E_UNKNOWN_COLUMN',
            `${column === undefined ? 'The query names a column that does not exist.' : `There is no column "${column}".`}${listed.join('')}\n  SQL: ${cause.sql.length > 500 ? `${cause.sql.slice(0, 500)}…` : cause.sql}`,
            { cause, context: { column, tables: Object.keys(tables) } },
        )
        this.column = column
        this.tables = tables
    }
}
