import { type DatabaseConnection } from '../db/index.ts';
import type { Blueprint } from '../schema/index.ts';
import type { Clock } from '../support/index.ts';
import { type SessionData } from './session.ts';
import type { SessionStore } from './stores.ts';
export interface DatabaseSessionStoreOptions {
    /** The connection to use, looked up on every call (tests point a connection at another database between them). */
    readonly connection: () => DatabaseConnection;
    readonly table: string;
    /** How long a session lives after its last request. */
    readonly lifetime: Temporal.Duration;
    readonly clock: Clock;
}
/** Sessions in a database table, shared by every process that uses the database. */
export declare class DatabaseSessionStore implements SessionStore {
    #private;
    constructor(options: DatabaseSessionStoreOptions);
    /**
     * Whether the table exists: false only when the database answered that it does not, null when the database could
     * not be asked (it is down, or refused the query for another reason).
     */
    tableExists(): Promise<boolean | null>;
    read(id: string): Promise<SessionData | null>;
    write(id: string, data: SessionData): Promise<void>;
    destroy(id: string): Promise<void>;
    /** Runs `work` in a transaction that holds the session's row, so a save from another process waits for this one. */
    lock<R>(id: string, work: () => Promise<R>): Promise<R>;
    prune(): Promise<number>;
}
/** The columns of the sessions table. */
export declare function sessionColumns(table: Blueprint): void;
/**
 * Makes the table the `database` session driver uses (SESSION_TABLE, `sessions` by default) on SESSION_CONNECTION, or
 * on the migration's connection when that is unset. Call it in a migration: `await session.createTable()`.
 */
export declare function createSessionTable(): Promise<void>;
