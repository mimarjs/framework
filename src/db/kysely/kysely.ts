// The Kysely escape hatch: a Kysely instance whose queries run on a connection of the application, through the same
// path as the framework's own (the current transaction, the query channel, the value codecs). Kysely compiles; the
// framework runs. Kysely's own transactions are not used: queries inside `db.transaction()` run in it.
import {
    type CompiledQuery,
    type DatabaseIntrospector,
    type Dialect,
    type DialectAdapter,
    type Driver,
    Kysely,
    type DatabaseConnection as KyselyConnection,
    type QueryResult as KyselyQueryResult,
    MysqlAdapter,
    MysqlIntrospector,
    MysqlQueryCompiler,
    PostgresAdapter,
    PostgresIntrospector,
    PostgresQueryCompiler,
    type QueryCompiler,
    SqliteAdapter,
    SqliteIntrospector,
    SqliteQueryCompiler,
} from 'kysely'
import { MimarError } from '../../errors/index.ts'
import { currentApplication, type ScopeApplication } from '../../scope/index.ts'
import type { QueryResult } from '../contract.ts'
import { type DatabaseConnection, DatabaseManager } from '../manager.ts'

/** Thrown by Kysely's transaction methods, which the bridge leaves to `db.transaction()`. */
export class KyselyTransactionError extends MimarError {
    constructor() {
        super(
            'E_KYSELY_TRANSACTION',
            "Kysely's transaction() is not used through mimarjs/db/kysely. Wrap the queries in db.transaction(async () => { … }): Kysely queries run in the current transaction like every other query.",
        )
    }
}

interface Family {
    adapter(): DialectAdapter
    compiler(): QueryCompiler
    // biome-ignore lint/suspicious/noExplicitAny: Kysely's introspectors take a Kysely of any database.
    introspector(db: Kysely<any>): DatabaseIntrospector
}

const families: Readonly<Record<string, Family>> = {
    pgsql: {
        adapter: () => new PostgresAdapter(),
        compiler: () => new PostgresQueryCompiler(),
        introspector: (db) => new PostgresIntrospector(db),
    },
    mysql: { adapter: () => new MysqlAdapter(), compiler: () => new MysqlQueryCompiler(), introspector: (db) => new MysqlIntrospector(db) },
    mariadb: {
        adapter: () => new MysqlAdapter(),
        compiler: () => new MysqlQueryCompiler(),
        introspector: (db) => new MysqlIntrospector(db),
    },
    sqlite: {
        adapter: () => new SqliteAdapter(),
        compiler: () => new SqliteQueryCompiler(),
        introspector: (db) => new SqliteIntrospector(db),
    },
}

/** The statements whose result is the number of rows they changed. */
const writes: readonly string[] = ['InsertQueryNode', 'UpdateQueryNode', 'DeleteQueryNode', 'MergeQueryNode']

function toKysely<R>(result: QueryResult, compiled: CompiledQuery): KyselyQueryResult<R> {
    return {
        rows: result.rows as R[],
        ...(writes.includes(compiled.query.kind) || (compiled.query.kind === 'RawNode' && result.rows.length === 0)
            ? { numAffectedRows: BigInt(result.affected) }
            : {}),
        ...(result.insertId === null ? {} : { insertId: BigInt(result.insertId) }),
    }
}

/** The one "connection" Kysely sees: each query goes to the application's connection as it is when the query runs. */
class Runner implements KyselyConnection {
    readonly #connection: () => DatabaseConnection

    constructor(connection: () => DatabaseConnection) {
        this.#connection = connection
    }

    async executeQuery<R>(compiled: CompiledQuery): Promise<KyselyQueryResult<R>> {
        const result = await this.#connection().run({ sql: compiled.sql, bindings: compiled.parameters }, 'kysely()')
        return toKysely<R>(result, compiled)
    }

    async *streamQuery<R>(compiled: CompiledQuery, chunkSize = 100): AsyncIterableIterator<KyselyQueryResult<R>> {
        let chunk: R[] = []
        for await (const row of this.#connection().cursor({ sql: compiled.sql, bindings: compiled.parameters })) {
            chunk.push(row as R)
            if (chunk.length >= chunkSize) {
                yield { rows: chunk }
                chunk = []
            }
        }
        if (chunk.length > 0) yield { rows: chunk }
    }
}

class BridgeDriver implements Driver {
    readonly #runner: Runner

    constructor(runner: Runner) {
        this.#runner = runner
    }

    async init(): Promise<void> {}

    async acquireConnection(): Promise<KyselyConnection> {
        return this.#runner
    }

    async beginTransaction(): Promise<void> {
        throw new KyselyTransactionError()
    }

    async commitTransaction(): Promise<void> {
        throw new KyselyTransactionError()
    }

    async rollbackTransaction(): Promise<void> {
        throw new KyselyTransactionError()
    }

    async releaseConnection(): Promise<void> {}

    /** The connection belongs to the application, which closes it. */
    async destroy(): Promise<void> {}
}

class BridgeDialect implements Dialect {
    readonly #family: Family
    readonly #runner: Runner

    constructor(family: Family, runner: Runner) {
        this.#family = family
        this.#runner = runner
    }

    createAdapter(): DialectAdapter {
        return this.#family.adapter()
    }

    createDriver(): Driver {
        return new BridgeDriver(this.#runner)
    }

    createQueryCompiler(): QueryCompiler {
        return this.#family.compiler()
    }

    // biome-ignore lint/suspicious/noExplicitAny: Kysely's introspectors take a Kysely of any database.
    createIntrospector(db: Kysely<any>): DatabaseIntrospector {
        return this.#family.introspector(db)
    }
}

/**
 * A Kysely instance on the current connection (or `connection`), for the queries the query builder does not say well:
 * reports with many joins. `Database` describes the tables: `interface Database { orders: { id: number; … } }`.
 *
 * Its queries run in the current transaction, appear in the query log and convert values like every other query
 * (timestamps are `Temporal.Instant`). Call it where you query, inside a request, command, job or test.
 */
export function kysely<Database>(connection?: string): Kysely<Database> {
    const app: ScopeApplication = currentApplication('kysely()')
    const name = app.resolve(DatabaseManager).connection(connection).name
    const resolved = () => app.resolve(DatabaseManager).connection(name)
    const kind = resolved().grammar.name
    const family = families[kind]
    if (family === undefined) {
        throw new MimarError(
            'E_KYSELY_DIALECT',
            `kysely() works on sqlite, pgsql, mysql and mariadb connections. The connection "${name}" uses ${kind}.`,
        )
    }
    return new Kysely<Database>({ dialect: new BridgeDialect(family, new Runner(resolved)) })
}
