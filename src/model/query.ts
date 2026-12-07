// The runtime side of `Post.query()`: the query builder, given the model's column names, and returning instances.
// Its public type is `Query` (types.ts), which checks the column names and values against the model. `with()` adds
// relationships to load: the query keeps them as a tree and loads them, one query each, onto the rows it reads.
// `has()` and `withCount()` read a relationship through a subquery correlated with the query's own rows.
import {
    DatabaseManager,
    emptyState,
    type Operator,
    QueryBuilder,
    type QuerySource,
    type QueryState,
    RecordNotFoundError,
    type Row,
    sql,
} from '../db/index.ts'
import {
    type CursorOptions,
    CursorPaginator,
    cursorContext,
    decodeCursor,
    encodeCursor,
    InvalidPageError,
    type PageOptions,
    Paginator,
    pageContext,
    perPageOf,
    SimplePaginator,
} from '../pagination/index.ts'
import { scope } from '../scope/index.ts'
import { camel } from '../str/index.ts'
import {
    InvalidModelValueError,
    ModelDefinitionError,
    ModelNotFoundError,
    RelationNotLoadedError,
    UnknownModelColumnError,
} from './errors.ts'
import type { RelationKeys } from './keys.ts'
import { type ColumnMeta, type ModelMeta, readModelValue, setColumn } from './meta.ts'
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

/** The alias of a subquery's table when it reads the table its parent query reads: a relationship of a model to itself. */
const selfAlias = 'mimar_related'

/** The prefix of the pivot columns a many-to-many query reads beside the related rows. */
const pivotPrefix = 'mimar_pivot_'

/** On a row read through a many-to-many relationship: its pivot row's keys and the columns the relationship reads. */
export const pivotKey: unique symbol = Symbol('mimar.model.pivot')

/** The prefix of the aliases of the tables a through relationship joins on its way. */
const throughPrefix = 'mimar_through_'

/** The column a through relationship's query reads beside each row: the parent key it was reached from. */
const throughOwner = `${throughPrefix}owner`

/** On a row read through a through relationship: the parent key it was reached from. */
export const throughKey: unique symbol = Symbol('mimar.model.through')

/** A relationship query of one row, as `post.related('comments')` makes it: the row, and the relationship. */
export interface RelationOwner {
    readonly parent: QueryModel
    readonly row: object
    readonly relation: ResolvedRelation
}

/** What a many-to-many query reads from its pivot table. Column names. */
export interface PivotRead {
    readonly table: string
    readonly foreignKey: string
    readonly relatedKey: string
    /** The columns the relationship asks for, read onto `.pivot` with the two keys. */
    readonly columns: readonly string[]
}

/** A column computed by a subquery: `commentsCount`, `tagsExists`, `ordersSumTotal`. */
export interface Computed {
    readonly alias: string
    readonly kind: 'count' | 'exists' | 'sum'
}

/** What a model query needs from its model. The model module implements it; tests may too. */
export interface QueryModel {
    readonly table: string
    readonly primaryKey: string
    /** The column `fromRoute()` and `route()` use: the model's `routeKey`, or its primary key. */
    readonly routeKey: string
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
    /** Creates a row as the model's `create()` does, on the connection given. */
    create(values: unknown, connection: string | undefined): Promise<object>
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
    /** The name the table goes by in the query, when it is not its own: a subquery on the table its parent reads. */
    readonly alias: string | undefined
    /** The columns subqueries compute, converted as they are read. */
    readonly computed: readonly Computed[]
    /** The pivot columns read beside the rows, for a many-to-many relationship. */
    readonly pivot: PivotRead | undefined
    /** For `post.related(name)`: the row and the relationship. */
    readonly owner: RelationOwner | undefined
    /** The rows are read through a through relationship, with the parent key each was reached from. */
    readonly through: boolean
}

/** How a model query is made: what it loads and computes, and how its columns are written. */
export interface SourceOptions {
    readonly loads?: readonly LoadNode[] | undefined
    readonly qualified?: boolean | undefined
    readonly alias?: string | undefined
    readonly computed?: readonly Computed[] | undefined
    readonly pivot?: PivotRead | undefined
    readonly owner?: RelationOwner | undefined
    readonly through?: boolean | undefined
}

/**
 * The column a property names: `publishedAt` → `published_at`, `posts.publishedAt` → `posts.published_at`. When
 * `qualified`, a bare property gets the table too (or its alias): `posts.published_at`.
 */
