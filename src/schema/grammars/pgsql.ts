// PostgreSQL's schema grammar. Foreign keys are created `deferrable initially immediate`: they are checked statement
// by statement as usual, and `withoutForeignKeyConstraints()` can defer them to the end of its transaction.
import { type DatabaseConnection, type Row, type Sql, sql } from '../../db/index.ts'
import type { ColumnSpec, ForeignKeySpec, IndexSpec } from '../blueprint.ts'
import {
    type ColumnInfo,
    checkName,
    type ForeignKeyInfo,
    flag,
    type IndexInfo,
    list,
    SchemaGrammar,
    splitTable,
    statement,
} from './grammar.ts'

const actions: Readonly<Record<string, string>> = { a: 'no action', r: 'restrict', c: 'cascade', n: 'set null', d: 'set default' }

export class PgsqlSchemaGrammar extends SchemaGrammar {
    readonly transactionalDdl = true

    columnType(column: ColumnSpec): string {
        const serial = column.autoIncrement && !column.change
        switch (column.type) {
            case 'tinyInteger':
            case 'smallInteger':
                return serial ? 'smallserial' : 'smallint'
            case 'integer':
                return serial ? 'serial' : 'integer'
            case 'bigInteger':
                return serial ? 'bigserial' : 'bigint'
            case 'decimal':
                return `decimal(${column.precision}, ${column.scale})`
            case 'float':
                return 'real'
            case 'double':
                return 'double precision'
            case 'boolean':
                return 'boolean'
            case 'string':
                return `varchar(${column.length})`
            case 'char':
                return `char(${column.length})`
            case 'text':
            case 'mediumText':
            case 'longText':
                return 'text'
            case 'enum':
                return 'varchar(255)'
            case 'json':
                return 'json'
            case 'jsonb':
                return 'jsonb'
            case 'date':
                return 'date'
            case 'time':
                return `time(${column.precision})`
            case 'timestamp':
                return `timestamp(${column.precision})`
            case 'binary':
                return 'bytea'
            case 'uuid':
                return 'uuid'
            case 'ulid':
                return 'char(26)'
            case 'vector':
                return `vector(${column.dimensions})`
        }
    }

    protected override booleanLiteral(value: boolean): string {
        return value ? 'true' : 'false'
    }

    currentDefault(column: ColumnSpec): string {
        return column.type === 'date' ? "((current_timestamp at time zone 'UTC')::date)" : "(current_timestamp at time zone 'UTC')"
    }

