// The MySQL and MariaDB driver, on the `mysql2` package (an optional peer, imported on first connect). Statements with
// values run as server-side prepared statements; the session runs in UTC with strict SQL modes; values arrive as text
// where JavaScript would lose precision, and are converted by each column's type (timestamps to `Temporal.Instant`,
// `bigint` to an exact number or bigint, `tinyint(1)` to a boolean, JSON parsed). A canceled request kills its
// running query on the server, and the connection goes back to the pool.
import { type BindStyle, bindValue, readColumn, safeInteger, type ValueFamily } from '../codec.ts'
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
import { MariadbGrammar, MysqlGrammar } from '../grammars/mysql.ts'
import { GenericPool } from '../pool.ts'

/** The part of `mysql2/promise` the driver uses. */
interface MysqlModule {
    createConnection(options: Record<string, unknown>): Promise<MysqlClient>
}

interface MysqlField {
    readonly name: string
    readonly columnType: number
    readonly columnLength: number
    readonly characterSet: number
}

interface ResultHeader {
    readonly affectedRows: number
    readonly insertId: number | string
}

type Response = [Row[] | ResultHeader, MysqlField[] | undefined]

interface StreamingCommand {
    stream(options?: { highWaterMark?: number }): AsyncIterable<Row>
    once(event: 'fields', listener: (fields: MysqlField[]) => void): unknown
}

interface MysqlClient {
    query(sql: string, values?: unknown[]): Promise<Response>
    execute(sql: string, values?: unknown[]): Promise<Response>
    end(): Promise<void>
    destroy(): void
    on(event: 'error', listener: (error: Error) => void): unknown
    readonly threadId: number
    readonly connection: { execute(sql: string, values: unknown[]): StreamingCommand; query(sql: string): StreamingCommand }
}

const style: BindStyle = { booleans: 'integer', bigints: 'text', instants: 'text', binary: 'buffer' }

/**
 * The text a statement is prepared under: the statement, then the kind of each bound value in a comment. MySQL keeps
 * the type a parameter had when the statement first ran, so once a number is compared with a text column, every later
 * string is converted to a number too ('wrong' becomes 0, which equals any text that does not start with a digit).
 * mysql2 keeps one prepared statement per text on each connection; with the kinds in the text, values of other kinds
 * never reuse it. The cache stays bounded: mysql2 closes the least recently used past `maxPreparedStatements`.
 */
function preparedText(sql: string, values: readonly unknown[]): string {
    let kinds = ''
    for (const value of values) {
        // Bound values are null, numbers (booleans as 1 and 0), strings (bigints, times and JSON as text) or bytes.
        kinds += value === null ? 'z' : typeof value === 'number' ? 'n' : typeof value === 'string' ? 's' : 'b'
    }
    // After the statement, so that the server's process list and logs still start with what the statement does.
    return `${sql}\n/* ${kinds} */`
}

/** The binary character set: a string column with it holds bytes. */
const binaryCharset = 63

/** The family of a result column from its type code and length. */
function familyOfField(field: MysqlField): ValueFamily | 'bigint' {
    switch (field.columnType) {
        case 0x01: // tinyint
            return field.columnLength === 1 ? 'boolean' : 'integer'
        case 0x08: // bigint, read as text
            return 'bigint'
        case 0x07: // timestamp
        case 0x0c: // datetime
            return 'instant'
        case 0x0a: // date
        case 0x0e:
            return 'date'
        case 0x0b:
            return 'time'
        case 0xf5:
            return 'json'
        case 0x00:
        case 0xf6:
            return 'decimal'
        case 0xf9:
        case 0xfa:
        case 0xfb:
        case 0xfc:
        case 0xfd:
        case 0xfe:
            return field.characterSet === binaryCharset ? 'binary' : 'text'
        default:
            return 'unknown'
    }
}

function converter(fields: readonly MysqlField[]): (row: Row) => Row {
    const columns = fields.map((field) => ({ name: field.name, family: familyOfField(field) }))
    return (row) => {
        const converted: Row = {}
        for (const { name, family } of columns) {
            const value = row[name]
            if (family === 'bigint')
                converted[name] = value === null || value === undefined ? null : safeInteger(BigInt(value as string | number))
            else converted[name] = readColumn(name, value, family)
        }
        return converted
    }
}

async function loadMysql(driver: string): Promise<MysqlModule> {
    const name = 'mysql2/promise'
    try {
        const loaded = (await import(name)) as { default?: MysqlModule } & MysqlModule
        return loaded.default ?? loaded
    } catch (error) {
        if ((error as { code?: string }).code === 'ERR_MODULE_NOT_FOUND') throw new MissingDriverPackageError(driver, 'mysql2')
        throw error
    }
}

