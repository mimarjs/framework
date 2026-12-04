// `post.related('comments')`: a relationship as a query, limited to one row, and the writes through it. A hasMany or
// hasOne creates rows that point at the row; a belongsToMany links rows through its pivot table: attach, detach,
// sync and toggle.
import { DatabaseManager, emptyState, type QueryBuilder, type Row } from '../db/index.ts'
import { scope } from '../scope/index.ts'
import { camel } from '../str/index.ts'
import { now } from '../time/index.ts'
import { InvalidModelValueError, ModelDefinitionError } from './errors.ts'
import type { BelongsToManyKeys, HasKeys } from './keys.ts'
import { keyOf } from './loading.ts'
import { readModelValue } from './meta.ts'
import {
    isThrough,
    joinThrough,
    ModelQuery,
    modelSource,
    narrow,
    pivotRead,
    type QueryModel,
    type RelationOwner,
    type ResolvedRelation,
    readPivot,
    readThrough,
    throughSteps,
} from './query.ts'
import type { RelationKind } from './relations.ts'

type Values = Record<string, unknown>

/** A related row's key, as `attach()` and its siblings take and report it. */
export type RelatedKey = number | string | bigint

/** What `sync()` changed: the keys linked, unlinked, and those whose pivot columns it updated. */
export interface SyncChanges {
    readonly attached: RelatedKey[]
    readonly detached: RelatedKey[]
    readonly updated: RelatedKey[]
}

/** What `toggle()` changed. */
export interface ToggleChanges {
    readonly attached: RelatedKey[]
    readonly detached: RelatedKey[]
}

/** What a write through a relationship needs: the relationship, the row's key, and how to name the call. */
interface WriteContext {
    readonly owner: RelationOwner
    readonly relation: ResolvedRelation
    /** The value the related rows point at: the row's local key. */
    readonly key: unknown
    /** `post.related('tags').attach()`, for messages. */
    readonly call: string
}

/** The pivot table's columns, for a many-to-many write. */
interface PivotContext extends WriteContext {
    readonly keys: BelongsToManyKeys
    readonly timestamps: boolean
}

/** The row's own key that a relationship of `kind` points at, or null when the row holds none. */
function localKey(relation: ResolvedRelation, row: object): unknown {
    const keys = relation.keys
    if ('through' in keys) return null
    const property = keys.kind === 'belongsTo' ? keys.foreignKey : keys.localKey
    return (row as Values)[property] ?? null
}

/** Whether a value read from the pivot table equals the one given: `1`, `'1'` and `true` are the same. */
function same(stored: unknown, given: unknown): boolean {
    const plain = (value: unknown) =>
        value === null || value === undefined ? null : typeof value === 'boolean' ? (value ? '1' : '0') : String(value)
    return plain(stored) === plain(given)
}

