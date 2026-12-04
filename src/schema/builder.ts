// The schema builder on one connection: creates, alters and drops tables, and reads their structure back. The `schema`
// helper is this builder on the current connection, so inside a migration it runs in the migration's transaction.
import type { DatabaseConnection } from '../db/index.ts'
import { Blueprint, SchemaDefinitionError, type SchemaPlan } from './blueprint.ts'
import type { ColumnInfo, ForeignKeyInfo, IndexInfo, SchemaGrammar, TableInfo } from './grammars/grammar.ts'
import { statement } from './grammars/grammar.ts'
import { MariadbSchemaGrammar, MysqlSchemaGrammar } from './grammars/mysql.ts'
import { PgsqlSchemaGrammar } from './grammars/pgsql.ts'
import { SqliteSchemaGrammar } from './grammars/sqlite.ts'

/** The schema grammar for a connection's database. */
export function schemaGrammarFor(connection: DatabaseConnection): SchemaGrammar {
    const dialect = connection.grammar
    switch (dialect.name) {
        case 'sqlite':
            return new SqliteSchemaGrammar(dialect)
        case 'pgsql':
            return new PgsqlSchemaGrammar(dialect)
        case 'mysql':
            return new MysqlSchemaGrammar(dialect)
        case 'mariadb':
            return new MariadbSchemaGrammar(dialect)
        default:
            throw new SchemaDefinitionError(
                `The connection "${connection.name}" uses the grammar "${dialect.name}", which has no schema grammar. Schema changes work on sqlite, pgsql, mysql and mariadb connections.`,
            )
    }
}

type Define = (table: Blueprint) => void

function planOf(table: string, mode: 'create' | 'alter', define: Define): SchemaPlan {
    if (typeof define !== 'function') {
        throw new SchemaDefinitionError(`schema.${mode}('${table}', …) takes a function that defines the table: (table) => { table.id() }.`)
    }
    const blueprint = new Blueprint(table, mode)
    const result = define(blueprint) as unknown
    if (result instanceof Promise) {
        result.catch(() => {})
        throw new SchemaDefinitionError(
            `The function given to schema.${mode}('${table}') returned a promise. It only describes the table, so it is synchronous: await nothing inside it.`,
        )
    }
    return blueprint.plan()
}

export class SchemaBuilder {
    readonly connection: DatabaseConnection
    readonly grammar: SchemaGrammar

    constructor(connection: DatabaseConnection, grammar: SchemaGrammar = schemaGrammarFor(connection)) {
        this.connection = connection
        this.grammar = grammar
    }

