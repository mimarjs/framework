// The `database` session driver: one row per session in the table `session.createTable()` makes, with the signed-in
// user's id and the client's address and browser. A session expires SESSION_LIFETIME after its last request, counted
// from the row's `last_activity`, so shortening the lifetime applies to sessions already stored. Saves from several
// processes are serialized with a lock on the session's row.
import { ConfigRepository } from '../config/index.ts'
import { type DatabaseConnection, QueryError } from '../db/index.ts'
import { MimarError } from '../errors/index.ts'
import { requestSlot } from '../http/index.ts'
import type { Blueprint } from '../schema/index.ts'
import { schema } from '../schema/index.ts'
import { currentApplication } from '../scope/index.ts'
import type { Clock } from '../support/index.ts'
import { milliseconds } from '../time/index.ts'
import { type SessionData, userSessionKey } from './session.ts'
import type { SessionStore } from './stores.ts'

export interface DatabaseSessionStoreOptions {
    /** The connection to use, looked up on every call (tests point a connection at another database between them). */
    readonly connection: () => DatabaseConnection
    readonly table: string
    /** How long a session lives after its last request. */
    readonly lifetime: Temporal.Duration
    readonly clock: Clock
}

/** The `user_agent` column keeps at most this many characters of the header. */
const userAgentLimit = 1000

/** The signed-in user's id, for the user_id column: a whole number, as the column holds; null for a guest or another kind of key. */
function userIdOf(data: SessionData): number | null {
    const login = data[userSessionKey]
    const id = login !== null && typeof login === 'object' ? (login as { id?: unknown }).id : undefined
    return typeof id === 'number' && Number.isSafeInteger(id) ? id : null
}

/** Sessions in a database table, shared by every process that uses the database. */
export class DatabaseSessionStore implements SessionStore {
    readonly #connection: () => DatabaseConnection
    readonly #table: string
    readonly #lifetime: number
    readonly #clock: Clock

    constructor(options: DatabaseSessionStoreOptions) {
        this.#connection = options.connection
        this.#table = options.table
        this.#lifetime = Math.floor(milliseconds(options.lifetime) / 1000)
        this.#clock = options.clock
    }

    #rows() {
        return this.#connection().table<{ id: string; payload: string }>(this.#table)
    }

    #now(): number {
        return Math.floor(this.#clock.now().epochMilliseconds / 1000)
    }

    /** Runs statements on the table; when the table does not exist, the error says how to make it. */
    async #run<R>(work: () => Promise<R>): Promise<R> {
        try {
            return await work()
        } catch (error) {
            if (!(error instanceof QueryError) || error.kind !== 'unknownTable') throw error
            throw new MimarError(
                'E_NO_SESSION_TABLE',
                `The database session driver keeps sessions in the table "${this.#table}", which does not exist. Make it with a migration that calls await session.createTable() (session from mimarjs/session), then run npx mimar migrate; or keep sessions elsewhere: SESSION_DRIVER=file.`,
                { cause: error },
            )
        }
    }

    /**
     * Whether the table exists: false only when the database answered that it does not, null when the database could
     * not be asked (it is down, or refused the query for another reason).
     */
    async tableExists(): Promise<boolean | null> {
        try {
            await this.#rows().select('id').first()
            return true
        } catch (error) {
            return error instanceof QueryError && error.kind === 'unknownTable' ? false : null
        }
    }

    async read(id: string): Promise<SessionData | null> {
        const row = await this.#run(() =>
            this.#rows()
                .select('payload')
                .where('id', id)
                .where('last_activity', '>', this.#now() - this.#lifetime)
                .first(),
        )
        if (row === null || row === undefined) return null
        try {
            const data: unknown = JSON.parse(String(row.payload))
            return data !== null && typeof data === 'object' && !Array.isArray(data) ? (data as SessionData) : null
        } catch {
            return null
        }
    }

    async write(id: string, data: SessionData): Promise<void> {
        const request = requestSlot.get()
        const values = {
            id,
            user_id: userIdOf(data),
            payload: JSON.stringify(data),
            last_activity: this.#now(),
            ip_address: request?.ip ?? null,
            user_agent: request?.header('user-agent')?.slice(0, userAgentLimit) ?? null,
        }
        await this.#run(() => this.#rows().upsert(values, 'id', ['user_id', 'payload', 'last_activity', 'ip_address', 'user_agent']))
    }

    async destroy(id: string): Promise<void> {
        await this.#run(() => this.#rows().where('id', id).delete())
    }

    /** Runs `work` in a transaction that holds the session's row, so a save from another process waits for this one. */
    lock<R>(id: string, work: () => Promise<R>): Promise<R> {
        return this.#connection().transaction(async () => {
            await this.#run(() => this.#rows().select('id').where('id', id).lockForUpdate().first())
            return work()
        })
    }

    prune(): Promise<number> {
        return this.#run(() =>
            this.#rows()
                .where('last_activity', '<=', this.#now() - this.#lifetime)
                .delete(),
        )
    }
}

/** The columns of the sessions table. */
export function sessionColumns(table: Blueprint): void {
    table.string('id').primary()
    table.foreignId('user_id').nullable().index()
    table.string('ip_address', 45).nullable()
    table.text('user_agent').nullable()
    table.longText('payload')
    table.bigInteger('last_activity').index()
}

/**
 * Makes the table the `database` session driver uses (SESSION_TABLE, `sessions` by default) on SESSION_CONNECTION, or
 * on the migration's connection when that is unset. Call it in a migration: `await session.createTable()`.
 */
export async function createSessionTable(): Promise<void> {
    const { connection, table } = currentApplication('session.createTable()').resolve(ConfigRepository).framework.session
    await (connection === null ? schema : schema.connection(connection)).create(table, sessionColumns)
}