/** One relationship of one row, as a query of the related rows: `post.related('comments').where(…).get()`. */
export class RelationQuery extends ModelQuery {
    #context(helper: string, kinds: readonly RelationKind[]): WriteContext {
        const owner = this.owner
        if (owner === undefined) throw new ModelDefinitionError(`${helper} writes through a relationship: post.related('tags').${helper}`)
        const { parent, relation, row } = owner
        const variable = camel(parent.displayName)
        const call = `${variable}.related('${relation.name}').${helper}`
        const kind = relation.keys.kind
        if (!kinds.includes(kind)) {
            const instead =
                kind === 'belongsToMany'
                    ? ` To link rows, use ${variable}.related('${relation.name}').attach(…).`
                    : kind === 'hasMany' || kind === 'hasOne'
                      ? ` To add a row, use ${variable}.related('${relation.name}').create({ … }).`
                      : ''
            throw new InvalidModelValueError(
                `${call} is for ${kinds.includes('belongsToMany') ? 'belongsToMany relationships' : 'hasMany and hasOne relationships'}, and ${parent.displayName}.${relation.name} is a ${kind}.${instead}`,
            )
        }
        const key = localKey(relation, row)
        if (key === null) {
            const property = relation.keys.kind === 'belongsTo' ? relation.keys.foreignKey : (relation.keys as HasKeys).localKey
            throw new InvalidModelValueError(`${call} needs the ${parent.displayName}'s ${property}, and this row holds none.`)
        }
        return { owner, relation, key, call }
    }

    #pivot(helper: string): PivotContext {
        const context = this.#context(helper, ['belongsToMany'])
        const options = (context.relation.relation.options as { pivot?: { timestamps?: boolean } }).pivot ?? {}
        return { ...context, keys: context.relation.keys as BelongsToManyKeys, timestamps: options.timestamps === true }
    }

    /** A builder on the pivot table, on this query's connection. */
    #table(context: PivotContext): QueryBuilder<Row> {
        return scope(context.call).app.resolve(DatabaseManager).connection(this.connection).table(context.keys.pivot.table)
    }

    /** The pivot rows of this row only. */
    #links(context: PivotContext): QueryBuilder<Row> {
        return this.#table(context).where(context.keys.pivot.foreignKey, context.key)
    }

    #transaction<T>(context: PivotContext, work: () => Promise<T>): Promise<T> {
        return scope(context.call).app.resolve(DatabaseManager).connection(this.connection).transaction(work)
    }

    /** A related row's key: given as the key itself, or as a row of the related model. */
    #keyOf(context: PivotContext, value: unknown): RelatedKey {
        if (typeof value === 'number' || typeof value === 'string' || typeof value === 'bigint') return value
        const related = context.relation.related
        if (typeof value === 'object' && value !== null && Object.prototype.isPrototypeOf.call(related.prototype, value)) {
            const key = (value as Values)[context.keys.relatedKey]
            if (typeof key === 'number' || typeof key === 'string' || typeof key === 'bigint') return key
        }
        throw new InvalidModelValueError(
            `${context.call} takes keys of ${related.displayName} rows, or the rows themselves, not ${value === null ? 'null' : typeof value}.`,
        )
    }

    /**
     * The keys of a call with the pivot columns to write for each: one key or row, an array of them (all with
     * `values`), or a Map from key to its own values. A key given twice is written once.
     */
    #entries(context: PivotContext, ids: unknown, values: unknown): [RelatedKey, Values][] {
        if (values !== undefined && (typeof values !== 'object' || values === null || Array.isArray(values))) {
            throw new InvalidModelValueError(`${context.call} takes the pivot columns to write as an object: { note: '…' }.`)
        }
        const pairs: [unknown, unknown][] =
            ids instanceof Map
                ? [...ids.entries()]
                : (Array.isArray(ids) ? (ids as unknown[]) : [ids]).map((id): [unknown, unknown] => [id, values])
        const entries = new Map<string, [RelatedKey, Values]>()
        for (const [id, extra] of pairs) {
            if (extra !== undefined && (typeof extra !== 'object' || extra === null || Array.isArray(extra))) {
                throw new InvalidModelValueError(`${context.call} takes a Map from each key to the pivot columns to write for it.`)
            }
            const key = this.#keyOf(context, id)
            entries.set(keyOf(key), [key, { ...((extra as Values | undefined) ?? {}) }])
        }
        return [...entries.values()]
    }

    /** A pivot row linking this row to `key`, with `created_at` and `updated_at` when the pivot keeps them. */
    #link(context: PivotContext, key: RelatedKey, extra: Values, at: Temporal.Instant): Values {
        const { pivot } = context.keys
        const row: Values = { ...extra, [pivot.foreignKey]: context.key, [pivot.relatedKey]: key }
        if (context.timestamps) {
            row.created_at ??= at
            row.updated_at ??= at
        }
        return row
    }

    /** A key read from the pivot table, as the related model's key column reads it. */
    #readKey(context: PivotContext, value: unknown): RelatedKey {
        const related = context.relation.related
        const column = related.meta.byProperty.get(context.keys.relatedKey)
        return (column === undefined ? value : readModelValue(related.displayName, column, value)) as RelatedKey
    }

    /**
     * Creates a related row that points at this one: `post.related('comments').create({ body })` sets `postId`. For
     * hasMany and hasOne.
     */
    async create(values: unknown): Promise<object> {
        const context = this.#context('create()', ['hasMany', 'hasOne'])
        if (typeof values !== 'object' || values === null || Array.isArray(values)) {
            throw new InvalidModelValueError(`${context.call} takes an object of column values: { body: '…' }.`)
        }
        const { foreignKey } = context.relation.keys as HasKeys
        const given = (values as Values)[foreignKey]
        if (given !== undefined && (given === null || keyOf(given) !== keyOf(context.key))) {
            throw new InvalidModelValueError(
                `${context.call} sets ${foreignKey} to the ${context.owner.parent.displayName}'s key, ${String(context.key)}, and was given ${String(given)}.`,
            )
        }
        return context.relation.related.create({ ...(values as Values), [foreignKey]: context.key }, this.connection)
    }

    /**
     * Links related rows through the pivot table: `attach([1, 2])`, `attach(tag, { note: '…' })`, or
     * `attach(new Map([[1, { note: '…' }]]))`. A row already linked is linked again, as the pivot's keys allow.
     */
    async attach(ids: unknown, values?: unknown): Promise<void> {
        const context = this.#pivot('attach()')
        const entries = this.#entries(context, ids, values)
        if (entries.length === 0) return
        const at = now()
        await this.#table(context).insert(entries.map(([key, extra]) => this.#link(context, key, extra, at)))
    }

    /** Unlinks related rows: `detach([2])`, or every one with `detach()`. Returns the number unlinked. */
    async detach(ids?: unknown): Promise<number> {
        const context = this.#pivot('detach()')
        if (ids === undefined) return this.#links(context).delete()
        const keys = this.#entries(context, ids, undefined).map(([key]) => key)
        if (keys.length === 0) return 0
        return this.#links(context).whereIn(context.keys.pivot.relatedKey, keys).delete()
    }

    /**
     * Makes the linked rows exactly these: links the missing, unlinks the others, and writes the pivot columns given
     * for those already linked when they differ. In one transaction.
     */
    async sync(ids: unknown): Promise<SyncChanges> {
        const context = this.#pivot('sync()')
        const wanted = this.#entries(context, ids, undefined)
        const { pivot } = context.keys
        return this.#transaction(context, async () => {
            const columns = [...new Set(wanted.flatMap(([, extra]) => Object.keys(extra)))]
            const current = await this.#links(context)
                .select(pivot.relatedKey, ...columns)
                .get()
            const existing = new Map(current.map((row) => [keyOf(row[pivot.relatedKey]), row]))
            const keep = new Set(wanted.map(([key]) => keyOf(key)))
            const detached = current.filter((row) => !keep.has(keyOf(row[pivot.relatedKey]))).map((row) => row[pivot.relatedKey])
            if (detached.length > 0) await this.#links(context).whereIn(pivot.relatedKey, detached).delete()
            const at = now()
            const attached: RelatedKey[] = []
            const updated: RelatedKey[] = []
            const inserts: Values[] = []
            for (const [key, extra] of wanted) {
                const row = existing.get(keyOf(key))
                if (row === undefined) {
                    inserts.push(this.#link(context, key, extra, at))
                    attached.push(key)
                    continue
                }
                const changed = Object.entries(extra).filter(([column, value]) => !same(row[column], value))
                if (changed.length === 0) continue
                const values: Values = Object.fromEntries(changed)
                if (context.timestamps) values.updated_at ??= at
                await this.#links(context).where(pivot.relatedKey, key).update(values)
                updated.push(key)
            }
            if (inserts.length > 0) await this.#table(context).insert(inserts)
            return { attached, detached: detached.map((key) => this.#readKey(context, key)), updated }
        })
    }

    /** Links the rows not linked and unlinks those that are, in one transaction. `values` go on the rows it links. */
    async toggle(ids: unknown, values?: unknown): Promise<ToggleChanges> {
        const context = this.#pivot('toggle()')
        const entries = this.#entries(context, ids, values)
        const { pivot } = context.keys
        if (entries.length === 0) return { attached: [], detached: [] }
        return this.#transaction(context, async () => {
            const keys = entries.map(([key]) => key)
            const linked = await this.#links(context).whereIn(pivot.relatedKey, keys).pluck(pivot.relatedKey)
            const present = new Set(linked.map((key) => keyOf(key)))
            const detached = keys.filter((key) => present.has(keyOf(key)))
            const added = entries.filter(([key]) => !present.has(keyOf(key)))
            if (detached.length > 0) await this.#links(context).whereIn(pivot.relatedKey, detached).delete()
            const at = now()
            if (added.length > 0) await this.#table(context).insert(added.map(([key, extra]) => this.#link(context, key, extra, at)))
            return { attached: added.map(([key]) => key), detached }
        })
    }
}

