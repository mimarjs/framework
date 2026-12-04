// Eager loading: the relationships named by `with()`, `load()` and `loadMany()`, read with one query per relationship
// (`where foreign_key in (…)`) and matched onto the rows in memory. What a row loaded is kept on it, so that
// `refresh()` can load it again.
import { sql } from '../db/index.ts'
import { InvalidModelValueError } from './errors.ts'
import { type LoadNode, ModelQuery, mergeLoads, type QueryModel, type ResolvedRelation } from './query.ts'

type Values = Record<string, unknown>

/** On a row: the relationships loaded onto it, to load again on `refresh()`. */
export const loadsKey: unique symbol = Symbol('mimar.model.loads')

/** The prefix of the pivot columns a many-to-many query reads beside the related rows. */
const pivotPrefix = 'mimar_pivot_'

/** A key as a map key: `5`, `5n` and `'5'` are the same row. */
function keyOf(value: unknown): string {
    return typeof value === 'bigint' ? value.toString() : String(value)
}

/** The distinct keys the rows hold in `property`, without nulls. */
function keysOf(rows: readonly object[], property: string): unknown[] {
    const seen = new Map<string, unknown>()
    for (const row of rows) {
        const value = (row as Values)[property]
        if (value !== null && value !== undefined && !seen.has(keyOf(value))) seen.set(keyOf(value), value)
    }
    return [...seen.values()]
}

/** The related rows by the key they hold in `property`, in the order the query returned them. */
function groupBy(rows: readonly object[], property: string): Map<string, object[]> {
    const groups = new Map<string, object[]>()
    for (const row of rows) {
        const key = keyOf((row as Values)[property])
        const group = groups.get(key)
        if (group === undefined) groups.set(key, [row])
        else group.push(row)
    }
    return groups
}

/** The query of a relationship's related rows: its declared scope, then the constraint `with()` gave. */
function relatedQuery(relation: ResolvedRelation, node: LoadNode, connection: string | undefined): ModelQuery {
    let query = ModelQuery.for(relation.related, connection, {
        qualified: relation.keys.kind === 'belongsToMany',
        loads: node.children,
    })
    const apply = (helper: string, change: ((query: ModelQuery) => unknown) | undefined) => {
        if (change === undefined) return
        const changed = change(query)
        if (!(changed instanceof ModelQuery)) {
            throw new InvalidModelValueError(
                `The function given to ${helper} for ${relation.name} must return the query it was given, with its clauses added.`,
            )
        }
        query = changed
    }
    apply('relations()', relation.relation.options.scope as ((query: ModelQuery) => unknown) | undefined)
    apply('with()', node.constrain)
    return query
}

/** The related rows must hold the key they are matched by: a constraint that selects columns has to keep it. */
function requireKey(relation: ResolvedRelation, rows: readonly object[], property: string): void {
    const [first] = rows
    if (first !== undefined && !(property in first)) {
        throw new InvalidModelValueError(
            `The rows loaded for ${relation.name} have no ${property}, which matches them to their parents. A constraint that selects columns must select ${property} too.`,
        )
    }
}

function set(row: object, name: string, value: unknown): void {
    ;(row as Values)[name] = value
}

async function loadBelongsTo(rows: readonly object[], relation: ResolvedRelation, query: ModelQuery): Promise<void> {
    if (relation.keys.kind !== 'belongsTo') return
    const { foreignKey, ownerKey } = relation.keys
    const keys = keysOf(rows, foreignKey)
    const found = keys.length === 0 ? [] : await query.whereIn(ownerKey, keys).get()
    requireKey(relation, found, ownerKey)
    const byKey = new Map(found.map((row) => [keyOf((row as Values)[ownerKey]), row]))
    for (const row of rows) {
        const key = (row as Values)[foreignKey]
        set(row, relation.name, key === null || key === undefined ? null : (byKey.get(keyOf(key)) ?? null))
    }
}

/** For `hasOne` with `ofMany`: the related rows, one per parent. */
async function oneOfMany(relation: ResolvedRelation, query: ModelQuery, keys: readonly unknown[]): Promise<object[]> {
    if (relation.keys.kind !== 'hasOne') return []
    const { foreignKey } = relation.keys
    const ofMany = (relation.relation.options as { ofMany?: 'latest' | 'oldest' | { max: string } | { min: string } }).ofMany
    const related = relation.related
    const primary = related.primaryKey
    if (ofMany === 'latest' || ofMany === 'oldest') {
        // The row with the largest (or smallest) key of each parent, chosen by the database.
        const column = related.meta.byProperty.get(primary)?.name ?? primary
        const pick =
            ofMany === 'latest'
                ? sql`max(${sql.identifier(`${related.meta.table}.${column}`)})`
                : sql`min(${sql.identifier(`${related.meta.table}.${column}`)})`
        const chosen = query.whereIn(foreignKey, keys).reorder().select().selectRaw(pick).groupBy(foreignKey)
        return query.whereIn(primary, chosen).get()
    }
    // The row with the largest (or smallest) value of a column, ties broken by the key: chosen here, from the ordered rows.
    const [column, direction] =
        'max' in (ofMany as object) ? [(ofMany as { max: string }).max, 'desc' as const] : [(ofMany as { min: string }).min, 'asc' as const]
    const ordered = await query.whereIn(foreignKey, keys).reorder(column, direction).orderBy(primary, 'desc').get()
    const seen = new Set<string>()
    return ordered.filter((row) => {
        const key = keyOf((row as Values)[foreignKey])
        if (seen.has(key)) return false
        seen.add(key)
        return true
    })
}