function isLoopback(host: string): boolean {
    return host === 'localhost' || host === '::1' || host === '[::1]' || host.startsWith('127.') || host.startsWith('/')
}

const sqlModes = 'ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION'

/** Opens a connection with the connection's TLS mode. `prefer` tries TLS first and falls back when the server has none. */
async function open(config: ResolvedConnection, mysql: MysqlModule, mariadb: boolean): Promise<MysqlClient> {
    const attempt = async (ssl: { rejectUnauthorized: boolean; verifyIdentity?: boolean } | undefined) => {
        const client = await mysql.createConnection({
            host: config.host,
            port: config.port,
            database: config.database,
            user: config.username,
            password: config.password,
            ...(config.host.startsWith('/') ? { socketPath: config.host } : {}),
            ...(ssl ? { ssl } : {}),
            // Without TLS, MySQL 8's caching_sha2_password needs the server's RSA key for a first sign-in. Fetching it is
            // safe only where no network sits between client and server: this machine.
            ...(ssl === undefined && isLoopback(config.host) ? { allowPublicKeyRetrieval: true } : {}),
            charset: 'utf8mb4_unicode_ci',
            timezone: 'Z',
            dateStrings: true,
            supportBigNumbers: true,
            bigNumberStrings: true,
            jsonStrings: true,
            decimalNumbers: false,
            connectTimeout: config.poolTimeoutMs,
            enableKeepAlive: true,
            maxPreparedStatements: 200,
            ...config.options,
        })
        const timeout = mariadb
            ? `, max_statement_time = ${config.statementTimeoutMs / 1000}`
            : `, max_execution_time = ${Math.round(config.statementTimeoutMs)}`
        await client.query(`set session time_zone = '+00:00', session sql_mode = '${sqlModes}'${timeout}`)
        return client
    }
    try {
        switch (config.ssl) {
            case 'disable':
                return await attempt(undefined)
            case 'require':
                return await attempt({ rejectUnauthorized: false })
            case 'verify-full':
                // mysql2 checks the host name on the certificate only when asked to; without it, a certificate any
                // trusted authority issued, for any name, would pass.
                return await attempt({ rejectUnauthorized: true, verifyIdentity: true })
            case 'prefer':
                try {
                    return await attempt({ rejectUnauthorized: false })
                } catch (error) {
                    if ((error as { code?: string }).code !== 'HANDSHAKE_NO_SSL_SUPPORT') throw error
                    return await attempt(undefined)
                }
        }
    } catch (error) {
        throw new DatabaseUnavailableError(config, error)
    }
}

class MysqlConnection implements Connection {
    readonly #client: MysqlClient
    readonly #config: ResolvedConnection
    readonly #mysql: MysqlModule
    readonly #mariadb: boolean
    readonly #release: (connection: MysqlConnection, broken: boolean) => void
    #broken = false

    constructor(
        client: MysqlClient,
        config: ResolvedConnection,
        mysql: MysqlModule,
        mariadb: boolean,
        release: (connection: MysqlConnection, broken: boolean) => void,
    ) {
        this.#client = client
        this.#config = config
        this.#mysql = mysql
        this.#mariadb = mariadb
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
        let outcome: { response: Response } | { error: unknown }
        try {
            // Statements without values use the text protocol: some (transaction control, a few DDL forms) cannot be prepared.
            outcome = {
                response: values.length > 0 ? await this.#client.execute(preparedText(sql, values), values) : await this.#client.query(sql),
            }
        } catch (error) {
            outcome = { error }
        }
        signal?.removeEventListener('abort', onAbort)
        if (canceling !== null) {
            // The kill must land before the connection runs anything else. Once it is sent, what the statement did is
            // unknown (a killed SLEEP() even returns 1), so the work fails with the abort.
            await canceling
            throw signal!.reason
        }
        if ('error' in outcome) {
            if ((outcome.error as { fatal?: boolean }).fatal) this.#broken = true
            throw outcome.error
        }
        const [result, fields] = outcome.response
        if (Array.isArray(result)) return { rows: fields ? result.map(converter(fields)) : result, affected: 0, insertId: null }
        const inserted = /^\s*(insert|replace)\b/i.test(sql) && Number(result.insertId) > 0
        return {
            rows: [],
            affected: result.affectedRows,
            insertId: inserted ? (safeInteger(BigInt(result.insertId)) as number | bigint) : null,
        }
    }

