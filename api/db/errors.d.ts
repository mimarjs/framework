import { MimarError } from '../errors/index.ts';
import type { DatabaseFailure, DatabaseFailureKind, ResolvedConnection } from './contract.ts';
/** Where a connection points, for messages: never its password. */
export declare function describeConnection(config: ResolvedConnection): string;
/** A database could not be reached. */
export declare class DatabaseUnavailableError extends MimarError {
    constructor(config: ResolvedConnection, cause: unknown);
}
/** No connection became free in time. */
export declare class PoolTimeoutError extends MimarError {
    constructor(connection: string, timeoutMs: number, max: number);
}
/** A configured driver needs a package that is not installed. */
export declare class MissingDriverPackageError extends MimarError {
    constructor(driver: string, packageName: string);
}
/** A connection name that is not configured. */
export declare class UnknownConnectionError extends MimarError {
    constructor(name: string, known: readonly string[]);
}
/** A feature the current database does not have. */
export declare class UnsupportedByDatabaseError extends MimarError {
    constructor(feature: string, database: string, alternative: string);
}
/** A statement failed. `kind` says how; `sql` is the statement (its values are never included). */
export declare class QueryError extends MimarError {
    readonly kind: DatabaseFailureKind;
    readonly databaseCode: string;
    readonly sql: string;
    constructor(failure: DatabaseFailure, sql: string, connection: string, cause: unknown);
}
/** A unique index refused a value: the row already exists. */
export declare class UniqueConstraintError extends QueryError {
}
/** Raised by `db.transaction` callers that read the transaction outside one. */
export declare class TransactionClosedError extends MimarError {
    constructor();
}
/** A query builder call that cannot make a valid query: an unknown operator, a negative limit, rows that do not match. */
export declare class InvalidQueryError extends MimarError {
    constructor(message: string);
}
/** `firstOrFail()` or `sole()` found no row. Renders as 404. */
export declare class RecordNotFoundError extends MimarError {
    readonly table: string;
    constructor(table: string);
}
/** `sole()` found more than one row. */
export declare class MultipleRecordsFoundError extends MimarError {
    readonly table: string;
    constructor(table: string);
}
/** `update()` or `delete()` without a where clause, and without `.all()`. */
export declare class UnscopedWriteError extends MimarError {
    constructor(operation: string, table: string);
}
/** A query named a column its table does not have. The message lists the columns there are. */
export declare class UnknownColumnError extends MimarError {
    /** The column named in the database's message, when it gives one. */
    readonly column: string | undefined;
    /** Each table of the query, with its columns. */
    readonly tables: Readonly<Record<string, readonly string[]>>;
    constructor(column: string | undefined, tables: Readonly<Record<string, readonly string[]>>, cause: QueryError);
}