function columnName(meta: ModelMeta, name: string, qualified: boolean, alias: string | undefined): string {
    const direct = meta.byProperty.get(name)
    if (direct !== undefined) return qualified ? `${alias ?? meta.table}.${direct.name}` : direct.name
    const dot = name.lastIndexOf('.')
    const head = name.slice(0, dot)
    if (dot > 0 && (head === meta.table || head === alias)) {
        const column = meta.byProperty.get(name.slice(dot + 1))
        if (column !== undefined) return `${head}.${column.name}`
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
    const byName = model.meta.byName
    for (const key of Object.keys(row)) {
        const column = byName.get(key)
        if (column === undefined) target[key] = row[key]
        else setColumn(target, column, readModelValue(model.displayName, column, row[key]))
    }
    if (!whole) return target
    if (connection !== undefined) Object.defineProperty(target, connectionKey, { value: connection })
    return guardRow(model, target)
}

/**
 * A result row of a model query: the pivot's columns taken out for `.pivot`, the computed columns converted (counts
 * and sums to numbers, `exists` to a boolean), the rest made into an instance or a plain object.
 */
function readRow(source: ModelSource, row: Row, state: QueryState): object {
    const { model, pivot, computed } = source
    let values: Record<string, unknown> = row
    let held: Record<string, unknown> | undefined
    let reachedFrom: unknown
    if (source.through && throughOwner in row) {
        reachedFrom = row[throughOwner]
        values = { ...row }
        delete values[throughOwner]
    }
    if (pivot !== undefined && `${pivotPrefix}owner` in row) {
        values = {}
        held = { [pivot.foreignKey]: row[`${pivotPrefix}owner`], [pivot.relatedKey]: row[`${pivotPrefix}related`] }
        for (const column of pivot.columns) held[column] = row[`${pivotPrefix}${column}`]
        for (const [key, value] of Object.entries(row)) if (!key.startsWith(pivotPrefix)) values[key] = value
    }
    if (computed.length > 0) {
        if (values === row) values = { ...row }
        for (const { alias, kind } of computed) {
            const value = values[alias]
            values[alias] = kind === 'exists' ? value !== null && value !== undefined : Number(value ?? 0)
        }
    }
    const target = hydrateRow(model, values, readsWholeRows(state), source.connection)
    if (source.through) Object.defineProperty(target, throughKey, { value: reachedFrom })
    if (held !== undefined) {
        Object.defineProperty(target, pivotKey, { value: held })
        if (pivot !== undefined && pivot.columns.length > 0) (target as Record<string, unknown>).pivot = held
    }
    return target
}

/** The source of a model's queries: its connection, its column names, its instances, the relationships to load. */
export function modelSource(model: QueryModel, connection: string | undefined, options: SourceOptions = {}): ModelSource {
    const loads = options.loads ?? []
    const qualified = options.qualified ?? false
    const alias = options.alias
    const source: ModelSource = {
        model,
        connection,
        loads,
        qualified,
        alias,
        computed: options.computed ?? [],
        pivot: options.pivot,
        owner: options.owner,
        through: options.through ?? false,
        runner: () => scope(`${model.displayName}.query()`).app.resolve(DatabaseManager).connection(connection),
        column: (name) => columnName(model.meta, name, qualified, alias),
        hydrate: (row, state) => readRow(source, row, state),
        ...(loads.length > 0 ? { complete: (rows: readonly object[]) => model.load(rows, loads, connection) } : {}),
        key: model.primaryKey,
    }
    return source
}

/** What a many-to-many relationship reads from its pivot table; undefined for the other kinds. */
export function pivotRead(relation: ResolvedRelation): PivotRead | undefined {
    if (relation.keys.kind !== 'belongsToMany') return undefined
    const options = (relation.relation.options as { pivot?: { columns?: readonly string[]; timestamps?: boolean } }).pivot ?? {}
    return {
        ...relation.keys.pivot,
        columns: [...(options.columns ?? []), ...(options.timestamps === true ? ['created_at', 'updated_at'] : [])],
    }
}

/** A many-to-many query joined to its pivot table: `inner join posts_tags on posts_tags.tag_id = tags.id`. */
export function joinPivot(query: ModelQuery, relation: ResolvedRelation): ModelQuery {
    if (relation.keys.kind !== 'belongsToMany') return query
    const { pivot, relatedKey } = relation.keys
    const column = relation.related.meta.byProperty.get(relatedKey)?.name ?? relatedKey
    return query.join(pivot.table, `${pivot.table}.${pivot.relatedKey}`, `${query.tableName}.${column}`)
}

/** A many-to-many query joined to its pivot table, reading the pivot's keys and columns beside each related row. */
export function readPivot(query: ModelQuery, relation: ResolvedRelation): ModelQuery {
    const pivot = pivotRead(relation)
    if (pivot === undefined) return query
    const columns = [
        `${pivot.table}.${pivot.foreignKey} as ${pivotPrefix}owner`,
        `${pivot.table}.${pivot.relatedKey} as ${pivotPrefix}related`,
        ...pivot.columns.map((column) => `${pivot.table}.${column} as ${pivotPrefix}${column}`),
    ]
    const joined = joinPivot(query, relation)
    // A constraint that chose the related row's columns keeps them; otherwise the whole row is read.
    return query.toSubquery().state.columns.length > 0 ? joined.addSelect(...columns) : joined.select(`${query.tableName}.*`, ...columns)
}

/** Whether a relationship follows others. */
export function isThrough(relation: ResolvedRelation): boolean {
    return relation.keys.kind === 'hasManyThrough' || relation.keys.kind === 'hasOneThrough'
}

/**
 * The relationships a through relationship follows, each resolved on the model the one before it reaches. A path is
 * two or three relationships of the other kinds, and ends at the model the relationship declares.
 */
export function throughSteps(model: QueryModel, relation: ResolvedRelation): ResolvedRelation[] {
    if (relation.keys.kind !== 'hasManyThrough' && relation.keys.kind !== 'hasOneThrough') return []
    const path = relation.keys.through
    const declared = `${model.displayName}.${relation.name} follows "${path.join('.')}"`
    if (path.length < 2 || path.length > maxDepth) {
        throw new ModelDefinitionError(
            `${declared}. A through relationship follows two or three relationships the model declares: ${relation.keys.kind}(() => ${relation.related.displayName}, 'environments.deployments').`,
        )
    }
    const steps: ResolvedRelation[] = []
    let current = model
    for (const name of path) {
        if (!current.relationNames.includes(name)) {
            throw new ModelDefinitionError(`${declared}, and ${current.displayName} has no relationship "${name}".`)
        }
        const step = current.relation(name)
        if (isThrough(step)) {
            throw new ModelDefinitionError(
                `${declared}, and ${current.displayName}.${name} is itself a through relationship. Follow the relationships it follows.`,
            )
        }
        steps.push(step)
        current = step.related
    }
    if (current !== relation.related) {
        throw new ModelDefinitionError(
            `${declared}, which reaches ${current.displayName}, and it is declared to reach ${relation.related.displayName}.`,
        )
    }
    return steps
}

/** A through relationship's query, joined back along its path: `owner` is the column matched against the parent's `parentKey`. */
export interface ThroughJoin {
    readonly query: ModelQuery
    readonly owner: string
    readonly parentKey: string
}

/**
 * Joins the query of the last relationship's model back along the path, each table it passes under its own alias,
 * and applies the scopes the relationships on the way declare. The first relationship says which column holds the
 * parent's key.
 */
export function joinThrough(query: ModelQuery, steps: readonly ResolvedRelation[]): ThroughJoin {
    const last = steps.length - 1
    const alias = (index: number) => (index === last ? query.tableName : `${throughPrefix}${index + 1}`)
    const column = (index: number, property: string) =>
        `${alias(index)}.${steps[index]?.related.meta.byProperty.get(property)?.name ?? property}`
    let joined = query
    for (let index = last; index >= 1; index--) {
        const keys = steps[index]!.keys
        const near = `${steps[index - 1]!.related.meta.table} as ${alias(index - 1)}`
        if (keys.kind === 'hasOne' || keys.kind === 'hasMany') {
            joined = joined.join(near, column(index, keys.foreignKey), column(index - 1, keys.localKey))
        } else if (keys.kind === 'belongsTo') {
            joined = joined.join(near, column(index - 1, keys.foreignKey), column(index, keys.ownerKey))
        } else if (keys.kind === 'belongsToMany') {
            const pivot = `${throughPrefix}${index + 1}_pivot`
            joined = joined
                .join(`${keys.pivot.table} as ${pivot}`, `${pivot}.${keys.pivot.relatedKey}`, column(index, keys.relatedKey))
                .join(near, column(index - 1, keys.localKey), `${pivot}.${keys.pivot.foreignKey}`)
        }
    }
    // The scopes on the way: the last relationship's applies to the query itself, the others' through their keys.
    joined = narrow(steps[last]!, joined, undefined, 'relations()')
    for (let index = 0; index < last; index++) {
        const step = steps[index]!
        if (step.relation.options.scope === undefined) continue
        const key = step.related.primaryKey
        const scoped = narrow(step, ModelQuery.for(step.related, query.connection), undefined, 'relations()').select(key)
        joined = joined.whereIn(column(index, key), scoped)
    }
    const first = steps[0]!.keys
    switch (first.kind) {
        case 'hasOne':
        case 'hasMany':
            return { query: joined, owner: column(0, first.foreignKey), parentKey: first.localKey }
        case 'belongsTo':
            return { query: joined, owner: column(0, first.ownerKey), parentKey: first.foreignKey }
        case 'belongsToMany': {
            const pivot = `${throughPrefix}1_pivot`
            return {
                query: joined.join(`${first.pivot.table} as ${pivot}`, `${pivot}.${first.pivot.relatedKey}`, column(0, first.relatedKey)),
                owner: `${pivot}.${first.pivot.foreignKey}`,
                parentKey: first.localKey,
            }
        }
        default:
            throw new ModelDefinitionError(`A through relationship cannot start with another through relationship.`)
    }
}

/** A through relationship's query reading the whole rows (or the columns it chose) and the parent key each was reached from. */
export function readThrough(join: ThroughJoin): ModelQuery {
    const owner = `${join.owner} as ${throughOwner}`
    return join.query.toSubquery().state.columns.length > 0
        ? join.query.addSelect(owner)
        : join.query.select(`${join.query.tableName}.*`, owner)
}

/** A relationship's query narrowed by its declared scope, then by the constraint a call gave. Each returns the query. */
export function narrow(relation: ResolvedRelation, query: ModelQuery, constrain: unknown, helper: string): ModelQuery {
    let narrowed = query
    const apply = (by: string, change: unknown) => {
        if (change === undefined) return
        if (typeof change !== 'function') {
            throw new InvalidModelValueError(`${by} takes a function for ${relation.name}: (query) => query.where(…).`)
        }
        const changed: unknown = change(narrowed)
        if (!(changed instanceof ModelQuery)) {
            throw new InvalidModelValueError(
                `The function given to ${by} for ${relation.name} must return the query it was given, with its clauses added.`,
            )
        }
        narrowed = changed
    }
    apply('relations()', relation.relation.options.scope)
    apply(helper, constrain)
    return narrowed
}

/**
 * The related rows of each row `parent` reads, as a subquery correlated with it: `comments.post_id = posts.id`. Its
 * columns carry the table, so that a name cannot resolve to the parent's; a model related to itself gets an alias.
 */
function correlated(parent: ModelQuery, relation: ResolvedRelation, constrain: unknown, helper: string): ModelQuery {
    const related = relation.related
    const outerName = parent.tableName
    const outer = (property: string) => `${outerName}.${parent.model.meta.byProperty.get(property)?.name ?? property}`
    const alias = related.meta.table === outerName ? selfAlias : undefined
    let query = ModelQuery.for(related, parent.connection, { qualified: true, alias })
    const keys = relation.keys
    switch (keys.kind) {
        case 'belongsTo':
            query = query.whereColumn(keys.ownerKey, outer(keys.foreignKey))
            break
        case 'hasOne':
        case 'hasMany':
            query = query.whereColumn(keys.foreignKey, outer(keys.localKey))
            break
        case 'belongsToMany':
            query = joinPivot(query, relation).whereColumn(`${keys.pivot.table}.${keys.pivot.foreignKey}`, outer(keys.localKey))
            break
        case 'hasManyThrough':
        case 'hasOneThrough': {
            const join = joinThrough(query, throughSteps(parent.model, relation))
            query = join.query.whereColumn(join.owner, outer(join.parentKey))
            break
        }
    }
    return narrow(relation, query, constrain, helper)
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
/**
 * A route parameter as a value of the column it names, or undefined when it cannot be one: `abc` for an integer key,
 * a malformed UUID. Those are "not found", never a database error.
 */
function routeValue(column: ColumnMeta, text: string): unknown {
    switch (column.options.kind) {
        case 'id':
        case 'foreignId':
        case 'integer':
        case 'bigint': {
            if (!/^-?\d+$/.test(text)) return undefined
            if (column.options.asBigInt) return BigInt(text)
            const value = Number(text)
            return Number.isSafeInteger(value) ? value : undefined
        }
        case 'uuid':
            return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(text) ? text : undefined
        case 'ulid':
            return /^[0-9A-HJKMNP-TV-Z]{26}$/i.test(text) ? text : undefined
        case 'enum':
            return column.options.values?.includes(text) ? text : undefined
        default:
            return text
    }
}

/**
 * A value a database rule looks up, as a value of the column, or undefined when it cannot be one: `abc` or `1.5` for
 * an integer column, a malformed UUID. The rule then fails without a query.
 */
export function lookupValue(column: ColumnMeta, value: unknown): unknown {
    if (typeof value === 'string') return routeValue(column, value)
    if (typeof value === 'number' && ['id', 'foreignId', 'integer', 'bigint'].includes(column.options.kind)) {
        if (!Number.isSafeInteger(value)) return undefined
        return column.options.asBigInt ? BigInt(value) : value
    }
    return value
}

/** The column kinds a route parameter can name a row by. */
const routeKinds: readonly string[] = ['id', 'foreignId', 'integer', 'bigint', 'uuid', 'ulid', 'string', 'text', 'enum']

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
        const table = options.alias === undefined ? model.meta.table : `${model.meta.table} as ${options.alias}`
        return new ModelQuery(modelSource(model, connection, options), { ...emptyState, from: { type: 'table', name: table } })
    }

    /** This query, of the same class, with its source changed. */
    #rebuild(options: SourceOptions): ModelQuery {
        const current = this.#source
        const source = modelSource(this.#model, current.connection, {
            loads: current.loads,
            qualified: current.qualified,
            alias: current.alias,
            computed: current.computed,
            pivot: current.pivot,
            owner: current.owner,
            ...options,
        })
        const Query = this.constructor as new (source: ModelSource, state: QueryState) => ModelQuery
        return new Query(source, this.toSubquery().state)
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

    /** The name the query's table goes by: its alias, or the table. */
    get tableName(): string {
        return this.#source.alias ?? this.#model.meta.table
    }

    /** For `post.related(name)`: the row and the relationship. */
    get owner(): RelationOwner | undefined {
        return this.#source.owner
    }

    /** Loads relationships with the rows: `with('user', 'comments.user')`, or `with('comments', (comments) => …)`. */
    with(...args: unknown[]): ModelQuery {
        return this.#rebuild({ loads: mergeLoads(this.#source.loads, parseLoads(this.#model, 'with()', args)) })
    }

    // ── conditions on relationships ──────────────────────────────────────────────────────────────────────────────

    /** The rows with related rows: `has('comments')`, `has('comments', '>=', 3)`, `has('comments.user')`. */
    has(path: string, operator: Operator = '>=', count = 1): ModelQuery {
        return this.#has('has()', 'and', false, path, undefined, operator, count)
    }

    orHas(path: string, operator: Operator = '>=', count = 1): ModelQuery {
        return this.#has('orHas()', 'or', false, path, undefined, operator, count)
    }

    /** The rows with related rows that match: `whereHas('comments', (comments) => comments.where('approved', true))`. */
    whereHas(path: string, constrain?: (query: ModelQuery) => unknown, operator: Operator = '>=', count = 1): ModelQuery {
        return this.#has('whereHas()', 'and', false, path, constrain, operator, count)
    }

    orWhereHas(path: string, constrain?: (query: ModelQuery) => unknown, operator: Operator = '>=', count = 1): ModelQuery {
        return this.#has('orWhereHas()', 'or', false, path, constrain, operator, count)
    }

    /** The rows without related rows: `doesntHave('comments')`. */
    doesntHave(path: string): ModelQuery {
        return this.#has('doesntHave()', 'and', true, path, undefined, '>=', 1)
    }

    orDoesntHave(path: string): ModelQuery {
        return this.#has('orDoesntHave()', 'or', true, path, undefined, '>=', 1)
    }

    /** The rows without related rows that match. */
    whereDoesntHave(path: string, constrain?: (query: ModelQuery) => unknown): ModelQuery {
        return this.#has('whereDoesntHave()', 'and', true, path, constrain, '>=', 1)
    }

    orWhereDoesntHave(path: string, constrain?: (query: ModelQuery) => unknown): ModelQuery {
        return this.#has('orWhereDoesntHave()', 'or', true, path, constrain, '>=', 1)
    }

    /**
     * One relationship condition. A path is nested conditions: `has('comments.user')` is the posts with a comment
     * that has a user; the constraint and the count apply to the last relationship.
     */
    #has(
        helper: string,
        boolean: 'and' | 'or',
        not: boolean,
        path: unknown,
        constrain: unknown,
        operator: Operator,
        count: unknown,
    ): ModelQuery {
        const short = helper.replace('()', '')
        if (typeof path !== 'string' || path === '') {
            throw new InvalidModelValueError(
                `${helper} takes the name of a relationship of ${this.#model.displayName}: ${short}('comments').`,
            )
        }
        if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) {
            throw new InvalidModelValueError(`${helper} counts related rows with a whole number of 0 or more, not ${String(count)}.`)
        }
        const names = path.split('.')
        if (names.length > maxDepth) {
            throw new InvalidModelValueError(
                `${helper} was given "${path}", ${names.length} relationships deep. Paths go at most ${maxDepth} deep; go deeper in a callback: whereHas('${names[0]}', (query) => query.has('${names.slice(1).join('.')}')).`,
            )
        }
        const [head = '', ...rest] = names
        const relation = this.#model.relation(head)
        const nested = rest.length > 0
        const inner = nested
            ? (query: ModelQuery) => query.#has(helper, 'and', false, rest.join('.'), constrain, operator, count)
            : constrain
        const [op, n] = nested ? (['>=', 1] as const) : ([operator, count] as const)
        const query = correlated(this, relation, inner, helper)
        // At least one, or none: an exists subquery. Any other count is compared.
        const some = (op === '>=' && n === 1) || (op === '>' && n === 0) || (op === '!=' && n === 0)
        const none = (op === '<' && n === 1) || (op === '=' && n === 0) || (op === '<=' && n === 0)
        if (some || none) {
            const absent = not !== none
            if (boolean === 'and') return absent ? this.whereNotExists(query) : this.whereExists(query)
            return absent ? this.orWhereNotExists(query) : this.orWhereExists(query)
        }
        const counted = query.reorder().select().selectRaw(sql`count(*)`)
        if (boolean === 'and') return not ? this.whereNot(counted, op, n) : this.where(counted, op, n)
        return not ? this.orWhereNot(counted, op, n) : this.orWhere(counted, op, n)
    }

    /** The rows a `belongsTo` relationship points from `rows` to: `whereBelongsTo(user)`, `whereBelongsTo(users, 'editor')`. */
    whereBelongsTo(rows: object | readonly object[], name?: string): ModelQuery {
        return this.#belongsTo('whereBelongsTo()', 'and', rows, name)
    }

    orWhereBelongsTo(rows: object | readonly object[], name?: string): ModelQuery {
        return this.#belongsTo('orWhereBelongsTo()', 'or', rows, name)
    }

    #belongsTo(helper: string, boolean: 'and' | 'or', rows: unknown, name: unknown): ModelQuery {
        const display = this.#model.displayName
        const list: unknown[] = Array.isArray(rows) ? rows : [rows]
        if (list.some((row) => typeof row !== 'object' || row === null)) {
            throw new InvalidModelValueError(
                `${helper} takes a row, or an array of rows, of the model a belongsTo relationship of ${display} points at.`,
            )
        }
        if (name !== undefined && typeof name !== 'string') {
            throw new InvalidModelValueError(
                `${helper} takes the rows, then the name of the relationship: ${helper.replace('()', '')}(user, 'editor').`,
            )
        }
        const relation = name === undefined ? this.#inferBelongsTo(helper, list[0] as object | undefined) : this.#model.relation(name)
        if (relation.keys.kind !== 'belongsTo') {
            throw new InvalidModelValueError(
                `${helper} takes a belongsTo relationship, and ${display}.${relation.name} is a ${relation.keys.kind}.`,
            )
        }
        const { foreignKey, ownerKey } = relation.keys
        for (const row of list) {
            if (!Object.prototype.isPrototypeOf.call(relation.related.prototype, row as object)) {
                throw new InvalidModelValueError(
                    `${helper} was given a row that is not a ${relation.related.displayName}, the model ${display}.${relation.name} points at.`,
                )
            }
        }
        const keys = list.map((row) => (row as Record<string, unknown>)[ownerKey])
        return boolean === 'and' ? this.whereIn(foreignKey, keys) : this.orWhereIn(foreignKey, keys)
    }

    /** The one belongsTo relationship that points at the row's model. */
    #inferBelongsTo(helper: string, row: object | undefined): ResolvedRelation {
        const display = this.#model.displayName
        const short = helper.replace('()', '')
        if (row === undefined) {
            throw new InvalidModelValueError(
                `${helper} was given no rows, so it cannot tell which relationship to use. Name it: ${short}(users, 'user').`,
            )
        }
        const matches = this.#model.relationNames
            .map((each) => this.#model.relation(each))
            .filter((each) => each.keys.kind === 'belongsTo' && Object.prototype.isPrototypeOf.call(each.related.prototype, row))
        const [only] = matches
        if (matches.length === 1 && only !== undefined) return only
        const model = (Object.getPrototypeOf(row) as { constructor?: { name?: string } } | null)?.constructor?.name || 'the row'
        if (matches.length === 0) {
            throw new InvalidModelValueError(
                `${display} has no belongsTo relationship to ${model}, so ${helper} cannot match the row. Pass a row of a model ${display} belongs to, or name the relationship.`,
            )
        }
        throw new InvalidModelValueError(
            `${display} has ${matches.length} belongsTo relationships to ${model}: ${matches.map((each) => each.name).join(', ')}. Name the one to use: ${short}(row, '${matches[0]?.name}').`,
        )
    }

    // ── computed columns ─────────────────────────────────────────────────────────────────────────────────────────

    /** Adds `<name>Count` to each row: `withCount('comments')`, `withCount('comments', (comments) => …)`. */
    withCount(...args: unknown[]): ModelQuery {
        return this.#computeEach('withCount()', 'count', args)
    }

    /** Adds `<name>Exists`, a boolean, to each row: `withExists('tags')`. */
    withExists(...args: unknown[]): ModelQuery {
        return this.#computeEach('withExists()', 'exists', args)
    }

    /** Adds `<name>Sum<Column>` to each row: `withSum('orders', 'total')` adds `ordersSumTotal`. */
    withSum(name: string, column: string, constrain?: (query: ModelQuery) => unknown): ModelQuery {
        return this.#compute('withSum()', 'sum', name, column, constrain)
    }

    #computeEach(helper: string, kind: 'count' | 'exists', args: readonly unknown[]): ModelQuery {
        if (args.length === 2 && typeof args[1] === 'function') return this.#compute(helper, kind, args[0], undefined, args[1])
        let query: ModelQuery = this
        for (const name of args) query = query.#compute(helper, kind, name, undefined, undefined)
        return query
    }

    #compute(helper: string, kind: Computed['kind'], name: unknown, column: unknown, constrain: unknown): ModelQuery {
        const display = this.#model.displayName
        const short = helper.replace('()', '')
        if (typeof name !== 'string' || name === '' || name.includes('.')) {
            throw new InvalidModelValueError(
                `${helper} takes names of ${display}'s own relationships, or one name and a function: ${short}('comments'), ${short}('comments', (comments) => comments.where(…)).`,
            )
        }
        const relation = this.#model.relation(name)
        const many = ['hasMany', 'belongsToMany', 'hasManyThrough'].includes(relation.keys.kind)
        if (kind !== 'exists' && !many) {
            throw new InvalidModelValueError(
                `${helper} aggregates a relationship of many rows, and ${display}.${name} is a ${relation.keys.kind}, of one. Use withExists('${name}').`,
            )
        }
        const query = correlated(this, relation, constrain, helper).reorder().select()
        let alias: string
        let selected: ModelQuery
        if (kind === 'count') {
            alias = `${name}Count`
            selected = query.selectRaw(sql`count(*)`)
        } else if (kind === 'exists') {
            alias = `${name}Exists`
            selected = query.selectRaw(sql`1`).limit(1)
        } else {
            const related = relation.related
            const meta = typeof column === 'string' ? related.meta.byProperty.get(column) : undefined
            if (meta === undefined || typeof column !== 'string') {
                throw new UnknownModelColumnError(
                    related.displayName,
                    String(column),
                    related.meta.columns.map((each) => each.property),
                )
            }
            alias = `${name}Sum${column.charAt(0).toUpperCase()}${column.slice(1)}`
            selected = query.selectRaw(sql`sum(${sql.identifier(`${query.tableName}.${meta.name}`)})`)
        }
        // The computed column is read beside the whole row, unless the query chose its columns.
        const base = this.toSubquery().state.columns.length === 0 ? this.select(`${this.tableName}.*`) : this
        return base.selectSub(selected, alias).#rebuild({ computed: [...this.#source.computed, { alias, kind }] })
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

    /**
     * The row a route parameter names, among the rows of this query: `Post.query().scope(published).fromRoute(request,
     * 'post')`, or `user.related('posts').fromRoute(request, 'post')`, which is a 404 for another user's post.
     */
    async fromRoute(request: unknown, name: unknown, column?: unknown): Promise<object> {
        const model = this.#model
        const helper = `${model.displayName}.fromRoute()`
        const params = (request as { params?: unknown } | null | undefined)?.params
        if (params === null || typeof params !== 'object') {
            throw new InvalidModelValueError(
                `${helper} takes the request first, then the parameter's name: ${model.displayName}.fromRoute(request, '${camel(model.displayName)}').`,
            )
        }
        const values = params as Readonly<Record<string, unknown>>
        if (typeof name !== 'string' || typeof values[name] !== 'string') {
            const names = Object.keys(values)
            throw new InvalidModelValueError(
                `${helper}: the request has no route parameter ${typeof name === 'string' ? `"${name}"` : 'by that name'}. ${names.length === 0 ? 'Its route has none.' : `Its parameters are: ${names.join(', ')}.`}`,
            )
        }
        const property = column ?? model.routeKey
        const meta = typeof property === 'string' ? model.meta.byProperty.get(property) : undefined
        if (meta === undefined) {
            throw new UnknownModelColumnError(
                model.displayName,
                String(property),
                model.meta.columns.map((each) => each.property),
            )
        }
        if (!routeKinds.includes(meta.options.kind) || meta.options.hidden) {
            throw new InvalidModelValueError(
                `${helper} finds a row by a key or a text column, and ${meta.property} is ${meta.options.hidden ? 'hidden' : `a ${meta.options.kind} column`}.`,
            )
        }
        const text = values[name] as string
        const value = routeValue(meta, text)
        const row = value === undefined ? null : await this.where(meta.property, value).first()
        if (row === null) {
            throw new ModelNotFoundError(
                model.displayName,
                [value ?? text],
                meta.property === model.primaryKey ? undefined : `No ${model.displayName} has ${meta.property} "${text}".`,
            )
        }
        return row
    }

    // ── pages ────────────────────────────────────────────────────────────────────────────────────────────────────

    /** A page of rows and the total: `paginate(15)` reads `?page=` from the current request. */
    async paginate(perPage = 15, options: PageOptions = {}): Promise<Paginator<object>> {
        const size = perPageOf('paginate()', perPage)
        const context = pageContext('paginate()', options)
        const total = await this.count()
        const data = (context.page - 1) * size < total ? await this.forPage(context.page, size).get() : []
        return new Paginator({
            data,
            total,
            perPage: size,
            currentPage: context.page,
            path: context.path,
            pageName: context.pageName,
            query: context.query,
        })
    }

    /** A page of rows without the total: one query, reading one row more than a page to know whether another follows. */
    async simplePaginate(perPage = 15, options: PageOptions = {}): Promise<SimplePaginator<object>> {
        const size = perPageOf('simplePaginate()', perPage)
        const context = pageContext('simplePaginate()', options)
        const rows = await this.limit(size + 1)
            .offset((context.page - 1) * size)
            .get()
        return new SimplePaginator({
            data: rows.slice(0, size),
            perPage: size,
            currentPage: context.page,
            hasMore: rows.length > size,
            path: context.path,
            pageName: context.pageName,
            query: context.query,
        })
    }

    /**
     * A page of rows after (or before) a position, by the query's order and then the primary key: rows added or removed
     * while a client pages do not shift the pages. `?cursor=` holds the position, signed.
     */
    async cursorPaginate(perPage = 15, options: CursorOptions = {}): Promise<CursorPaginator<object>> {
        const helper = 'cursorPaginate()'
        const size = perPageOf(helper, perPage)
        const context = cursorContext(helper, options)
        const keyset = this.#keyset(helper)
        const columns = keyset.map((key) => key.column)
        const cursor = decodeCursor(context.cursor, columns)
        const backwards = cursor !== null && !cursor.next
        let query: ModelQuery = this.reorder()
        for (const key of keyset) query = query.orderBy(key.column, (key.direction === 'asc') !== backwards ? 'asc' : 'desc')
        if (cursor !== null) {
            const after = (group: ModelQuery, index: number): ModelQuery => {
                const key = keyset[index]!
                const value = cursor.values[index]
                const operator = (key.direction === 'asc') !== backwards ? '>' : '<'
                if (index === keyset.length - 1) return group.where(key.column, operator, value)
                return group
                    .where(key.column, operator, value)
                    .orWhere((tied: ModelQuery) => tied.where(key.column, '=', value).where((rest: ModelQuery) => after(rest, index + 1)))
            }
            query = query.where((group: ModelQuery) => after(group, 0))
        }
        const rows = await query.limit(size + 1).get()
        const more = rows.length > size
        const data = rows.slice(0, size)
        if (backwards) data.reverse()
        const position = (row: object | undefined, next: boolean): string | null => {
            if (row === undefined) return null
            const values = keyset.map((key) => {
                const value = (row as Record<string, unknown>)[key.property]
                if (value === undefined) {
                    throw new InvalidPageError(
                        `${helper} orders by ${key.property}, and the rows do not have it. A query that selects columns must select ${key.property} too.`,
                    )
                }
                if (value === null) {
                    throw new InvalidPageError(
                        `${helper} orders by ${key.property}, and a row holds null there, which a cursor cannot continue from. Leave those rows out with whereNotNull('${key.property}'), or order by another column.`,
                    )
                }
                return value
            })
            return encodeCursor({ columns, values, next })
        }
        // Laravel's rule: going forward, a next page exists when the query found more; going back, when there was a cursor.
        const hasNext = cursor === null ? more : cursor.next ? more : true
        const hasPrevious = cursor === null ? false : cursor.next ? true : more
        return new CursorPaginator({
            data,
            perPage: size,
            path: context.path,
            nextCursor: hasNext ? position(data.at(-1), true) : null,
            prevCursor: hasPrevious ? position(data[0], false) : null,
            cursorName: context.cursorName,
            query: context.query,
        })
    }

    /** The columns a cursor holds: the query's orders, then the primary key when they do not include it. */
    #keyset(helper: string): { column: string; property: string; direction: 'asc' | 'desc' }[] {
        const meta = this.#model.meta
        const keyset: { column: string; property: string; direction: 'asc' | 'desc' }[] = []
        for (const order of this.toSubquery().state.orders) {
            if (order.type !== 'column') {
                throw new InvalidPageError(
                    `${helper} continues from the last row by the values of the ordering columns, so it needs orderBy() on columns, not orderByRaw() or inRandomOrder().`,
                )
            }
            const dot = order.column.lastIndexOf('.')
            const table = dot > 0 ? order.column.slice(0, dot) : undefined
            const column = meta.byName.get(dot > 0 ? order.column.slice(dot + 1) : order.column)
            if (column === undefined || (table !== undefined && table !== this.tableName)) {
                throw new InvalidPageError(
                    `${helper} orders by ${order.column}, which is not a column of ${this.#model.displayName}. A cursor holds the values of the model's own columns.`,
                )
            }
            keyset.push({ column: order.column, property: column.property, direction: order.direction })
        }
        const key = this.#model.primaryKey
        if (!keyset.some((entry) => entry.property === key)) {
            const name = meta.byProperty.get(key)?.name ?? key
            const column = this.#source.qualified || this.#source.alias !== undefined ? `${this.tableName}.${name}` : name
            keyset.push({ column, property: key, direction: 'asc' })
        }
        return keyset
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