/** For a hasOne with `ofMany`: the one row it picks, as eager loading picks it. */
function oneOfMany(relation: ResolvedRelation, query: ModelQuery): ModelQuery {
    const ofMany = (relation.relation.options as { ofMany?: 'latest' | 'oldest' | { max: string } | { min: string } }).ofMany
    const primary = relation.related.primaryKey
    if (ofMany === undefined) return query
    if (ofMany === 'latest') return query.reorder(primary, 'desc').limit(1)
    if (ofMany === 'oldest') return query.reorder(primary, 'asc').limit(1)
    const [column, direction] = 'max' in ofMany ? [ofMany.max, 'desc' as const] : [ofMany.min, 'asc' as const]
    return query.reorder(column, direction).orderBy(primary, 'desc').limit(1)
}

/** `row.related(name)`: the relationship's rows as a query, limited to the row, with the writes its kind allows. */
export function relationQuery(parent: QueryModel, row: object, name: string, connection: string | undefined): RelationQuery {
    const relation = parent.relation(name)
    const related = relation.related
    const pivot = pivotRead(relation)
    const through = isThrough(relation)
    const source = modelSource(related, connection, {
        qualified: pivot !== undefined || through,
        pivot,
        through,
        owner: { parent, row, relation },
    })
    let query = narrow(
        relation,
        new RelationQuery(source, { ...emptyState, from: { type: 'table', name: related.meta.table } }),
        undefined,
        'related()',
    )
    const key = localKey(relation, row)
    const keys = relation.keys
    // A row that holds no key has no related rows.
    switch (keys.kind) {
        case 'belongsTo':
            query = key === null ? query.whereIn(keys.ownerKey, []) : query.where(keys.ownerKey, key)
            break
        case 'hasOne':
        case 'hasMany':
            query = key === null ? query.whereIn(keys.foreignKey, []) : query.where(keys.foreignKey, key)
            if (keys.kind === 'hasOne') query = oneOfMany(relation, query)
            break
        case 'belongsToMany': {
            const column = `${keys.pivot.table}.${keys.pivot.foreignKey}`
            query = readPivot(query, relation)
            query = key === null ? query.whereIn(column, []) : query.where(column, key)
            break
        }
        case 'hasManyThrough':
        case 'hasOneThrough': {
            const join = joinThrough(query, throughSteps(parent, relation))
            const reached = (row as Values)[join.parentKey] ?? null
            query = readThrough(join)
            query = reached === null ? query.whereIn(join.owner, []) : query.where(join.owner, reached)
            break
        }
    }
    return query as RelationQuery
}
