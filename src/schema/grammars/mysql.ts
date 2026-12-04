// MySQL's and MariaDB's schema grammar. Their DDL is not transactional: each statement commits, so a migration that
// fails halfway leaves the statements before the failure applied, and the migrator lists them.
import { type DatabaseConnection, type Row, type Sql, sql } from '../../db/index.ts'
import type { ColumnSpec, IndexSpec } from '../blueprint.ts'
import { type ColumnInfo, type ForeignKeyInfo, flag, type IndexInfo, list, SchemaGrammar, splitTable, statement } from './grammar.ts'

/** Column types whose default MySQL accepts only as an expression in parentheses. */
const expressionDefaults: readonly ColumnSpec['type'][] = ['text', 'mediumText', 'longText', 'json', 'jsonb', 'binary']

const numeric: readonly ColumnSpec['type'][] = ['tinyInteger', 'smallInteger', 'integer', 'bigInteger', 'decimal', 'float', 'double']

export class MysqlSchemaGrammar extends SchemaGrammar {
    readonly transactionalDdl = false

    /** MySQL reads a backslash in a string as an escape, so it is doubled too. */
    override literal(text: string): string {
        return super.literal(text.replaceAll('\\', '\\\\'))
    }

    columnType(column: ColumnSpec): string {
        switch (column.type) {
            case 'tinyInteger':
                return 'tinyint'
            case 'smallInteger':
                return 'smallint'
            case 'integer':
                return 'int'
            case 'bigInteger':
                return 'bigint'
            case 'decimal':
                return `decimal(${column.precision}, ${column.scale})`
            case 'float':
                return 'float'
            case 'double':
                return 'double'
            case 'boolean':
                return 'tinyint(1)'
            case 'string':
                return `varchar(${column.length})`
            case 'char':
                return `char(${column.length})`
            case 'text':
                return 'text'
            case 'mediumText':
                return 'mediumtext'
            case 'longText':
                return 'longtext'
            case 'enum':
                return `enum(${this.enumValues(column)})`
            case 'json':
            case 'jsonb':
                return 'json'
            case 'date':
                return 'date'
            case 'time':
                return column.precision ? `time(${column.precision})` : 'time'
            case 'timestamp':
                return column.precision ? `datetime(${column.precision})` : 'datetime'
            case 'binary':
                return 'blob'
            case 'uuid':
                return 'char(36)'
            case 'ulid':
                return 'char(26)'
            case 'vector':
                return `vector(${column.dimensions})`
        }
    }

    /** The connection's session is in UTC (the driver sets it), so the current time is UTC. */
    currentDefault(column: ColumnSpec): string {
        if (column.type === 'date') return '(curdate())'
        return column.precision ? `current_timestamp(${column.precision})` : 'current_timestamp'
    }

    protected override wrapLiteral(column: ColumnSpec, literal: string): string {
        return expressionDefaults.includes(column.type) && literal !== 'null' ? `(${literal})` : literal
    }

    columnDefinition(column: ColumnSpec, _table: string, options: { inlinePrimary: boolean; alter: boolean }): string {
        let text = `${this.quote(column.name)} ${this.columnType(column)}`
        if (column.unsigned && numeric.includes(column.type)) text += ' unsigned'
        text += column.nullable ? ' null' : ' not null'
        text += this.defaultClause(column)
        if (column.autoIncrement) text += options.inlinePrimary && !column.change ? ' auto_increment primary key' : ' auto_increment'
        if (column.comment !== undefined) text += ` comment ${this.literal(column.comment)}`
        if (options.alter && column.after !== undefined) text += ` after ${this.quote(column.after)}`
        return text
    }

    protected changeColumn(table: string, column: ColumnSpec): string[] {
        return [
            `alter table ${this.quote(table)} modify column ${this.columnDefinition(column, table, { inlinePrimary: false, alter: true })}`,
        ]
    }

    protected fullTextIndex(table: string, index: IndexSpec): string {
        return `create fulltext index ${this.quote(index.name)} on ${this.quote(table)} (${this.columnList(index.columns)})`
    }

    protected override addPrimary(table: string, index: IndexSpec): string {
        return `alter table ${this.quote(table)} add primary key (${this.columnList(index.columns)})`
    }

    override dropIndexStatement(table: string, kind: IndexSpec['kind'], name: string): string {
        if (kind === 'primary') return `alter table ${this.quote(table)} drop primary key`
        return `drop index ${this.quote(name)} on ${this.quote(table)}`
    }

    override renameIndexStatement(table: string, from: string, to: string): string {
        return `alter table ${this.quote(table)} rename index ${this.quote(from)} to ${this.quote(to)}`
    }

    override dropForeignStatement(table: string, name: string): string {
        return `alter table ${this.quote(table)} drop foreign key ${this.quote(name)}`
    }

    override compileRename(from: string, to: string): string {
        return `rename table ${this.quote(from)} to ${this.quote(to)}`
    }

