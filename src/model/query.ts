// The runtime side of `Post.query()`: the query builder, given the model's column names, and returning instances.
// Its public type is `Query` (types.ts), which checks the column names and values against the model.
import { DatabaseManager, emptyState, QueryBuilder, type QuerySource, type QueryState, RecordNotFoundError, type Row } from '../db/index.ts'
import { scope } from '../scope/index.ts'
import { InvalidModelValueError, ModelNotFoundError } from './errors.ts'
import { type ColumnMeta, type ModelMeta, readModelValue } from './meta.ts'

/** What a model query needs from its model. The model module implements it; tests may too. */
export interface QueryModel {
    readonly table: string
    readonly primaryKey: string
    readonly prototype: object
    /** `Post`, for messages. */
    readonly displayName: string
    readonly meta: ModelMeta
    /** Values for `update()` and `increment()` through the query: converted for storage, `updatedAt` added. */
    prepareUpdate(values: unknown, helper: string): Promise<Record<string, unknown>>
}

/** A non-enumerable mark on a row: the connection it was read from, so that its writes go there too. */
export const connectionKey: unique symbol = Symbol('mimar.model.connection')

export interface ModelSource extends QuerySource<object> {
    readonly model: QueryModel
    readonly connection: string | undefined
}

/** The column a property names: `publishedAt` → `published_at`, `posts.publishedAt` → `posts.published_at`. */
function columnName(meta: ModelMeta, name: string): string {
    const direct = meta.byProperty.get(name)
    if (direct !== undefined) return direct.name
    const dot = name.lastIndexOf('.')
    if (dot > 0 && name.slice(0, dot) === meta.table) {
        const column = meta.byProperty.get(name.slice(dot + 1))
        if (column !== undefined) return `${meta.table}.${column.name}`
    }
    return name
}

/** The column a property names, for converting what a terminal read. */
function columnOf(meta: ModelMeta, name: string): ColumnMeta | undefined {
    const dot = name.lastIndexOf('.')
    return meta.byProperty.get(dot > 0 && name.slice(0, dot) === meta.table ? name.slice(dot + 1) : name)
}

/** Whether the query reads whole rows (`*` or `posts.*`), which become instances; chosen columns are plain objects. */
function readsWholeRows(state: QueryState): boolean {
    return (
        state.columns.length === 0 ||
        state.columns.some((item) => item.type === 'column' && (item.name === '*' || item.name.endsWith('.*')))
    )
}

/** A result row as a model instance, or as a plain object with the chosen columns. */
export function hydrateRow(model: QueryModel, row: Row, whole: boolean, connection: string | undefined): object {
    const target: Record<string, unknown> = whole ? Object.create(model.prototype) : {}
    for (const [key, value] of Object.entries(row)) {
        const column = model.meta.byName.get(key)
        if (column === undefined) target[key] = value
        else target[column.property] = readModelValue(model.displayName, column, value)
    }
    if (whole && connection !== undefined) Object.defineProperty(target, connectionKey, { value: connection })
    return target
}

/** The source of a model's queries: its connection, its column names, its instances. */
export function modelSource(model: QueryModel, connection: string | undefined): ModelSource {
    return {
        model,
        connection,
        runner: () => scope(`${model.displayName}.query()`).app.resolve(DatabaseManager).connection(connection),
        column: (name) => columnName(model.meta, name),
        hydrate: (row, state) => hydrateRow(model, row, readsWholeRows(state), connection),
        key: model.primaryKey,
    }
}

/** A builder on the model's table that converts nothing it writes: what the model's own writes use. */
export function baseQuery(model: QueryModel, connection: string | undefined): QueryBuilder<object> {
    return new QueryBuilder(modelSource(model, connection), { ...emptyState, from: { type: 'table', name: model.meta.table } })
}

/** The runtime query of a model. */
export class ModelQuery extends QueryBuilder<object> {
    readonly #model: QueryModel

    constructor(source: ModelSource, state?: QueryState) {
        super(source, state)
        this.#model = source.model
    }

    /** A query on the model's table. */
    static for(model: QueryModel, connection: string | undefined): ModelQuery {
        return new ModelQuery(modelSource(model, connection), { ...emptyState, from: { type: 'table', name: model.meta.table } })
    }

    #read(column: string, value: unknown): unknown {
        const meta = columnOf(this.#model.meta, column)
        return meta === undefined ? value : readModelValue(this.#model.displayName, meta, value)
    }

    /** The row with the key; ModelNotFoundError (404) when there is none. */
    async findOrFail(id: unknown): Promise<object> {
        const row = await this.find(id)
        if (row === null) throw new ModelNotFoundError(this.#model.displayName, [id])
        return row
    }

    /** The rows with these keys, in no particular order. */
    async findMany(ids: readonly unknown[]): Promise<object[]> {
        if (!Array.isArray(ids)) throw new InvalidModelValueError(`${this.#model.displayName}.findMany() takes an array of keys.`)
        if (ids.length === 0) return []
        return this.whereIn(this.#model.primaryKey, ids).get()
    }

    override async firstOrFail(): Promise<object> {
        const row = await this.first()
        if (row === null) throw new ModelNotFoundError(this.#model.displayName)
        return row
    }

    override async sole(): Promise<object> {
        try {
            return await super.sole()
        } catch (error) {
            if (error instanceof RecordNotFoundError) throw new ModelNotFoundError(this.#model.displayName)
            throw error
        }
    }

    override async value<V = unknown>(column: string): Promise<V | null> {
        return this.#read(column, await super.value(column)) as V | null
    }

    override async pluck<V = unknown>(column: string): Promise<V[]> {
        return (await super.pluck(column)).map((value) => this.#read(column, value)) as V[]
    }

    override async min<V = unknown>(column: string): Promise<V | null> {
        return this.#read(column, await super.min(column)) as V | null
    }

    override async max<V = unknown>(column: string): Promise<V | null> {
        return this.#read(column, await super.max(column)) as V | null
    }

    /** Writes the values to every matching row: converted for storage, with `updatedAt`, but without hooks. */
    override async update(values: Record<string, unknown>): Promise<number> {
        return super.update(await this.#model.prepareUpdate(values, 'update()'))
    }

    override async increment(column: string, by: number | bigint = 1, extra: Record<string, unknown> = {}): Promise<number> {
        return super.increment(column, by, await this.#model.prepareUpdate(extra, 'increment()'))
    }

    override async decrement(column: string, by: number | bigint = 1, extra: Record<string, unknown> = {}): Promise<number> {
        return super.decrement(column, by, await this.#model.prepareUpdate(extra, 'decrement()'))
    }
}
