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
