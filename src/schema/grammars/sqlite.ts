// SQLite's schema grammar. SQLite can add and rename a column in place, and little else: changing or dropping a column,
// a primary key or a foreign key rebuilds the table (SQLite's documented procedure: create the new table, copy the rows,
// drop the old one, rename the new one, recreate its indexes and triggers), inside a transaction.
//
// Dropping the old table while foreign keys are on would delete (or orphan) the rows of tables that reference it, so a
// rebuild runs with foreign keys off and checks them all before it commits. SQLite cannot switch foreign keys inside a
// transaction: the migrator switches them off around each migration; outside a migration the rebuild does it itself.
import { type DatabaseConnection, type Row, type Sql, sql } from '../../db/index.ts'
import { type ColumnSpec, type IndexSpec, type SchemaCommand, SchemaDefinitionError, type SchemaPlan } from '../blueprint.ts'
import { type ColumnInfo, type ForeignKeyInfo, flag, type IndexInfo, list, SchemaGrammar, splitTable, statement } from './grammar.ts'
import {
    constraintName,
    indexedPart,
    isConstraint,
    isPrimaryConstraint,
    leadingName,
    namesIn,
    parseCreateTable,
    renameIndexStatement,
} from './sqlite-text.ts'

/** A row whose foreign key points at nothing, as `pragma foreign_key_check` reports it. */
export class ForeignKeyViolationError extends SchemaDefinitionError {
    constructor(table: string, violations: readonly Row[]) {
        const shown = violations
            .slice(0, 5)
            .map((row) => `row ${String(row.rowid)} of "${String(row.table)}" points at a missing row of "${String(row.parent)}"`)
        super(
            `After changing "${table}", ${violations.length} row${violations.length === 1 ? '' : 's'} break${violations.length === 1 ? 's' : ''} a foreign key: ${shown.join('; ')}${violations.length > 5 ? '; …' : ''}. Nothing was changed. Fix or delete those rows first.`,
        )
    }
}

export class SqliteSchemaGrammar extends SchemaGrammar {
    readonly transactionalDdl = true
    override readonly fullTextIndexes = false

    columnType(column: ColumnSpec): string {
        switch (column.type) {
            case 'tinyInteger':
            case 'smallInteger':
            case 'integer':
            case 'bigInteger':
                return 'integer'
            case 'decimal':
                return `decimal(${column.precision}, ${column.scale})`
            case 'float':
                return 'float'
            case 'double':
                return 'double'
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
            case 'jsonb':
                return 'json'
            case 'date':
                return 'date'
            case 'time':
                return 'time'
            case 'timestamp':
                return 'timestamp'
            case 'binary':
                return 'blob'
            case 'uuid':
                return 'varchar(36)'
            case 'ulid':
                return 'char(26)'
            case 'vector':
                return this.unsupported('vector columns', 'SQLite has no vector type. Use PostgreSQL with pgvector, or MySQL 9.')
        }
    }

    /** The same fixed-width UTC text the value codecs write (`2026-12-05 10:00:00.123000`), so times compare as text. */
    currentDefault(column: ColumnSpec): string {
        return column.type === 'date' ? "(date('now'))" : "(strftime('%Y-%m-%d %H:%M:%f000', 'now'))"
    }

    columnDefinition(column: ColumnSpec, _table: string, options: { inlinePrimary: boolean }): string {
        let text = `${this.quote(column.name)} ${this.columnType(column)}`
        if (column.autoIncrement) {
            if (!options.inlinePrimary) {
                throw new SchemaDefinitionError(
                    `SQLite's generated key "${column.name}" is the table's whole primary key; it cannot be part of another. Remove id() or the primary key.`,
                )
            }
            text += ' primary key autoincrement'
        }
        text += `${column.nullable ? ' null' : ' not null'}${this.defaultClause(column)}`
        if (column.type === 'enum') text += ` check (${this.quote(column.name)} in (${this.enumValues(column)}))`
        return text
    }

