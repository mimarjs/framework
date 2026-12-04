import type { Connection, DatabaseFailure, Driver, QueryOptions, QueryResult, Row } from '../contract.ts';
/** The minimal surface of a SQLite handle, so the `better-sqlite3` adapter can share this code. */
export interface SqliteHandle {
    prepare(sql: string): SqliteStatement;
    exec(sql: string): void;
    close(): void;
}
export interface SqliteStatement {
    /** Reads every integer as a bigint (the driver turns safe ones back into numbers). */
    setReadBigInts(enabled: boolean): void;
    columns(): {
        name: string;
        type: string | null;
    }[];
    all(...values: unknown[]): unknown[];
    run(...values: unknown[]): {
        changes: number | bigint;
        lastInsertRowid: number | bigint;
    };
    iterate(...values: unknown[]): Iterable<unknown>;
}
/** Counts schema changes made through a pool's connections, so each connection knows when its statements are stale. */
export interface SchemaGeneration {
    value: number;
}
export declare class SqliteConnection implements Connection {
    #private;
    constructor(handle: SqliteHandle, release: (connection: SqliteConnection, broken: boolean) => void, schema?: SchemaGeneration);
    get handle(): SqliteHandle;
    query(sql: string, bindings: readonly unknown[], options?: QueryOptions): Promise<QueryResult>;
    stream(sql: string, bindings: readonly unknown[], options?: QueryOptions): AsyncIterable<Row>;
    /** Runs several statements separated by semicolons, without results (a schema dump). */
    exec(sql: string): void;
    release(broken?: boolean): void;
    close(): void;
}
/** Opens a handle: `node:sqlite` by default, another implementation (the `better-sqlite3` adapter) when given. */
export type SqliteOpener = (path: string, options: {
    readOnly: boolean;
    timeoutMs: number;
}) => SqliteHandle;
export declare function classifySqlite(error: unknown): DatabaseFailure;
export interface SqliteDriverOptions {
    /** Loads another SQLite implementation than `node:sqlite` (the `better-sqlite3` adapter). */
    readonly load?: () => Promise<SqliteOpener>;
    /** The package `load` imports, checked at startup. */
    readonly packageName?: string;
}
/** The SQLite driver, on `node:sqlite` unless `load` gives another implementation. */
export declare function sqliteDriver(options?: SqliteDriverOptions): Driver;
