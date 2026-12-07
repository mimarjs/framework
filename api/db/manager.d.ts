import diagnostics from 'node:diagnostics_channel';
import type { DatabaseConfig, DatabaseConnectionConfig } from '../config/index.ts';
import { MimarError } from '../errors/index.ts';
import type { Driver, DriverFactory, Grammar, IsolationLevel, Pool, QueryResult, ResolvedConnection, Row } from './contract.ts';
import { QueryBuilder } from './query/builder.ts';
import { type CompiledSql, type Sql } from './sql.ts';
/** What `mimar:db.query` publishes for each statement. */
export interface QueryEvent {
    readonly connection: string;
    /** The connection's driver: `sqlite`, `pgsql`, `mysql`, … */
    readonly driver: string;
    /** The first keyword: `select`, `insert`, `update`, `delete`, `begin`, … */
    readonly operation: string;
    readonly sql: string;
    /** How many values were bound. */
    readonly bindings: number;
    /** The bound values, only when APP_DEBUG is on. */
    readonly values?: readonly unknown[];
    readonly inTransaction: boolean;
    /** Rows returned, or rows changed by a write; set when the statement finishes. */
    rows: number;
    /** Set when the statement finishes. */
    durationMs: number;
}
/** Publishes start, end and error events for every statement: `mimar:db.query`. */
export declare const databaseQueryChannel: diagnostics.TracingChannel<QueryEvent, QueryEvent>;
/** The name of the connection the current unit of work uses when none is named. */
export declare function ambientConnection(): string | undefined;
/** Runs `work` with `name` as the current connection (`db.usingConnection()`). */
export declare function withConnection<T>(name: string, work: () => T): T;
export interface TransactionOptions {
    /** Runs the work again after a deadlock or serialization failure, up to this many times in all. Default 1. */
    attempts?: number;
    /** Where the database supports one. SQLite transactions are always serializable. */
    isolation?: IsolationLevel;
}
/** A transaction `hold()` opened for a test. */
export interface HeldTransaction {
    /** Runs a statement in it, unpublished. */
    run(query: Sql | CompiledSql): Promise<QueryResult>;
    /** Rolls back everything written in it and returns its connection to the pool. */
    rollback(): Promise<void>;
}
export interface DatabaseConnectionOptions {
    /** A pool opened elsewhere, used instead of opening one. Closing the connection leaves it open. */
    readonly pool?: Pool;
}
/** One named connection: its settings, its driver and, once used, its pool. */
export declare class DatabaseConnection {
    #private;
    readonly name: string;
    readonly config: ResolvedConnection;
    readonly driver: Driver;
    constructor(name: string, config: ResolvedConnection, driver: Driver, debug: boolean, options?: DatabaseConnectionOptions);
    get grammar(): Grammar;
    /** The pool, created on first use. */
    pool(): Promise<Pool>;
    /** Whether the pool has been created (`db:show` reports connections that were never used). */
    get opened(): boolean;
    compile(query: Sql | CompiledSql, helper?: string): CompiledSql;
    /** Whether the current unit of work is in a transaction of this connection (a test's held one does not count). */
    inTransaction(): boolean;
    /**
     * For tests (`refreshDatabase`): opens a transaction that every statement of this connection joins, from any unit
     * of work, until `rollback()`. Inside it `transaction()` makes a savepoint, whose after-commit callbacks run when it
     * is released, as they would after a commit. On PostgreSQL each other statement gets a savepoint of its own, so
     * that a failed one leaves the transaction usable, as it would leave the database outside one.
     */
    hold(): Promise<HeldTransaction>;
    /**
     * Runs `work` with every statement of this connection on one connection from the pool, so a session setting
     * (MySQL's `foreign_key_checks`, a SQLite pragma, a PostgreSQL advisory lock) applies to all of them. A transaction
     * opened inside runs on that connection too. Inside a transaction `work` simply runs: it is on one connection already.
     */
    dedicated<T>(work: () => T | Promise<T>): Promise<T>;
    /** Runs one statement: in the current transaction if there is one, else on a pooled connection. */
    run(query: Sql | CompiledSql, helper?: string): Promise<QueryResult>;
    /** Streams the rows of a query. Inside a transaction the rows are read in one go (the connection is shared). */
    cursor(query: Sql | CompiledSql): AsyncIterable<Row>;
    /**
     * Runs `work` in a transaction: committed when it returns, rolled back when it throws. Inside another transaction
     * on this connection it is a savepoint.
     */
    transaction<T>(work: () => T | Promise<T>, options?: TransactionOptions): Promise<T>;
    /** Runs `callback` after the outermost transaction commits, or now when there is none. Never after a rollback. */
    afterCommit(callback: () => unknown): Promise<void>;
    /**
     * Runs `work` on connections of its own, outside the open transactions of this unit of work. Under a test's held
     * transaction, outside the application's transactions is the held one; inside one of them, PostgreSQL and MySQL
     * use another connection, which does not see the test's rows.
     */
    outsideTransaction<T>(work: () => T | Promise<T>): Promise<T>;
    /** A query builder on a table of this connection: `db.connection('reporting').table('orders')`. */
    table<T extends object = Row>(name: string): QueryBuilder<T>;
    /** Forgets the columns read for `table` (every table when none is named), after the schema changed. */
    forgetColumns(table?: string): void;
    /** A table's columns, in order. Read once per table and kept: the builder lists them when a query names one that is not there. */
    columns(table: string): Promise<readonly string[]>;
    /** The server's version, for `db:show`. Opens a connection. */
    version(): Promise<string>;
    /** Closes the pool, unless it was opened elsewhere. */
    close(): Promise<void>;
}
/** Checks a table name given to `table()`. */
export declare function tableName(name: unknown): string;
/** The built-in drivers. A driver object is cheap: it imports its package when it first connects. */
export declare function builtInDriver(name: string): DriverFactory | undefined;
/** Thrown for a connection whose settings cannot be used; collected as startup problems. */
export declare class InvalidConnectionError extends MimarError {
    constructor(name: string, message: string);
}
/** Resolves one connection's settings: the URL, then the separate fields, then the driver's defaults. */
export declare function resolveConnection(name: string, config: DatabaseConnectionConfig, basePath: string): ResolvedConnection;
export interface DatabaseManagerOptions {
    readonly config: DatabaseConfig;
    readonly basePath: string;
    /** Drivers beside the built-in ones, by name (a custom database; the conformance suite). */
    readonly drivers?: ReadonlyMap<string, DriverFactory>;
    /** Publishes bound values on `mimar:db.query` (APP_DEBUG). */
    readonly debug?: boolean;
}
/** The application's database connections. */
export declare class DatabaseManager {
    #private;
    constructor(options: DatabaseManagerOptions);
    /** The name of the connection used when none is named. */
    get defaultName(): string;
    names(): string[];
    /** A connection by name; the current unit of work's connection (`db.usingConnection`) or the default when omitted. */
    connection(name?: string): DatabaseConnection;
    /** Checks every connection without connecting: settings, drivers, driver packages. Returns the problems. */
    problems(): string[];
    /**
     * Makes the connection `name` run on `pool`, opened and closed by someone else, with `settings` over its own: the
     * test harness shares one database among a process's tests this way. Returns the new connection.
     */
    usePool(name: string, pool: Pool, settings?: Partial<ResolvedConnection>): Promise<DatabaseConnection>;
    close(): Promise<void>;
}