    protected changeColumn(): string[] {
        throw new SchemaDefinitionError('SQLite changes a column by rebuilding the table.')
    }

    /**
     * The statements of a change, for `toSql()`. A change SQLite makes by rebuilding the table, or an index rename,
     * starts from the table's definition in the database, so it cannot be shown without one.
     */
    override compileAlter(plan: SchemaPlan): string[] {
        const offline = plan.commands.find((command) => command.type === 'renameIndex' || this.#rebuilds(command))
        if (offline !== undefined) {
            throw new SchemaDefinitionError(
                `SQLite makes this change to "${plan.table}" (${offline.type === 'column' ? `${offline.column.change ? 'changing' : 'adding'} "${offline.column.name}"` : offline.type}) by rebuilding the table from its definition in the database, so toSql() cannot show it. Run schema.alter(), and read the statements it ran on the mimar:db.query channel.`,
            )
        }
        return super.compileAlter(plan)
    }

    protected fullTextIndex(): null {
        return null
    }

    override dropIndexStatement(_table: string, _kind: IndexSpec['kind'], name: string): string {
        return `drop index ${this.quote(name)}`
    }

    /** Changes that SQLite cannot make with ALTER TABLE. */
    #rebuilds(command: SchemaCommand): boolean {
        switch (command.type) {
            case 'column': {
                const { column } = command
                if (column.change || column.autoIncrement) return true
                // ADD COLUMN takes neither NOT NULL without a default nor an expression as the default.
                if (!column.nullable && column.default === undefined) return true
                return column.default !== undefined && column.default.kind !== 'value'
            }
            case 'dropColumn':
            case 'foreign':
            case 'dropForeign':
                return true
            case 'index':
                return command.index.kind === 'primary'
            case 'dropIndex':
                return command.kind === 'primary'
            default:
                return false
        }
    }

    override async alter(connection: DatabaseConnection, plan: SchemaPlan): Promise<void> {
        const run = (text: string) => connection.run(statement(text), 'schema.alter()')
        if (!plan.commands.some((command) => this.#rebuilds(command))) {
            await (connection.inTransaction()
                ? this.#inPlace(connection, plan)
                : connection.transaction(() => this.#inPlace(connection, plan)))
            return
        }
        // Renames first, in place: SQLite then updates the indexes, triggers, views and foreign keys that name the column.
        for (const command of plan.commands) {
            if (command.type === 'renameColumn') {
                await run(`alter table ${this.quote(plan.table)} rename column ${this.quote(command.from)} to ${this.quote(command.to)}`)
            }
        }
        const commands = plan.commands.filter((command) => command.type !== 'renameColumn')
        const rebuild = () => this.#rebuild(connection, plan.table, commands)
        const { rows } = await connection.run(sql`pragma foreign_keys`, 'schema.alter()')
        if (!flag(rows[0]?.foreign_keys)) {
            await (connection.inTransaction() ? rebuild() : connection.transaction(rebuild))
            return
        }
        if (connection.inTransaction()) {
            const referencing = await this.#referencing(connection, plan.table)
            if (referencing.length > 0) {
                throw new SchemaDefinitionError(
                    `SQLite changes "${plan.table}" by rebuilding it, and ${referencing.map((name) => `"${name}"`).join(', ')} reference${referencing.length === 1 ? 's' : ''} it. With foreign keys on, dropping the old table would delete or orphan their rows, and SQLite cannot switch foreign keys off inside a transaction. Make the change in a migration: npx mimar migrate switches them off around each one.`,
                )
            }
            await rebuild()
            await this.#check(connection, plan.table)
            return
        }
        await connection.dedicated(async () => {
            await run('pragma foreign_keys = off')
            try {
                await connection.transaction(async () => {
                    await rebuild()
                    await this.#check(connection, plan.table)
                })
            } finally {
                await run('pragma foreign_keys = on')
            }
        })
    }

    /** The changes ALTER TABLE can make, in order. */
    async #inPlace(connection: DatabaseConnection, plan: SchemaPlan): Promise<void> {
        const run = (text: string) => connection.run(statement(text), 'schema.alter()')
        for (const command of plan.commands) {
            if (command.type === 'renameIndex') {
                const { rows } = await connection.run(
                    sql`select sql from sqlite_master where type = 'index' and name = ${command.from} and sql is not null`,
                    'schema.alter()',
                )
                if (rows.length === 0) throw new SchemaDefinitionError(`"${plan.table}" has no index named "${command.from}" to rename.`)
                await run(`drop index ${this.quote(command.from)}`)
                await run(renameIndexStatement(String(rows[0]!.sql), this.quote(command.to)))
                continue
            }
            for (const text of this.alterCommand(plan.table, this.quote(plan.table), command)) await run(text)
        }
    }

    async #referencing(connection: DatabaseConnection, table: string): Promise<string[]> {
        const { rows } = await connection.run(
            sql`select distinct m.name as name from sqlite_master m join pragma_foreign_key_list(m.name) f
                where m.type = 'table' and m.name != ${table} and lower(f."table") = lower(${table}) order by m.name`,
            'schema.alter()',
        )
        return rows.map((row) => String(row.name))
    }

    async #check(connection: DatabaseConnection, table: string): Promise<void> {
        const { rows } = await connection.run(sql`pragma foreign_key_check`, 'schema.alter()')
        if (rows.length > 0) throw new ForeignKeyViolationError(table, rows)
    }

