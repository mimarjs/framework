// Model/schema drift: each model's declared columns compared with its live table. Models are the source of the types,
// so a column the table lacks, a nullability that differs, or a column of another family of types makes the types
// wrong. `model:check` reports it and fails; `migrate` warns about it in `local` and `testing`.
import { type ColumnInfo, schema } from '../schema/index.ts'
import type { ColumnKind } from './columns.ts'
import { displayName, infoOf, type RuntimeModel } from './model.ts'

/** One difference between a model and its table. */
export interface Drift {
    /** `Post`. */
    readonly model: string
    readonly table: string
    /** The property, or null for the table itself. */
    readonly property: string | null
    readonly message: string
}

const integers = [
    'int',
    'int2',
    'int4',
    'int8',
    'integer',
    'bigint',
    'smallint',
    'mediumint',
    'tinyint',
    'serial',
    'bigserial',
    'smallserial',
]
const texts = [
    'varchar',
    'character varying',
    'char',
    'character',
    'bpchar',
    'text',
    'tinytext',
    'mediumtext',
    'longtext',
    'citext',
    'nvarchar',
    'nchar',
    'clob',
]

/** The type names each kind of column may have, as the databases report them. */
const families: Readonly<Record<ColumnKind, readonly string[]>> = {
    id: integers,
    foreignId: integers,
    integer: integers,
    bigint: integers,
    float: ['float', 'float4', 'float8', 'double', 'double precision', 'real'],
    decimal: ['decimal', 'numeric'],
    string: texts,
    text: texts,
    password: texts,
    encrypted: texts,
    ulid: texts,
    uuid: ['uuid', ...texts, 'binary'],
    enum: ['enum', ...texts],
    boolean: ['bool', 'boolean', 'tinyint', 'bit', 'integer'],
    json: ['json', 'jsonb', 'text', 'longtext'],
    timestamp: ['timestamp', 'timestamptz', 'timestamp with time zone', 'timestamp without time zone', 'datetime'],
    date: ['date'],
    time: ['time', 'timetz', 'time with time zone', 'time without time zone'],
    binary: ['bytea', 'blob', 'binary', 'varbinary', 'tinyblob', 'mediumblob', 'longblob'],
    vector: ['vector', 'blob', 'text', 'json'],
}

/** What the schema builder would make for a kind, for the messages. */
const described: Readonly<Record<ColumnKind, string>> = {
    id: 'an integer',
    foreignId: 'an integer',
    integer: 'an integer',
    bigint: 'an integer',
    float: 'a floating-point number',
    decimal: 'a decimal',
    string: 'text',
    text: 'text',
    password: 'text',
    encrypted: 'text',
    ulid: 'text',
    uuid: 'a UUID',
    enum: 'text or an enum',
    boolean: 'a boolean',
    json: 'JSON',
    timestamp: 'a timestamp',
    date: 'a date',
    time: 'a time',
    binary: 'bytes',
    vector: 'a vector',
}

/** The differences between one model and its table on the current connection (or `connection`). */
export async function compareModel(model: RuntimeModel, connection?: string): Promise<Drift[]> {
    const info = infoOf(model)
    const name = displayName(model)
    const table = info.meta.table
    const builder = connection === undefined ? schema : schema.connection(connection)
    const drift = (property: string | null, message: string): Drift => Object.freeze({ model: name, table, property, message })
    if (!(await builder.hasTable(table))) {
        return [drift(null, `${name}: the table "${table}" does not exist. Create it in a migration, or name the model's table.`)]
    }
    const live = new Map<string, ColumnInfo>()
    for (const column of await builder.columns(table)) live.set(column.name.toLowerCase(), column)
    const found: Drift[] = []
    for (const column of info.meta.columns) {
        const at = `${name}.${column.property}`
        const actual = live.get(column.name.toLowerCase())
        if (actual === undefined) {
            found.push(drift(column.property, `${at}: the table "${table}" has no column "${column.name}".`))
            continue
        }
        const { kind, nullable } = column.options
        if (nullable && !actual.nullable) {
            found.push(
                drift(
                    column.property,
                    `${at} is nullable() in the model, and the column "${column.name}" is NOT NULL: writing null fails.`,
                ),
            )
        } else if (!nullable && actual.nullable) {
            found.push(
                drift(
                    column.property,
                    `${at} is not nullable in the model, and the column "${column.name}" accepts NULL: a null read from it breaks the type. Add .nullable(), or make the column NOT NULL.`,
                ),
            )
        }
        const type = actual.typeName.toLowerCase()
        if (type !== '' && !families[kind].includes(type)) {
            found.push(
                drift(
                    column.property,
                    `${at} is declared column.${kind}(), which reads ${described[kind]}, and the column "${column.name}" is ${actual.type}.`,
                ),
            )
        }
    }
    return found
}

/** The differences between each model and its table, in the models' order. */
export async function compareModels(models: readonly RuntimeModel[], connection?: string): Promise<Drift[]> {
    const found: Drift[] = []
    for (const model of models) found.push(...(await compareModel(model, connection)))
    return found
}
