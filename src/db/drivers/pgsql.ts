// The PostgreSQL driver, on the `pg` package (an optional peer, imported on first connect). One `pg.Client` per pooled
// connection; the session runs in UTC; result values are parsed by column type (timestamps to `Temporal.Instant`,
// `bigint` to an exact number or bigint, `numeric` kept as a string). A canceled request cancels its running query on
// the server, and the connection goes back to the pool.
import { type BindStyle, bindValue, parseInstant, safeInteger } from '../codec.ts'
import type {
    AcquireOptions,
    Connection,
    DatabaseFailure,
    Driver,
    Pool,
    QueryOptions,
    QueryResult,
    ResolvedConnection,
    Row,
} from '../contract.ts'
import { DatabaseUnavailableError, MissingDriverPackageError } from '../errors.ts'
import { PgsqlGrammar } from '../grammars/pgsql.ts'
import { GenericPool } from '../pool.ts'

/** The part of the `pg` package the driver uses. */
interface PgModule {
    Client: new (config: Record<string, unknown>) => PgClient
    types: { getTypeParser(oid: number, format?: string): (text: string) => unknown }
}

interface PgClient {
    connect(): Promise<unknown>
    query(query: string | { text: string; values: unknown[] }): Promise<PgResult>
    end(): Promise<void>
    on(event: 'error', listener: (error: Error) => void): unknown
    readonly processID: number | null
}

interface PgResult {
    readonly command: string | null
    readonly rowCount: number | null
    readonly rows: Row[]
}

const style: BindStyle = { booleans: 'native', bigints: 'text', instants: 'iso', binary: 'buffer' }

/** Rows read per round trip by `stream()`. */
const cursorPage = 500

/** A value parser that keeps the server's text when the value has no `Temporal` form (`infinity`, a BC date). */
function lenient(parse: (text: string) => unknown): (text: string) => unknown {
    return (text) => {
        try {
            return parse(text)
        } catch {
            return text
        }
    }
}

/** Parsers by type OID; others are `pg`'s own (JSON parsed, `bytea` as a Buffer, booleans, small integers). */
function typeParsers(pg: PgModule): { getTypeParser(oid: number, format?: string): (text: string) => unknown } {
    const instant = lenient(parseInstant)
    const own: Record<number, (text: string) => unknown> = {
        20: (text) => safeInteger(BigInt(text)), // int8
        1082: lenient((text) => Temporal.PlainDate.from(text)), // date
        1083: lenient((text) => Temporal.PlainTime.from(text)), // time
        1114: instant, // timestamp
        1184: instant, // timestamptz
    }
    return { getTypeParser: (oid, format = 'text') => (format === 'text' ? own[oid] : undefined) ?? pg.types.getTypeParser(oid, format) }
}

async function loadPg(): Promise<PgModule> {
    const name = 'pg'
    try {
        const loaded = (await import(name)) as { default?: PgModule } & PgModule
        return loaded.default ?? loaded
    } catch (error) {
        if ((error as { code?: string }).code === 'ERR_MODULE_NOT_FOUND') throw new MissingDriverPackageError('pgsql', 'pg')
        throw error
    }
}

function clientConfig(config: ResolvedConnection, pg: PgModule, ssl: boolean | { rejectUnauthorized: boolean }) {
    return {
        host: config.host,
        port: config.port,
        database: config.database,
        user: config.username,
        password: config.password,
        ssl,
        types: typeParsers(pg),
        options: '-c TimeZone=UTC',
        statement_timeout: config.statementTimeoutMs > 0 ? config.statementTimeoutMs : undefined,
        connectionTimeoutMillis: config.poolTimeoutMs,
        keepAlive: true,
        application_name: 'mimar',
        ...config.options,
    }
}

/** Opens a client with the connection's TLS mode. `prefer` tries TLS first and falls back when the server has none. */
async function open(config: ResolvedConnection, pg: PgModule): Promise<PgClient> {
    const attempt = async (ssl: boolean | { rejectUnauthorized: boolean }) => {
        const client = new pg.Client(clientConfig(config, pg, ssl))
        await client.connect()
        return client
    }
    try {
        switch (config.ssl) {
            case 'disable':
                return await attempt(false)
            case 'require':
                return await attempt({ rejectUnauthorized: false })
            case 'verify-full':
                return await attempt({ rejectUnauthorized: true })
            case 'prefer':
                try {
                    return await attempt({ rejectUnauthorized: false })
                } catch (error) {
                    if (!/does not support SSL/i.test((error as Error).message)) throw error
                    return await attempt(false)
                }
        }
    } catch (error) {
        throw new DatabaseUnavailableError(config, error)
    }
}

class PgConnection implements Connection {
    readonly #client: PgClient
    readonly #config: ResolvedConnection
    readonly #pg: PgModule
    readonly #release: (connection: PgConnection, broken: boolean) => void
    #broken = false

    constructor(client: PgClient, config: ResolvedConnection, pg: PgModule, release: (connection: PgConnection, broken: boolean) => void) {
        this.#client = client
        this.#config = config
        this.#pg = pg
        this.#release = release
        // A server that closes an idle connection emits an error; the pool discards the connection on its next use.
        client.on('error', () => {
            this.#broken = true
        })
    }

    get broken(): boolean {
        return this.#broken
    }