    /** Rebuilds `table` with `commands` applied. Runs inside a transaction, with foreign keys off or checked by the caller. */
    async #rebuild(connection: DatabaseConnection, table: string, commands: readonly SchemaCommand[]): Promise<void> {
        const run = (text: string) => connection.run(statement(text), 'schema.alter()')
        const name = splitTable(table)[1]
        const { rows: master } = await connection.run(
            sql`select type, name, sql from sqlite_master where tbl_name = ${name} and sql is not null order by rowid`,
            'schema.alter()',
        )
        const created = master.find((row) => row.type === 'table')
        if (created === undefined) throw new SchemaDefinitionError(`There is no table "${table}" to alter.`)
        const parsed = parseCreateTable(String(created.sql))
        let columns: { name: string; definition: string }[] = []
        let constraints: string[] = []
        for (const definition of parsed.definitions) {
            if (isConstraint(definition)) constraints.push(definition)
            else columns.push({ name: leadingName(definition), definition })
        }
        const copied = new Set(columns.map((column) => column.name.toLowerCase()))
        let indexes = master.filter((row) => row.type === 'index').map((row) => ({ name: String(row.name), sql: String(row.sql) }))
        const triggers = master.filter((row) => row.type === 'trigger').map((row) => String(row.sql))
        const added: { name: string; sql: string }[] = []
        const find = (column: string) => columns.findIndex((existing) => existing.name.toLowerCase() === column.toLowerCase())
        const missing = (column: string): never => {
            throw new SchemaDefinitionError(
                `"${table}" has no column "${column}". Its columns are: ${columns.map((existing) => existing.name).join(', ')}.`,
            )
        }

