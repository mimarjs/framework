// The runtime side of `Post.query()`: the query builder, given the model's column names, and returning instances.
// Its public type is `Query` (types.ts), which checks the column names and values against the model. `with()` adds
// relationships to load: the query keeps them as a tree and loads them, one query each, onto the rows it reads.
import { camel } from '../str/index.ts'
import { DatabaseManager, emptyState, QueryBuilder, type QuerySource, type QueryState, RecordNotFoundError, type Row } from '../db/index.ts'
import { scope } from '../scope/index.ts'
import { InvalidModelValueError, ModelNotFoundError, RelationNotLoadedError } from './errors.ts'
import type { RelationKeys } from './keys.ts'
import { type ColumnMeta, type ModelMeta, readModelValue } from './meta.ts'
import type { Relation } from './relations.ts'

/** A relationship of a model, with the related model and the keys resolved. */
export interface ResolvedRelation {
    readonly name: string
    readonly relation: Relation
    readonly related: QueryModel
    readonly keys: RelationKeys
}

/** One relationship to load: the constraint on its query, and what to load on its rows in turn. */
export interface LoadNode {
    readonly name: string
    readonly constrain: ((query: ModelQuery) => unknown) | undefined
    readonly children: readonly LoadNode[]
}

/** Relationship paths are at most this many relationships deep; deeper ones are loaded in a callback. */
const maxDepth = 3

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
    /** The names of the model's relationships. */
    readonly relationNames: readonly string[]
    /** A relationship, resolved. UnknownRelationError when the model declares none of that name. */
    relation(name: string): ResolvedRelation
    /** Loads relationships onto rows read from this model, with one query per relationship. */
    load(rows: readonly object[], nodes: readonly LoadNode[], connection: string | undefined): Promise<void>
}

/** A non-enumerable mark on a row: the connection it was read from, so that its writes go there too. */
export const connectionKey: unique symbol = Symbol('mimar.model.connection')

export interface ModelSource extends QuerySource<object> {
    readonly model: QueryModel
    readonly connection: string | undefined
    /** The relationships to load onto the rows read. */
    readonly loads: readonly LoadNode[]
    /** Property names are written with the table (`posts.title`), for queries that join another table. */
    readonly qualified: boolean
}

/** How a model query is made: on which connection, with what to load, and whether its columns carry the table. */
interface SourceOptions {
    readonly loads?: readonly LoadNode[]
    readonly qualified?: boolean
}

/**
 * The column a property names: `publishedAt` → `published_at`, `posts.publishedAt` → `posts.published_at`. When
 * `qualified`, a bare property gets the table too: `posts.published_at`.
 */