async function loadHas(rows: readonly object[], relation: ResolvedRelation, query: ModelQuery): Promise<void> {
    if (relation.keys.kind !== 'hasOne' && relation.keys.kind !== 'hasMany') return
    const { foreignKey, localKey } = relation.keys
    const keys = keysOf(rows, localKey)
    const many = relation.keys.kind === 'hasMany'
    const ofMany = (relation.relation.options as { ofMany?: unknown }).ofMany
    const found =
        keys.length === 0
            ? []
            : !many && ofMany !== undefined
              ? await oneOfMany(relation, query, keys)
              : await query.whereIn(foreignKey, keys).get()
    requireKey(relation, found, foreignKey)
    const groups = groupBy(found, foreignKey)
    for (const row of rows) {
        const key = (row as Values)[localKey]
        const group = key === null || key === undefined ? undefined : groups.get(keyOf(key))
        set(row, relation.name, many ? [...(group ?? [])] : (group?.[0] ?? null))
    }
}

async function loadBelongsToMany(rows: readonly object[], relation: ResolvedRelation, query: ModelQuery): Promise<void> {
    if (relation.keys.kind !== 'belongsToMany') return
    const { localKey, relatedKey, pivot } = relation.keys
    const keys = keysOf(rows, localKey)
    const options = (relation.relation.options as { pivot?: { columns?: readonly string[]; timestamps?: boolean } }).pivot ?? {}
    const extra = [...(options.columns ?? []), ...(options.timestamps === true ? ['created_at', 'updated_at'] : [])]
    const related = relation.related
    const relatedColumn = related.meta.byProperty.get(relatedKey)?.name ?? relatedKey
    const owner = `${pivotPrefix}owner`
    let found: object[] = []
    if (keys.length > 0) {
        const chosen = query.toSubquery().state.columns.length > 0
        const columns = [
            `${pivot.table}.${pivot.foreignKey} as ${owner}`,
            `${pivot.table}.${pivot.relatedKey} as ${pivotPrefix}related`,
            ...extra.map((column) => `${pivot.table}.${column} as ${pivotPrefix}${column}`),
        ]
        const joined = query
            .join(pivot.table, `${pivot.table}.${pivot.relatedKey}`, `${related.meta.table}.${relatedColumn}`)
            .whereIn(`${pivot.table}.${pivot.foreignKey}`, keys)
        found = await (chosen ? joined.addSelect(...columns) : joined.select(`${related.meta.table}.*`, ...columns)).get()
    }
    // The pivot's columns leave the row for its `pivot`, which holds them when the relationship asks for any.
    const owners = new Map<object, unknown>()
    for (const row of found) {
        const values = row as Values
        owners.set(row, values[owner])
        const held: Values = { [pivot.foreignKey]: values[owner], [pivot.relatedKey]: values[`${pivotPrefix}related`] }
        for (const column of extra) held[column] = values[`${pivotPrefix}${column}`]
        for (const key of Object.keys(values)) if (key.startsWith(pivotPrefix)) delete values[key]
        if (extra.length > 0) set(row, 'pivot', held)
    }
    const groups = new Map<string, object[]>()
    for (const row of found) {
        const key = keyOf(owners.get(row))
        const group = groups.get(key)
        if (group === undefined) groups.set(key, [row])
        else group.push(row)
    }
    for (const row of rows) {
        const key = (row as Values)[localKey]
        set(row, relation.name, key === null || key === undefined ? [] : [...(groups.get(keyOf(key)) ?? [])])
    }
}

/** Loads each relationship of `nodes` onto `rows` of `model`, one query each, and what is nested under it. */
export async function loadRelations(
    model: QueryModel,
    rows: readonly object[],
    nodes: readonly LoadNode[],
    connection: string | undefined,
): Promise<void> {
    if (rows.length === 0 || nodes.length === 0) return
    for (const node of nodes) {
        const relation = model.relation(node.name)
        const query = relatedQuery(relation, node, connection)
        switch (relation.keys.kind) {
            case 'belongsTo':
                await loadBelongsTo(rows, relation, query)
                break
            case 'hasOne':
            case 'hasMany':
                await loadHas(rows, relation, query)
                break
            case 'belongsToMany':
                await loadBelongsToMany(rows, relation, query)
                break
        }
    }
    for (const row of rows) {
        if (Object.getPrototypeOf(row) === Object.prototype) continue
        const earlier = (row as { [loadsKey]?: readonly LoadNode[] })[loadsKey] ?? []
        Object.defineProperty(row, loadsKey, { value: mergeLoads(earlier, nodes), configurable: true })
    }
}
