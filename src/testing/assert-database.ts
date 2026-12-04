// The database assertions of a test application: rows present or absent, matched by a model's columns or by a table's.
// A failure names the table and, for a row that is missing, the rows closest to the one expected.
import assert from 'node:assert/strict'
import { inspect } from 'node:util'
import { db, type QueryBuilder, type QueryEvent } from '../db/index.ts'
import { MimarError } from '../errors/index.ts'
import { displayName, isModel, type RuntimeModel } from '../model/index.ts'

interface Target {
    readonly table: string
    /** The model's primary key, shown beside the columns asserted on. */
    readonly key: string | undefined
    query(): QueryBuilder<object>
}

function targetOf(target: unknown, helper: string): Target {
    if (typeof target === 'string' && target.trim() !== '') return { table: target, key: undefined, query: () => db.table(target) }
    if (isModel(target)) {
        const model = target as RuntimeModel & { query(): QueryBuilder<object> }
        return { table: model.table, key: model.primaryKey, query: () => model.query() }
    }
    throw new MimarError(
        'E_INVALID_ASSERTION',
        `${helper} takes a model (Post) or a table name ('post_tag'), not ${typeof target === 'string' ? 'an empty string' : inspect(target)}.`,
    )
}

function valuesOf(values: unknown, helper: string): Record<string, unknown> {
    if (typeof values !== 'object' || values === null || Array.isArray(values)) {
        throw new MimarError('E_INVALID_ASSERTION', `${helper} takes the column values to look for: { title: 'Hello' }.`)
    }
    return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined))
}

function matching(target: Target, values: Record<string, unknown>): QueryBuilder<object> {
    let query = target.query()
    for (const [column, value] of Object.entries(values)) query = value === null ? query.whereNull(column) : query.where(column, value)
    return query
}

function show(value: unknown): string {
    return inspect(value, { breakLength: Number.POSITIVE_INFINITY, depth: 4 })
}

/** A row's key and the columns asserted on. */
function shown(row: object, target: Target, values: Record<string, unknown>): string {
    const columns = [...(target.key !== undefined && !(target.key in values) ? [target.key] : []), ...Object.keys(values)]
    return show(Object.fromEntries(columns.map((column) => [column, (row as Record<string, unknown>)[column]])))
}

function same(actual: unknown, expected: unknown): boolean {
    return actual === expected || (actual !== null && actual !== undefined && expected !== null && String(actual) === String(expected))
}

function rows(count: number): string {
    return count === 1 ? '1 row' : `${count} rows`
}

/** How many rows to read when looking for the closest ones. */
const closestScan = 100

async function closest(target: Target, values: Record<string, unknown>): Promise<string> {
    const total = await target.query().count()
    if (total === 0) return `${target.table} is empty.`
    const read = await target.query().limit(closestScan).get()
    const scored = read.map((row) => ({
        row,
        score: Object.entries(values).filter(([column, value]) => same((row as Record<string, unknown>)[column], value)).length,
    }))
    scored.sort((a, b) => b.score - a.score)
    const list = scored
        .slice(0, 3)
        .map(({ row }) => `\n  ${shown(row, target, values)}`)
        .join('')
    const among = total > closestScan ? `; the closest of the first ${closestScan}:` : total === 1 ? ':' : '; the closest:'
    return `${target.table} has ${rows(total)}${among}${list}`
}

export async function assertDatabaseHas(target: unknown, values: unknown): Promise<void> {
    const where = targetOf(target, 'assertDatabaseHas()')
    const given = valuesOf(values, 'assertDatabaseHas()')
    if (await matching(where, given).exists()) return
    assert.fail(`Expected a row in ${where.table} with ${show(given)}, but there is none. ${await closest(where, given)}`)
}

export async function assertDatabaseMissing(target: unknown, values: unknown): Promise<void> {
    const where = targetOf(target, 'assertDatabaseMissing()')
    const given = valuesOf(values, 'assertDatabaseMissing()')
    const found = await matching(where, given).limit(4).get()
    if (found.length === 0) return
    const list = found
        .slice(0, 3)
        .map((row) => `\n  ${shown(row, where, given)}`)
        .join('')
    const count = found.length > 3 ? await matching(where, given).count() : found.length
    const more = count > 3 ? `\n  and ${count - 3} more` : ''
    assert.fail(`Expected no row in ${where.table} with ${show(given)}, but found ${count}:${list}${more}`)
}

export async function assertDatabaseCount(target: unknown, expected: number): Promise<void> {
    const where = targetOf(target, 'assertDatabaseCount()')
    if (!Number.isInteger(expected) || expected < 0) {
        throw new MimarError('E_INVALID_ASSERTION', `assertDatabaseCount() takes a whole number of rows, not ${show(expected)}.`)
    }
    const count = await where.query().count()
    if (count !== expected) assert.fail(`Expected ${rows(expected)} in ${where.table}, but it has ${count}.`)
}

export async function assertDatabaseEmpty(target: unknown): Promise<void> {
    const where = targetOf(target, 'assertDatabaseEmpty()')
    const count = await where.query().count()
    if (count !== 0) assert.fail(`Expected ${where.table} to be empty, but it has ${rows(count)}.`)
}

function rowOf(row: unknown, helper: string): { model: RuntimeModel & { query(): QueryBuilder<object> }; key: string; id: unknown } {
    const model = (row as { constructor?: unknown } | null)?.constructor
    if (typeof row !== 'object' || row === null || !isModel(model)) {
        throw new MimarError('E_INVALID_ASSERTION', `${helper} takes a row of a model, as create() or a query returns it.`)
    }
    const id = (row as Record<string, unknown>)[model.primaryKey]
    if (id === undefined || id === null) {
        throw new MimarError(
            'E_INVALID_ASSERTION',
            `${helper} takes a row with its key "${model.primaryKey}"; this ${displayName(model)} has none.`,
        )
    }
    return { model: model as RuntimeModel & { query(): QueryBuilder<object> }, key: model.primaryKey, id }
}

export async function assertModelExists(row: unknown): Promise<void> {
    const { model, key, id } = rowOf(row, 'assertModelExists()')
    if (await model.query().where(key, id).exists()) return
    assert.fail(`Expected ${displayName(model)} ${String(id)} to be in ${model.table}, but no row there has ${key} ${String(id)}.`)
}

export async function assertModelMissing(row: unknown): Promise<void> {
    const { model, key, id } = rowOf(row, 'assertModelMissing()')
    if (!(await model.query().where(key, id).exists())) return
    assert.fail(`Expected ${displayName(model)} ${String(id)} to be gone from ${model.table}, but it is still there.`)
}

/** A statement as a failure message lists it: on one line. */
export function describeQuery(event: QueryEvent): string {
    return event.sql.replace(/\s+/g, ' ').trim()
}
