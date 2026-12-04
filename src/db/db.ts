// The `db` helper: raw SQL, transactions and connections for the current unit of work. Every method finds the
// application through the scope, so it works anywhere inside a request, command, job or test.
import { scope } from '../scope/index.ts'
import type { QueryResult, Row } from './contract.ts'
import { type DatabaseConnection, DatabaseManager, tableName, type TransactionOptions, withConnection } from './manager.ts'
import { QueryBuilder } from './query/builder.ts'
import { emptyState } from './query/state.ts'
import type { Sql } from './sql.ts'

function manager(helper: string): DatabaseManager {
    return scope(helper).app.resolve(DatabaseManager)
}

function current(helper: string, name?: string): DatabaseConnection {
    return manager(helper).connection(name)
}

export interface DatabaseTransactionOptions extends TransactionOptions {
    /** The connection to open the transaction on. Default: the current one. */
    connection?: string
}

export const db = Object.freeze({
    /**
     * A query builder on a table: `await db.table('posts').where('votes', '>', 100).latest().get()`. The connection is
     * the current one when the query runs, so a builder can be made once and run anywhere.
     */
    table: <T extends object = Row>(name: string): QueryBuilder<T> =>
        new QueryBuilder<T>({ runner: () => current('db.table()') }, { ...emptyState, from: { type: 'table', name: tableName(name) } }),

    /** Runs a query and returns its rows: `await db.select<{ id: number }>(sql\`select id from posts where …\`)`. */
    select: async <T extends object = Row>(query: Sql): Promise<T[]> =>
        (await current('db.select()').run(query, 'db.select()')).rows as T[],

    /** The first row of a query, or `null`. */
    selectOne: async <T extends object = Row>(query: Sql): Promise<T | null> =>
        ((await current('db.selectOne()').run(query, 'db.selectOne()')).rows[0] as T | undefined) ?? null,

    /** Runs a statement and returns the number of rows it changed. */
    execute: async (query: Sql): Promise<number> => (await current('db.execute()').run(query, 'db.execute()')).affected,

    /** Runs a statement and returns the whole result: rows, changed rows and the inserted id. */
    statement: (query: Sql): Promise<QueryResult> => current('db.statement()').run(query, 'db.statement()'),

    /** Streams the rows of a query: `for await (const row of db.cursor(sql\`…\`))`. */
    cursor: <T extends object = Row>(query: Sql): AsyncIterable<T> => current('db.cursor()').cursor(query) as AsyncIterable<T>,

    /**
     * Runs `work` in a transaction: committed when it returns, rolled back when it throws. Nested calls are savepoints.
     * `{ attempts: 3 }` retries after a deadlock or serialization failure.
     */
    transaction: <T>(work: () => T | Promise<T>, options: DatabaseTransactionOptions = {}): Promise<T> =>
        current('db.transaction()', options.connection).transaction(work, options),

    /** Runs `callback` after the current transaction commits (now when there is none); never after a rollback. */
    afterCommit: (callback: () => unknown): Promise<void> => current('db.afterCommit()').afterCommit(callback),

    /** Runs `work` outside the open transaction, on a connection of its own: a row that must survive a rollback. */
    outsideTransaction: <T>(work: () => T | Promise<T>): Promise<T> => current('db.outsideTransaction()').outsideTransaction(work),

    /** Whether a transaction is open on the current connection. */
    inTransaction: (): boolean => current('db.inTransaction()').inTransaction(),

    /** Runs `work` with `name` as the current connection: every query inside it, at any depth, uses that connection. */
    usingConnection: <T>(name: string, work: () => T): T => {
        current('db.usingConnection()', name)
        return withConnection(name, work)
    },

    /** A connection by name, or the current one. */
    connection: (name?: string): DatabaseConnection => current('db.connection()', name),
})