        for (const command of commands) {
            switch (command.type) {
                case 'column': {
                    const definition = this.columnDefinition(command.column, table, { inlinePrimary: true })
                    const at = find(command.column.name)
                    if (command.column.change) {
                        if (at === -1) missing(command.column.name)
                        columns[at] = { name: command.column.name, definition }
                    } else {
                        if (at !== -1) throw new SchemaDefinitionError(`"${table}" already has a column "${command.column.name}".`)
                        columns.push({ name: command.column.name, definition })
                    }
                    break
                }
                case 'dropColumn':
                    for (const column of command.columns) {
                        const at = find(column)
                        if (at === -1) missing(column)
                        columns.splice(at, 1)
                        const lower = column.toLowerCase()
                        copied.delete(lower)
                        constraints = constraints.filter((constraint) => !namesIn(constraint).has(lower))
                        indexes = indexes.filter((index) => !namesIn(indexedPart(index.sql)).has(lower))
                    }
                    break
                case 'index':
                    if (command.index.kind === 'primary') {
                        if (
                            constraints.some(isPrimaryConstraint) ||
                            columns.some((column) => /\bprimary\s+key\b/i.test(column.definition))
                        ) {
                            throw new SchemaDefinitionError(`"${table}" already has a primary key. Drop it first: table.dropPrimary().`)
                        }
                        constraints.push(this.primaryConstraint(table, command.index))
                    } else {
                        const text = this.indexStatement(table, command.index)
                        if (text !== null) added.push({ name: command.index.name, sql: text })
                    }
                    break
                case 'dropIndex': {
                    if (command.kind === 'fullText') break
                    if (command.kind === 'primary') {
                        const before = constraints.length + columns.map((column) => column.definition).join()
                        constraints = constraints.filter((constraint) => !isPrimaryConstraint(constraint))
                        columns = columns.map((column) => ({
                            name: column.name,
                            definition: column.definition.replace(
                                /\s+primary\s+key(\s+(asc|desc))?(\s+on\s+conflict\s+\w+)?(\s+autoincrement)?/i,
                                '',
                            ),
                        }))
                        if (before === constraints.length + columns.map((column) => column.definition).join()) {
                            throw new SchemaDefinitionError(`"${table}" has no primary key to drop.`)
                        }
                        break
                    }
                    const lower = command.name.toLowerCase()
                    const before = indexes.length + added.length
                    indexes = indexes.filter((index) => index.name.toLowerCase() !== lower)
                    const at = added.findIndex((index) => index.name.toLowerCase() === lower)
                    if (at !== -1) added.splice(at, 1)
                    if (indexes.length + added.length === before) {
                        throw new SchemaDefinitionError(
                            `"${table}" has no index named "${command.name}". Its indexes are: ${indexes.map((index) => index.name).join(', ') || 'none'}.`,
                        )
                    }
                    break
                }
                case 'renameIndex': {
                    const index = [...indexes, ...added].find((existing) => existing.name.toLowerCase() === command.from.toLowerCase())
                    if (index === undefined) throw new SchemaDefinitionError(`"${table}" has no index named "${command.from}" to rename.`)
                    index.name = command.to
                    index.sql = renameIndexStatement(index.sql, this.quote(command.to))
                    break
                }
                case 'foreign':
                    constraints.push(this.foreignConstraint(command.foreign))
                    break
                case 'dropForeign': {
                    const at = constraints.findIndex(
                        (constraint) => constraintName(constraint)?.toLowerCase() === command.name.toLowerCase(),
                    )
                    if (at === -1) {
                        const names = constraints.flatMap((constraint) => {
                            const constraintNamed = constraintName(constraint)
                            return constraintNamed !== null && /\bforeign\s+key\b/i.test(constraint) ? [constraintNamed] : []
                        })
                        throw new SchemaDefinitionError(
                            `"${table}" has no foreign key named "${command.name}". Its foreign keys are: ${names.join(', ') || 'none'}.`,
                        )
                    }
                    constraints.splice(at, 1)
                    break
                }
                case 'renameColumn':
                    break
            }
        }

