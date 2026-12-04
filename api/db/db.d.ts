import type { QueryResult, Row } from './contract.ts';
import { type DatabaseConnection, type TransactionOptions } from './manager.ts';
import { QueryBuilder } from './query/builder.ts';
import type { Sql } from './sql.ts';
export interface DatabaseTransactionOptions extends TransactionOptions {
    /** The connection to open the transaction on. Default: the current one. */
    connection?: string;
}
export declare const db: Readonly<{
    /**
     * A query builder on a table: `await db.table('posts').where('votes', '>', 100).latest().get()`. The connection is
     * the current one when the query runs, so a builder can be made once and run anywhere.
     */
    table: <T extends object = Row>(name: string) => QueryBuilder<T>;
    /** Runs a query and returns its rows: `await db.select<{ id: number }>(sql\`select id from posts where …\`)`. */
    select: <T extends object = Row>(query: Sql) => Promise<T[]>;
    /** The first row of a query, or `null`. */
    selectOne: <T extends object = Row>(query: Sql) => Promise<T | null>;
    /** Runs a statement and returns the number of rows it changed. */
    execute: (query: Sql) => Promise<number>;
    /** Runs a statement and returns the whole result: rows, changed rows and the inserted id. */
    statement: (query: Sql) => Promise<QueryResult>;
    /** Streams the rows of a query: `for await (const row of db.cursor(sql\`…\`))`. */
    cursor: <T extends object = Row>(query: Sql) => AsyncIterable<T>;
    /**
     * Runs `work` in a transaction: committed when it returns, rolled back when it throws. Nested calls are savepoints.
     * `{ attempts: 3 }` retries after a deadlock or serialization failure.
     */
    transaction: <T>(work: () => T | Promise<T>, options?: DatabaseTransactionOptions) => Promise<T>;
    /** Runs `callback` after the current transaction commits (now when there is none); never after a rollback. */
    afterCommit: (callback: () => unknown) => Promise<void>;
    /** Runs `work` outside the open transaction, on a connection of its own: a row that must survive a rollback. */
    outsideTransaction: <T>(work: () => T | Promise<T>) => Promise<T>;
    /** Whether a transaction is open on the current connection. */
    inTransaction: () => boolean;
    /** Runs `work` with `name` as the current connection: every query inside it, at any depth, uses that connection. */
    usingConnection: <T>(name: string, work: () => T) => T;
    /** A connection by name, or the current one. */
    connection: (name?: string) => DatabaseConnection;
}>;
