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