    #check(column: ColumnSpec, table: string): string {
        return `constraint ${this.quote(checkName(table, column.name))} check (${this.quote(column.name)} in (${this.enumValues(column)}))`
    }

    columnDefinition(column: ColumnSpec, table: string, options: { inlinePrimary: boolean }): string {
        let text = `${this.quote(column.name)} ${this.columnType(column)}${column.nullable ? ' null' : ' not null'}${this.defaultClause(column)}`
        if (column.type === 'enum') text += ` ${this.#check(column, table)}`
        if (column.autoIncrement && options.inlinePrimary) text += ' primary key'
        return text
    }

    override foreignConstraint(foreign: ForeignKeySpec): string {
        return `${super.foreignConstraint(foreign)} deferrable initially immediate`
    }

    protected override comments(table: string, columns: readonly ColumnSpec[]): string[] {
        return columns.flatMap((column) =>
            column.comment === undefined
                ? []
                : [`comment on column ${this.quote(table)}.${this.quote(column.name)} is ${this.literal(column.comment)}`],
        )
    }

    protected override addColumn(table: string, column: ColumnSpec): string[] {
        return [...super.addColumn(table, column), ...this.comments(table, [column])]
    }

    protected changeColumn(table: string, column: ColumnSpec): string[] {
        const name = this.quote(column.name)
        const type = this.columnType(column)
        const changes = [
            `alter column ${name} type ${type} using ${name}::${type}`,
            `alter column ${name} ${column.nullable ? 'drop' : 'set'} not null`,
            `alter column ${name} ${column.default === undefined ? 'drop default' : `set default ${this.defaultExpression(column)}`}`,
            `drop constraint if exists ${this.quote(checkName(table, column.name))}`,
        ]
        if (column.type === 'enum') changes.push(`add ${this.#check(column, table)}`)
        return [`alter table ${this.quote(table)} ${changes.join(', ')}`, ...this.comments(table, [column])]
    }

    /** The same expression the query builder's `whereFullText()` writes, so the planner uses the index. */
    protected fullTextIndex(table: string, index: IndexSpec): string {
        const vectors = index.columns.map((column) => `to_tsvector('${index.language}', coalesce(${this.quote(column)}, ''))`).join(' || ')
        return `create index ${this.quote(index.name)} on ${this.quote(table)} using gin ((${vectors}))`
    }

    protected override indexReference(table: string, name: string): string {
        const [schema] = splitTable(table)
        return schema === null ? this.quote(name) : `${this.quote(schema)}.${this.quote(name)}`
    }

    async dropAllTables(connection: DatabaseConnection): Promise<void> {
        const views = (await connection.run(this.viewsQuery(), 'schema.dropAllTables()')).rows.map((row) => this.quote(String(row.name)))
        if (views.length > 0) await connection.run(statement(`drop view if exists ${views.join(', ')} cascade`), 'schema.dropAllTables()')
        const tables = (await connection.run(this.tablesQuery(), 'schema.dropAllTables()')).rows.map((row) => this.quote(String(row.name)))
        if (tables.length > 0)
            await connection.run(statement(`drop table if exists ${tables.join(', ')} cascade`), 'schema.dropAllTables()')
    }

    withoutForeignKeyConstraints<T>(connection: DatabaseConnection, work: () => T | Promise<T>): Promise<T> {
        return connection.transaction(async () => {
            await connection.run(sql`set constraints all deferred`, 'schema.withoutForeignKeyConstraints()')
            return work()
        })
    }

    tablesQuery(): Sql {
        return sql`select c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where c.relkind in ('r', 'p') and not c.relispartition and n.nspname = current_schema()
            and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e')
            order by c.relname`
    }

    viewsQuery(): Sql {
        return sql`select c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where c.relkind in ('v', 'm') and n.nspname = current_schema()
            and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e')
            order by c.relname`
    }

    columnsQuery(table: string): Sql {
        const [schema, name] = splitTable(table)
        return sql`select a.attname as name, format_type(a.atttypid, a.atttypmod) as type, t.typname as type_name,
            not a.attnotnull as nullable, pg_get_expr(d.adbin, d.adrelid) as "default", col_description(c.oid, a.attnum) as comment,
            a.attidentity as identity
            from pg_attribute a
            join pg_class c on c.oid = a.attrelid
            join pg_namespace n on n.oid = c.relnamespace
            join pg_type t on t.oid = a.atttypid
            left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
            where c.relname = ${name} and n.nspname = coalesce(${schema}::text, current_schema()) and a.attnum > 0 and not a.attisdropped
            order by a.attnum`
    }

    /** PostgreSQL reports a literal default with its cast (`'draft'::character varying`, `'-1'::integer`): without it. */
    protected readDefault(value: unknown): string | null {
        if (value === null || value === undefined) return null
        const text = String(value)
        const cast = /^'((?:[^']|'')*)'::([a-z ]+)$/i.exec(text)
        if (cast === null) return text
        const numeric = /^(smallint|integer|bigint|numeric|real|double precision)$/i.test(cast[2]!) && /^-?\d+(\.\d+)?$/.test(cast[1]!)
        return numeric ? cast[1]! : `'${cast[1]}'`
    }

    readColumns(rows: readonly Row[]): ColumnInfo[] {
        return rows.map((row) => {
            const fallback = this.readDefault(row.default)
            return {
                name: String(row.name),
                type: String(row.type),
                typeName: String(row.type_name),
                nullable: flag(row.nullable),
                default: fallback,
                autoIncrement: row.identity === 'a' || row.identity === 'd' || (fallback?.startsWith('nextval(') ?? false),
                comment: row.comment === null || row.comment === undefined ? null : String(row.comment),
            }
        })
    }

    indexesQuery(table: string): Sql {
        const [schema, name] = splitTable(table)
        return sql`select ic.relname as name, string_agg(a.attname, ',' order by k.ord) as columns,
            i.indisunique as "unique", i.indisprimary as "primary"
            from pg_index i
            join pg_class tc on tc.oid = i.indrelid
            join pg_namespace tn on tn.oid = tc.relnamespace
            join pg_class ic on ic.oid = i.indexrelid
            join lateral unnest(i.indkey) with ordinality as k(num, ord) on true
            left join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.num
            where tc.relname = ${name} and tn.nspname = coalesce(${schema}::text, current_schema())
            group by ic.relname, i.indisunique, i.indisprimary
            order by ic.relname`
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
        const [schema, name] = splitTable(table)
        return sql`select c.conname as name, string_agg(la.attname, ',' order by k.ord) as columns, fc.relname as foreign_table,
            string_agg(fa.attname, ',' order by k.ord) as foreign_columns, c.confupdtype as on_update, c.confdeltype as on_delete
            from pg_constraint c
            join pg_class tc on c.conrelid = tc.oid
            join pg_namespace tn on tn.oid = tc.relnamespace
            join pg_class fc on c.confrelid = fc.oid
            join lateral unnest(c.conkey) with ordinality as k(num, ord) on true
            join pg_attribute la on la.attrelid = c.conrelid and la.attnum = k.num
            join pg_attribute fa on fa.attrelid = c.confrelid and fa.attnum = c.confkey[k.ord]
            where c.contype = 'f' and tc.relname = ${name} and tn.nspname = coalesce(${schema}::text, current_schema())
            group by c.conname, fc.relname, c.confupdtype, c.confdeltype
            order by c.conname`
    }

    readForeignKeys(rows: readonly Row[]): ForeignKeyInfo[] {
        return rows.map((row) => ({
            name: String(row.name),
            columns: list(row.columns),
            foreignTable: String(row.foreign_table),
            foreignColumns: list(row.foreign_columns),
            onDelete: actions[String(row.on_delete)] ?? 'no action',
            onUpdate: actions[String(row.on_update)] ?? 'no action',
        }))
    }
}