    /** Foreign key checks are a session setting: switched off on one connection for the drops. */
    async dropAllTables(connection: DatabaseConnection): Promise<void> {
        await this.withoutForeignKeyConstraints(connection, async () => {
            const views = (await connection.run(this.viewsQuery(), 'schema.dropAllTables()')).rows.map((row) =>
                this.quote(String(row.name)),
            )
            if (views.length > 0) await connection.run(statement(`drop view if exists ${views.join(', ')}`), 'schema.dropAllTables()')
            const tables = (await connection.run(this.tablesQuery(), 'schema.dropAllTables()')).rows.map((row) =>
                this.quote(String(row.name)),
            )
            if (tables.length > 0) await connection.run(statement(`drop table if exists ${tables.join(', ')}`), 'schema.dropAllTables()')
        })
    }

    /** MySQL cannot defer foreign keys: checks are off for `work`, and rows changed meanwhile are never checked. */
    withoutForeignKeyConstraints<T>(connection: DatabaseConnection, work: () => T | Promise<T>): Promise<T> {
        return connection.dedicated(async () => {
            await connection.run(sql`set foreign_key_checks = 0`, 'schema.withoutForeignKeyConstraints()')
            try {
                return await work()
            } finally {
                await connection.run(sql`set foreign_key_checks = 1`, 'schema.withoutForeignKeyConstraints()')
            }
        })
    }

    tablesQuery(): Sql {
        return sql`select table_name as name from information_schema.tables
            where table_schema = database() and table_type = 'BASE TABLE' order by table_name`
    }

    viewsQuery(): Sql {
        return sql`select table_name as name from information_schema.tables
            where table_schema = database() and table_type = 'VIEW' order by table_name`
    }

    #schema(table: string): readonly [Sql, string] {
        const [schema, name] = splitTable(table)
        return [schema === null ? sql`database()` : sql`${schema}`, name]
    }

    columnsQuery(table: string): Sql {
        const [schema, name] = this.#schema(table)
        return sql`select column_name as name, column_type as type, data_type as type_name, is_nullable as nullable,
            column_default as \`default\`, extra as extra, column_comment as comment
            from information_schema.columns where table_schema = ${schema} and table_name = ${name} order by ordinal_position`
    }

    /** MySQL reports a literal default without its quotes, and an expression default as the expression. */
    protected readDefault(value: unknown, extra: string): string | null {
        if (value === null || value === undefined) return null
        const text = String(value)
        if (extra.includes('default_generated') || /^-?\d+(\.\d+)?$/.test(text)) return text
        return this.literal(text)
    }

    readColumns(rows: readonly Row[]): ColumnInfo[] {
        return rows.map((row) => {
            const extra = String(row.extra ?? '').toLowerCase()
            return {
                name: String(row.name),
                type: String(row.type),
                typeName: String(row.type_name),
                nullable: row.nullable === 'YES',
                default: this.readDefault(row.default, extra),
                autoIncrement: extra.includes('auto_increment'),
                comment: row.comment === null || row.comment === undefined || row.comment === '' ? null : String(row.comment),
            }
        })
    }

    indexesQuery(table: string): Sql {
        const [schema, name] = this.#schema(table)
        return sql`select index_name as name, group_concat(column_name order by seq_in_index) as columns,
            min(non_unique) = 0 as \`unique\`, index_name = 'PRIMARY' as \`primary\`
            from information_schema.statistics where table_schema = ${schema} and table_name = ${name}
            group by index_name order by index_name`
    }

    readIndexes(rows: readonly Row[]): IndexInfo[] {
        return rows.map((row) => ({
            name: flag(row.primary) ? 'primary' : String(row.name),
            columns: list(row.columns),
            unique: flag(row.unique),
            primary: flag(row.primary),
        }))
    }

    foreignKeysQuery(table: string): Sql {
        const [schema, name] = this.#schema(table)
        return sql`select kc.constraint_name as name, group_concat(kc.column_name order by kc.ordinal_position) as columns,
            kc.referenced_table_name as foreign_table,
            group_concat(kc.referenced_column_name order by kc.ordinal_position) as foreign_columns,
            rc.update_rule as on_update, rc.delete_rule as on_delete
            from information_schema.key_column_usage kc
            join information_schema.referential_constraints rc
                on rc.constraint_schema = kc.constraint_schema and rc.constraint_name = kc.constraint_name
            where kc.table_schema = ${schema} and kc.table_name = ${name} and kc.referenced_table_name is not null
            group by kc.constraint_name, kc.referenced_table_name, rc.update_rule, rc.delete_rule
            order by kc.constraint_name`
    }

    readForeignKeys(rows: readonly Row[]): ForeignKeyInfo[] {
        return rows.map((row) => ({
            name: String(row.name),
            columns: list(row.columns),
            foreignTable: String(row.foreign_table),
            foreignColumns: list(row.foreign_columns),
            onDelete: String(row.on_delete).toLowerCase(),
            onUpdate: String(row.on_update).toLowerCase(),
        }))
    }
}

/** MariaDB's schema grammar: MySQL's, except that MariaDB reports defaults as SQL already (`'draft'`, `NULL`). */
export class MariadbSchemaGrammar extends MysqlSchemaGrammar {
    protected override readDefault(value: unknown): string | null {
        return value === null || value === undefined || value === 'NULL' ? null : String(value)
    }
}