    async *stream(sql: string, bindings: readonly unknown[], options: QueryOptions = {}): AsyncIterable<Row> {
        const { signal } = options
        signal?.throwIfAborted()
        const values = bindings.map((value, index) => bindValue(value, index, style))
        const command =
            values.length > 0 ? this.#client.connection.execute(preparedText(sql, values), values) : this.#client.connection.query(sql)
        let convert: ((row: Row) => Row) | null = null
        command.once('fields', (fields) => {
            convert = converter(fields)
        })
        for await (const row of command.stream({ highWaterMark: 500 })) {
            signal?.throwIfAborted()
            yield convert === null ? row : (convert as (row: Row) => Row)(row)
        }
    }

    /** Kills, from a second connection, the query this connection is running. */
    async #cancel(): Promise<void> {
        try {
            const killer = await open(this.#config, this.#mysql, this.#mariadb)
            try {
                await killer.query(`kill query ${Number(this.#client.threadId)}`)
            } finally {
                await killer.end()
            }
        } catch {
            // The query fails or finishes on its own; a kill that cannot be sent changes nothing.
        }
    }

    release(broken = false): void {
        this.#release(this, broken || this.#broken)
    }

    async close(): Promise<void> {
        await this.#client.end().catch(() => this.#client.destroy())
    }
}

class MysqlPool implements Pool {
    readonly #pool: GenericPool<MysqlConnection>

    constructor(config: ResolvedConnection, mysql: MysqlModule, mariadb: boolean) {
        this.#pool = new GenericPool<MysqlConnection>({
            name: config.name,
            max: config.poolMax,
            timeoutMs: config.poolTimeoutMs,
            create: async () =>
                new MysqlConnection(await open(config, mysql, mariadb), config, mysql, mariadb, (connection, broken) =>
                    this.#pool.release(connection, broken),
                ),
            destroy: (connection) => connection.close(),
            validate: (connection) => !connection.broken,
        })
    }

    acquire(options: AcquireOptions = {}): Promise<MysqlConnection> {
        return this.#pool.acquire(options.signal)
    }

    stats() {
        return this.#pool.stats()
    }

    close(): Promise<void> {
        return this.#pool.close()
    }
}

const errors: Record<number, DatabaseFailure['kind']> = {
    1062: 'unique',
    1586: 'unique',
    1216: 'foreignKey',
    1217: 'foreignKey',
    1451: 'foreignKey',
    1452: 'foreignKey',
    1048: 'notNull',
    1364: 'notNull',
    3819: 'check',
    4025: 'check',
    1213: 'deadlock',
    1205: 'lockTimeout',
    1146: 'unknownTable',
    1054: 'unknownColumn',
    1064: 'syntax',
    1317: 'canceled',
    3024: 'canceled',
    1969: 'canceled',
    1040: 'connection',
    1053: 'connection',
    2006: 'connection',
    2013: 'connection',
}

const lostConnection: readonly string[] = [
    'PROTOCOL_CONNECTION_LOST',
    'ECONNREFUSED',
    'ECONNRESET',
    'ETIMEDOUT',
    'EPIPE',
    'ENOTFOUND',
    'EHOSTUNREACH',
]

export function classifyMysql(error: unknown): DatabaseFailure {
    const failure = error as { errno?: number; code?: string; message?: string; fatal?: boolean }
    const code = failure?.code ?? 'MYSQL'
    const kind =
        (typeof failure?.errno === 'number' ? errors[failure.errno] : undefined) ??
        (lostConnection.includes(code) || failure?.fatal === true ? 'connection' : 'other')
    return { kind, code, message: redact(failure?.message ?? String(error)) }
}

/** Removes the values MySQL quotes in some messages: a message is logged, and a value may be private. */
function redact(message: string): string {
    return message
        .replace(/^Duplicate entry '[\s\S]*' for key /, 'Duplicate entry for key ')
        .replace(/((?:Truncated )?[Ii]ncorrect [\w ]+ value): '[\s\S]*?'( for |$)/, '$1$2')
        .replace(/^(Data truncated for column '[^']*') at row \d+$/, '$1')
}

/** The MySQL driver; `mysqlDriver('mariadb')` for MariaDB. */
export function mysqlDriver(name: 'mysql' | 'mariadb' = 'mysql'): Driver {
    const mariadb = name === 'mariadb'
    return {
        name,
        grammar: mariadb ? new MariadbGrammar() : new MysqlGrammar(),
        packageName: 'mysql2',
        connect: async (config) => new MysqlPool(config, await loadMysql(name), mariadb),
        classify: classifyMysql,
        async version(connection) {
            const { rows } = await connection.query('select version() as version', [])
            const version = String(rows[0]?.version ?? '')
            return /mariadb/i.test(version) ? `MariaDB ${version.split('-')[0]}` : `MySQL ${version}`
        },
    }
}