    async query(sql: string, bindings: readonly unknown[], options: QueryOptions = {}): Promise<QueryResult> {
        const { signal } = options
        signal?.throwIfAborted()
        const values = bindings.map((value, index) => bindValue(value, index, style))
        let canceling: Promise<void> | null = null
        const onAbort = () => {
            canceling = this.#cancel()
        }
        signal?.addEventListener('abort', onAbort, { once: true })
        let outcome: { result: PgResult } | { error: unknown }
        try {
            outcome = { result: await this.#client.query(values.length > 0 ? { text: sql, values } : sql) }
        } catch (error) {
            outcome = { error }
        }
        signal?.removeEventListener('abort', onAbort)
        if (canceling !== null) {
            // The cancel must land before the connection runs anything else. Once it is sent, what the statement did is
            // unknown, so the work fails with the abort.
            await canceling
            throw signal!.reason
        }
        if ('error' in outcome) throw outcome.error
        const { result } = outcome
        const writes =
            result.command === 'INSERT' || result.command === 'UPDATE' || result.command === 'DELETE' || result.command === 'MERGE'
        return { rows: result.rows, affected: writes ? (result.rowCount ?? 0) : 0, insertId: null }
    }

    /** Streams through a server-side cursor, a page at a time, in a transaction of its own. */
    async *stream(sql: string, bindings: readonly unknown[], options: QueryOptions = {}): AsyncIterable<Row> {
        await this.query('begin', [], options)
        let done = false
        try {
            await this.query(`declare mimar_cursor no scroll cursor for ${sql}`, bindings, options)
            for (;;) {
                const { rows } = await this.query(`fetch forward ${cursorPage} from mimar_cursor`, [], options)
                for (const row of rows) yield row
                if (rows.length < cursorPage) break
            }
            await this.query('close mimar_cursor', [])
            await this.query('commit', [])
            done = true
        } finally {
            if (!done) await this.query('rollback', []).catch(() => {})
        }
    }

    /** Asks the server, on a second connection, to cancel what this connection is running. */
    async #cancel(): Promise<void> {
        const pid = this.#client.processID
        if (pid === null) return
        try {
            const canceller = await open(this.#config, this.#pg)
            try {
                await canceller.query({ text: 'select pg_cancel_backend($1)', values: [pid] })
            } finally {
                await canceller.end()
            }
        } catch {
            // The query fails or finishes on its own; a cancel that cannot be sent changes nothing.
        }
    }

    release(broken = false): void {
        this.#release(this, broken || this.#broken)
    }

    async close(): Promise<void> {
        await this.#client.end().catch(() => {})
    }
}

class PgPool implements Pool {
    readonly #pool: GenericPool<PgConnection>

    constructor(config: ResolvedConnection, pg: PgModule) {
        this.#pool = new GenericPool<PgConnection>({
            name: config.name,
            max: config.poolMax,
            timeoutMs: config.poolTimeoutMs,
            create: async () =>
                new PgConnection(await open(config, pg), config, pg, (connection, broken) => this.#pool.release(connection, broken)),
            destroy: (connection) => connection.close(),
            validate: (connection) => !connection.broken,
        })
    }

    acquire(options: AcquireOptions = {}): Promise<PgConnection> {
        return this.#pool.acquire(options.signal)
    }

    stats() {
        return this.#pool.stats()
    }

    close(): Promise<void> {
        return this.#pool.close()
    }
}

const states: Record<string, DatabaseFailure['kind']> = {
    '23505': 'unique',
    '23503': 'foreignKey',
    '23502': 'notNull',
    '23514': 'check',
    '40P01': 'deadlock',
    '40001': 'serialization',
    '55P03': 'lockTimeout',
    '57014': 'canceled',
    '42P01': 'unknownTable',
    '42703': 'unknownColumn',
    '42601': 'syntax',
    '57P01': 'connection',
    '57P02': 'connection',
    '57P03': 'connection',
}

const lostConnection: readonly string[] = ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'ENOTFOUND', 'EHOSTUNREACH']

export function classifyPgsql(error: unknown): DatabaseFailure {
    const failure = error as { code?: string; message?: string }
    const code = typeof failure?.code === 'string' ? failure.code : 'PG'
    const message = failure?.message ?? String(error)
    let kind = states[code] ?? (code.startsWith('08') || lostConnection.includes(code) ? 'connection' : 'other')
    if (kind === 'other' && /Connection terminated|Client has encountered a connection error/i.test(message)) kind = 'connection'
    // PostgreSQL quotes the value in a few messages (`invalid input syntax for type integer: "…"`); a message is logged.
    return { kind, code, message: message.replace(/^((?:invalid input syntax|invalid input value) for [\w ()]+): "[\s\S]*"$/, '$1') }
}

/** The PostgreSQL driver. */
export function pgsqlDriver(): Driver {
    return {
        name: 'pgsql',
        grammar: new PgsqlGrammar(),
        packageName: 'pg',
        failureAbortsTransaction: true,
        connect: async (config) => new PgPool(config, await loadPg()),
        classify: classifyPgsql,
        async version(connection) {
            const { rows } = await connection.query('show server_version', [])
            return `PostgreSQL ${String(rows[0]?.server_version ?? '').split(' ')[0]}`
        },
    }
}