        const temporary = `mimar_rebuild_${name}`
        const kept = columns.filter((column) => copied.has(column.name.toLowerCase())).map((column) => this.quote(column.name))
        const { rows: counters } = await connection.run(
            sql`select count(*) as found from sqlite_master where type = 'table' and name = 'sqlite_sequence'`,
            'schema.alter()',
        )
        const sequences =
            Number(counters[0]?.found) > 0
                ? (await connection.run(sql`select seq from sqlite_sequence where name = ${name}`, 'schema.alter()')).rows
                : []
        await run(
            `create table ${this.quote(temporary)} (${[...columns.map((column) => column.definition), ...constraints].join(', ')})${parsed.tail}`,
        )
        if (kept.length > 0)
            await run(`insert into ${this.quote(temporary)} (${kept.join(', ')}) select ${kept.join(', ')} from ${this.quote(name)}`)
        await run(`drop table ${this.quote(name)}`)
        // The legacy rename leaves views that name the table alone (they are briefly broken while it is dropped).
        await run('pragma legacy_alter_table = on')
        try {
            await run(`alter table ${this.quote(temporary)} rename to ${this.quote(name)}`)
        } finally {
            await run('pragma legacy_alter_table = off')
        }
        const sequence = sequences[0]?.seq
        if (sequence !== undefined && sequence !== null) {
            // AUTOINCREMENT never reuses an id: keep the old table's high-water mark.
            await connection.run(sql`delete from sqlite_sequence where name = ${temporary}`, 'schema.alter()')
            const { affected } = await connection.run(
                sql`update sqlite_sequence set seq = max(seq, ${sequence}) where name = ${name}`,
                'schema.alter()',
            )
            if (affected === 0)
                await connection.run(sql`insert into sqlite_sequence (name, seq) values (${name}, ${sequence})`, 'schema.alter()')
        }
        for (const index of [...indexes, ...added]) await run(index.sql)
        for (const trigger of triggers) await run(trigger)
    }

    async dropAllTables(connection: DatabaseConnection): Promise<void> {
        const drop = async () => {
            for (const row of (await connection.run(this.viewsQuery(), 'schema.dropAllTables()')).rows) {
                await connection.run(statement(`drop view if exists ${this.quote(String(row.name))}`), 'schema.dropAllTables()')
            }
            for (const row of (await connection.run(this.tablesQuery(), 'schema.dropAllTables()')).rows) {
                await connection.run(statement(`drop table if exists ${this.quote(String(row.name))}`), 'schema.dropAllTables()')
            }
        }
        if (connection.inTransaction()) {
            // Every table goes, so nothing is left to violate a foreign key at the commit.
            await connection.run(sql`pragma defer_foreign_keys = on`, 'schema.dropAllTables()')
            await drop()
            return
        }
        await connection.dedicated(async () => {
            const { rows } = await connection.run(sql`pragma foreign_keys`, 'schema.dropAllTables()')
            const on = flag(rows[0]?.foreign_keys)
            if (on) await connection.run(sql`pragma foreign_keys = off`, 'schema.dropAllTables()')
            try {
                await drop()
            } finally {
                if (on) await connection.run(sql`pragma foreign_keys = on`, 'schema.dropAllTables()')
            }
        })
    }

    /** Foreign keys are checked when the transaction commits instead of after each statement. */
    withoutForeignKeyConstraints<T>(connection: DatabaseConnection, work: () => T | Promise<T>): Promise<T> {
        return connection.transaction(async () => {
            await connection.run(sql`pragma defer_foreign_keys = on`, 'schema.withoutForeignKeyConstraints()')
            return work()
        })
    }

    tablesQuery(): Sql {
        return sql`select name from sqlite_master where type = 'table' and name not like 'sqlite!_%' escape '!' order by name`
    }

    viewsQuery(): Sql {
        return sql`select name from sqlite_master where type = 'view' order by name`
    }

    #where(table: string): readonly [string, string] {
        const [schema, name] = splitTable(table)
        return [name, schema ?? 'main']
    }

    columnsQuery(table: string): Sql {
        const [name, schema] = this.#where(table)
        return sql`select name, type, "notnull" as not_null, dflt_value as "default", pk
            from pragma_table_xinfo(${name}, ${schema}) where hidden != 1 order by cid`
    }

    async #tableSql(connection: DatabaseConnection, table: string): Promise<string> {
        const { rows } = await connection.run(
            sql`select sql from sqlite_master where type = 'table' and name = ${splitTable(table)[1]}`,
            'schema.columns()',
        )
        return String(rows[0]?.sql ?? '')
    }

    async readColumns(rows: readonly Row[], table: string, connection: DatabaseConnection): Promise<ColumnInfo[]> {
        const autoIncrement = /\bautoincrement\b/i.test(await this.#tableSql(connection, table))
        const keys = rows.filter((row) => Number(row.pk) > 0).length
        return rows.map((row) => {
            const type = String(row.type ?? '')
            return {
                name: String(row.name),
                type: type.toLowerCase(),
                typeName: type.toLowerCase().replace(/\s*\(.*$/, ''),
                nullable: !flag(row.not_null) && Number(row.pk) === 0,
                default: row.default === null || row.default === undefined ? null : String(row.default),
                autoIncrement: autoIncrement && keys === 1 && Number(row.pk) === 1 && type.toLowerCase() === 'integer',
                comment: null,
            }
        })
    }

    indexesQuery(table: string): Sql {
        const [name, schema] = this.#where(table)
        return sql`select il.name as name, il."unique" as "unique", il.origin as origin,
            (select group_concat(ii.name, ',') from pragma_index_info(il.name, ${schema}) ii) as columns
            from pragma_index_list(${name}, ${schema}) il order by il.name`
    }

    async readIndexes(rows: readonly Row[], table: string, connection: DatabaseConnection): Promise<IndexInfo[]> {
        const indexes: IndexInfo[] = rows.map((row) => ({
            name: row.origin === 'pk' ? 'primary' : String(row.name),
            columns: list(row.columns),
            unique: flag(row.unique),
            primary: row.origin === 'pk',
        }))
        if (!indexes.some((index) => index.primary)) {
            // An INTEGER PRIMARY KEY is the rowid itself and has no index of its own.
            const { rows: columns } = await connection.run(this.columnsQuery(table), 'schema.indexes()')
            const keys = columns
                .filter((column) => Number(column.pk) > 0)
                .sort((a, b) => Number(a.pk) - Number(b.pk))
                .map((column) => String(column.name))
            if (keys.length > 0) indexes.unshift({ name: 'primary', columns: keys, unique: true, primary: true })
        }
        return indexes
    }

    foreignKeysQuery(table: string): Sql {
        const [name, schema] = this.#where(table)
        return sql`select id, seq, "table" as foreign_table, "from" as "column", "to" as foreign_column, on_update, on_delete
            from pragma_foreign_key_list(${name}, ${schema}) order by id, seq`
    }

    async readForeignKeys(rows: readonly Row[], table: string, connection: DatabaseConnection): Promise<ForeignKeyInfo[]> {
        // SQLite does not report a foreign key's name: it is read from the table's definition.
        const named = new Map<string, string>()
        for (const definition of parseCreateTable(await this.#tableSql(connection, table)).definitions) {
            const constraintNamed = constraintName(definition)
            const columns = /\bforeign\s+key\s*\(([^)]*)\)/i.exec(definition)?.[1]
            if (constraintNamed !== null && columns !== undefined) {
                named.set([...namesIn(columns)].join(','), constraintNamed)
            }
        }
        const keys = new Map<
            number,
            { columns: string[]; foreignTable: string; foreignColumns: string[]; onDelete: string; onUpdate: string }
        >()
        for (const row of rows) {
            const id = Number(row.id)
            let key = keys.get(id)
            if (key === undefined) {
                key = {
                    columns: [],
                    foreignTable: String(row.foreign_table),
                    foreignColumns: [],
                    onDelete: String(row.on_delete).toLowerCase(),
                    onUpdate: String(row.on_update).toLowerCase(),
                }
                keys.set(id, key)
            }
            key.columns.push(String(row.column))
            key.foreignColumns.push(row.foreign_column === null ? '' : String(row.foreign_column))
        }
        return [...keys.values()].map((key) => ({
            name: named.get(key.columns.map((column) => column.toLowerCase()).join(',')) ?? null,
            ...key,
        }))
    }
}
