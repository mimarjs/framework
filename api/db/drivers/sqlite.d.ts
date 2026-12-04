import type { Connection, DatabaseFailure, Driver, QueryOptions, QueryResult, Row } from '../contract.ts';
/** The minimal surface of a SQLite handle, so the `better-sqlite3` adapter can share this code. */
export interface SqliteHandle {
    prepare(sql: string): SqliteStatement;
    exec(sql: string): void;
    close(): void;
}
export interface SqliteStatement {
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
export declare class SqliteConnection implements Connection {
    #private;
    constructor(handle: SqliteHandle, release: (connection: SqliteConnection, broken: boolean) => void);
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
/** The SQLite driver. `open` replaces `node:sqlite` (the tests run the same suite on `better-sqlite3`). */
export declare function sqliteDriver(open?: SqliteOpener, name?: string): Driver;