function columnName(meta: ModelMeta, name: string, qualified: boolean): string {
    const direct = meta.byProperty.get(name)
    if (direct !== undefined) return qualified ? `${meta.table}.${direct.name}` : direct.name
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

/**
 * A row as the application receives it. In `local` and `testing` it is wrapped so that reading a relationship it did
 * not load throws RelationNotLoadedError instead of giving undefined; in production it is the row itself.
 */
export function guardRow(model: QueryModel, row: object): object {
    const environment = scope(model.displayName).app.environment
    if (environment !== 'local' && environment !== 'testing') return row
    const names = model.relationNames
    if (names.length === 0) return row
    return new Proxy(row, {
        get(target, key, receiver) {
            if (typeof key === 'string' && names.includes(key) && !Object.hasOwn(target, key)) {
                throw new RelationNotLoadedError(model.displayName, key, camel(model.displayName))
            }
            return Reflect.get(target, key, receiver)
        },
    })
}

/** A result row as a model instance, or as a plain object with the chosen columns. */
export function hydrateRow(model: QueryModel, row: Row, whole: boolean, connection: string | undefined): object {
    const target: Record<string, unknown> = whole ? Object.create(model.prototype) : {}
    for (const [key, value] of Object.entries(row)) {
        const column = model.meta.byName.get(key)
        if (column === undefined) target[key] = value
        else target[column.property] = readModelValue(model.displayName, column, value)
    }
    if (!whole) return target
    if (connection !== undefined) Object.defineProperty(target, connectionKey, { value: connection })
    return guardRow(model, target)
}

/** The source of a model's queries: its connection, its column names, its instances, the relationships to load. */
export function modelSource(model: QueryModel, connection: string | undefined, options: SourceOptions = {}): ModelSource {
    const loads = options.loads ?? []
    const qualified = options.qualified ?? false
    return {
        model,
        connection,
        loads,
        qualified,
        runner: () => scope(`${model.displayName}.query()`).app.resolve(DatabaseManager).connection(connection),
        column: (name) => columnName(model.meta, name, qualified),
        hydrate: (row, state) => hydrateRow(model, row, readsWholeRows(state), connection),
        ...(loads.length > 0 ? { complete: (rows: readonly object[]) => model.load(rows, loads, connection) } : {}),
        key: model.primaryKey,
    }
}

/** A builder on the model's table that converts nothing it writes: what the model's own writes use. */
export function baseQuery(model: QueryModel, connection: string | undefined): QueryBuilder<object> {
    return new QueryBuilder(modelSource(model, connection), { ...emptyState, from: { type: 'table', name: model.meta.table } })
}

/** `nodes` with `added` merged in: a relationship named twice is loaded once, with the later constraint. */
export function mergeLoads(nodes: readonly LoadNode[], added: readonly LoadNode[]): LoadNode[] {
    const merged = [...nodes]
    for (const node of added) {
        const index = merged.findIndex((each) => each.name === node.name)
        const earlier = merged[index]
        if (earlier === undefined) merged.push(node)
        else
            merged[index] = {
                name: node.name,
                constrain: node.constrain ?? earlier.constrain,
                children: mergeLoads(earlier.children, node.children),
            }
    }
    return merged
}

/**
 * The relationships named by the arguments of `with()`, `load()` and `loadMany()`: paths (`'user'`, `'comments.user'`),
 * or one name and a function that constrains its query. Each name is checked against the models it passes through.
 */
export function parseLoads(model: QueryModel, helper: string, args: readonly unknown[]): LoadNode[] {
    const usage = `${helper} takes relationship names ('user', 'comments.user'), or one name and a function: ${helper.replace('()', '')}('comments', (comments) => comments.where(…)).`
    if (args.length === 2 && typeof args[0] === 'string' && typeof args[1] === 'function') {
        if (args[0].includes('.')) {
            throw new InvalidModelValueError(
                `${helper} constrains one relationship of ${model.displayName}, not the path "${args[0]}". Constrain the last one inside a callback: ${helper.replace('()', '')}('${args[0].split('.')[0]}', (query) => query.with('${args[0].split('.').slice(1).join('.')}', …)).`,
            )
        }
        model.relation(args[0])
        return [{ name: args[0], constrain: args[1] as (query: ModelQuery) => unknown, children: [] }]
    }
    let nodes: LoadNode[] = []
    for (const path of args) {
        if (typeof path !== 'string' || path === '') throw new InvalidModelValueError(usage)
        const names = path.split('.')
        if (names.length > maxDepth) {
            throw new InvalidModelValueError(
                `${helper} was given "${path}", ${names.length} relationships deep. Paths go at most ${maxDepth} deep; load deeper ones in a callback: ${helper.replace('()', '')}('${names[0]}', (query) => query.with('${names.slice(1).join('.')}')).`,
            )
        }
        let current = model
        for (const name of names) current = current.relation(name).related
        const build = (index: number): LoadNode => ({
            name: names[index]!,
            constrain: undefined,
            children: index + 1 < names.length ? [build(index + 1)] : [],
        })
        nodes = mergeLoads(nodes, [build(0)])
    }
    return nodes
}

/** The runtime query of a model. */
export class ModelQuery extends QueryBuilder<object> {
    readonly #source: ModelSource
    readonly #model: QueryModel

    constructor(source: ModelSource, state?: QueryState) {
        super(source, state)
        this.#source = source
        this.#model = source.model
    }

    /** A query on the model's table. `qualified` writes the table before each column, for queries that join. */
    static for(model: QueryModel, connection: string | undefined, options: SourceOptions = {}): ModelQuery {
        return new ModelQuery(modelSource(model, connection, options), { ...emptyState, from: { type: 'table', name: model.meta.table } })
    }

    /** The model the query reads. */
    get model(): QueryModel {
        return this.#model
    }

    /** The connection the query runs on: undefined for the current one. */
    get connection(): string | undefined {
        return this.#source.connection
    }

    /** The relationships the query loads. */
    get loads(): readonly LoadNode[] {
        return this.#source.loads
    }

    /** Loads relationships with the rows: `with('user', 'comments.user')`, or `with('comments', (comments) => …)`. */
    with(...args: unknown[]): ModelQuery {
        const loads = mergeLoads(this.#source.loads, parseLoads(this.#model, 'with()', args))
        const source = modelSource(this.#model, this.#source.connection, { loads, qualified: this.#source.qualified })
        return new ModelQuery(source, this.toSubquery().state)
    }

    /** Streams the rows one at a time. It cannot load relationships with them: lazyById() reads a page at a time and can. */
    override cursor(): AsyncGenerator<object> {
        if (this.#source.loads.length > 0) {
            throw new InvalidModelValueError(
                `cursor() reads one ${this.#model.displayName} at a time, so it cannot load relationships with them. Use lazyById(), which reads a page at a time and loads each page's relationships with one query each.`,
            )
        }
        return super.cursor()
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