    async #run(statements: readonly string[], helper: string): Promise<void> {
        const work = async () => {
            for (const text of statements) await this.connection.run(statement(text), helper)
        }
        // Several statements are one change: atomic where the database can roll DDL back.
        if (statements.length > 1 && this.grammar.transactionalDdl && !this.connection.inTransaction())
            await this.connection.transaction(work)
        else await work()
    }

    /** `constrained()` guessed a table from a column name: check it exists, so a wrong guess says what to write. */
    async #checkGuesses(plan: SchemaPlan): Promise<void> {
        for (const command of plan.commands) {
            if (command.type !== 'foreign' || !command.foreign.guessed) continue
            const { on, columns } = command.foreign
            if (on.toLowerCase() === plan.table.toLowerCase() || (await this.hasTable(on))) continue
            throw new SchemaDefinitionError(
                `constrained() on "${columns.join(', ')}" of "${plan.table}" guessed the table "${on}" (the column's name without _id, plus s), and there is no such table. Name the table: .constrained('categories').`,
            )
        }
    }

    /** The statements `create()` would run, without running them. */
    toSql(table: string, define: Define, mode: 'create' | 'alter' = 'create'): string[] {
        const plan = planOf(table, mode, define)
        return mode === 'create' ? this.grammar.compileCreate(plan) : this.grammar.compileAlter(plan)
    }

    /** Creates a table: `schema.create('posts', (table) => { table.id(); table.string('title') })`. */
    async create(table: string, define: Define): Promise<void> {
        const plan = planOf(table, 'create', define)
        const statements = this.grammar.compileCreate(plan)
        await this.#checkGuesses(plan)
        await this.#run(statements, 'schema.create()')
        this.connection.forgetColumns(table)
    }

    /** Changes a table: add, change, rename and drop columns, indexes and foreign keys. */
    async alter(table: string, define: Define): Promise<void> {
        const plan = planOf(table, 'alter', define)
        await this.#checkGuesses(plan)
        if (this.grammar.transactionalDdl && !this.connection.inTransaction() && this.grammar.name !== 'sqlite') {
            await this.connection.transaction(() => this.grammar.alter(this.connection, plan))
        } else await this.grammar.alter(this.connection, plan)
        this.connection.forgetColumns(table)
    }

    async rename(from: string, to: string): Promise<void> {
        await this.#run([this.grammar.compileRename(from, to)], 'schema.rename()')
        this.connection.forgetColumns(from)
        this.connection.forgetColumns(to)
    }

    /** Drops a table. It must exist: `dropIfExists()` does not mind. */
    async drop(table: string): Promise<void> {
        await this.#run([this.grammar.compileDrop(table, false)], 'schema.drop()')
        this.connection.forgetColumns(table)
    }

    async dropIfExists(table: string): Promise<void> {
        await this.#run([this.grammar.compileDrop(table, true)], 'schema.dropIfExists()')
        this.connection.forgetColumns(table)
    }

    /** Drops every table and view (in the current schema on PostgreSQL). What `db:wipe` and `migrate:fresh` do. */
    async dropAllTables(): Promise<void> {
        await this.grammar.dropAllTables(this.connection)
        this.connection.forgetColumns()
    }

    /**
     * Runs `work` with foreign keys not checked statement by statement, so rows and tables can be written in any order.
     * On SQLite and PostgreSQL `work` runs in a transaction and the keys are checked when it commits; MySQL cannot defer
     * them, so its checks are off during `work` and rows changed meanwhile are never checked.
     */
    withoutForeignKeyConstraints<T>(work: () => T | Promise<T>): Promise<T> {
        return this.grammar.withoutForeignKeyConstraints(this.connection, work)
    }

    async tables(): Promise<TableInfo[]> {
        const { rows } = await this.connection.run(this.grammar.tablesQuery(), 'schema.tables()')
        return rows.map((row) => ({ name: String(row.name) }))
    }

    async hasTable(table: string): Promise<boolean> {
        const name = table.toLowerCase()
        return (await this.tables()).some((existing) => existing.name.toLowerCase() === name)
    }

    async columns(table: string): Promise<ColumnInfo[]> {
        const { rows } = await this.connection.run(this.grammar.columnsQuery(table), 'schema.columns()')
        return this.grammar.readColumns(rows, table, this.connection)
    }

    async hasColumn(table: string, column: string): Promise<boolean> {
        const name = column.toLowerCase()
        return (await this.columns(table)).some((existing) => existing.name.toLowerCase() === name)
    }

    async indexes(table: string): Promise<IndexInfo[]> {
        const { rows } = await this.connection.run(this.grammar.indexesQuery(table), 'schema.indexes()')
        return this.grammar.readIndexes(rows, table, this.connection)
    }

    /** Whether the table has an index, by name or by its columns in order; `type` narrows to primary or unique indexes. */
    async hasIndex(table: string, index: string | readonly string[], type?: 'primary' | 'unique'): Promise<boolean> {
        const indexes = await this.indexes(table)
        return indexes.some((existing) => {
            if (type === 'primary' && !existing.primary) return false
            if (type === 'unique' && !existing.unique) return false
            if (typeof index === 'string') return existing.name.toLowerCase() === index.toLowerCase()
            return (
                existing.columns.length === index.length &&
                existing.columns.every((column, at) => column.toLowerCase() === index[at]?.toLowerCase())
            )
        })
    }

    async foreignKeys(table: string): Promise<ForeignKeyInfo[]> {
        const { rows } = await this.connection.run(this.grammar.foreignKeysQuery(table), 'schema.foreignKeys()')
        return this.grammar.readForeignKeys(rows, table, this.connection)
    }
}
