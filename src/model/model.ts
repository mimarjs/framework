// biome-ignore-all lint/complexity/noThisInStatic: a static acts on the model it is called on (Post.create), not on ModelBase
// `class Post extends Model('posts', { … }) {}`. `Model()` makes a class that carries the table and the columns; every
// model shares one base, whose statics read and create rows and whose methods write a row in place. Rows are made with
// `Object.create(Post.prototype)`, never by the constructor, so a model must not declare one, nor fields, nor private
// members: they would be missing on every row.
import { crypt } from '../crypt/index.ts'
import { type DatabaseConnection, DatabaseManager, isSql } from '../db/index.ts'
import { type AnyEvent, EventDispatcher, makeEvent } from '../events/index.ts'
import { hash, Password } from '../hash/index.ts'
import { scope } from '../scope/index.ts'
import { type JsonValue, type PlainDataDescription, plainDataKey } from '../support/index.ts'
import { ulid, uuid } from '../str/index.ts'
import { now } from '../time/index.ts'
import { type ColumnKind, type Columns, isColumn } from './columns.ts'
import {
    InvalidModelValueError,
    ModelDefinitionError,
    ModelNotFoundError,
    UnknownModelColumnError,
    UnknownRelationError,
} from './errors.ts'
import { relationKeys } from './keys.ts'
import { loadRelations, loadsKey } from './loading.ts'
import { assignColumns, type ColumnMeta, describeColumns, type ModelMeta, readModelValue, setColumn } from './meta.ts'
import {
    baseQuery,
    connectionKey,
    guardRow,
    type LoadNode,
    lookupValue,
    ModelQuery,
    parseLoads,
    type QueryModel,
    type ResolvedRelation,
} from './query.ts'
import { relationQuery } from './related.ts'
import { isRelation, type Relation } from './relations.ts'
import type { ModelClass } from './types.ts'

const metaKey: unique symbol = Symbol('mimar.model.meta')
const infoKey: unique symbol = Symbol('mimar.model.info')
const relationsKey: unique symbol = Symbol('mimar.model.relations')
const deletedKey: unique symbol = Symbol('mimar.model.deleted')
/** Set on a model class while the boot check constructs it to look for field initializers. */
export const probeKey: unique symbol = Symbol('mimar.model.probe')

/** The methods every row has; a column cannot share a name with one. */
export const rowMethods: readonly string[] = Object.freeze([
    'relations',
    'update',
    'delete',
    'increment',
    'decrement',
    'refresh',
    'toJSON',
    'load',
    'related',
    'constructor',
])

const numericKinds: readonly ColumnKind[] = ['id', 'foreignId', 'integer', 'bigint', 'float', 'decimal']

interface RuntimeHooks {
    creating?(values: Record<string, unknown>): unknown
    updating?(row: object, values: Record<string, unknown>): unknown
    deleting?(row: object): unknown
}

/** A model class as the runtime sees it. */
export interface RuntimeModel {
    new (): object
    readonly name: string
    readonly prototype: object
    readonly table: string
    readonly columns: Columns
    primaryKey: string
    routeKey?: string | undefined
    hooks: RuntimeHooks
}

type Values = Record<string, unknown>

interface Prepared {
    /** By property, as the database stores them: passwords hashed, encrypted columns encrypted, JSON as text. */
    readonly stored: Values
    /** By property, as the row holds them. */
    readonly read: Values
}

function metaOf(model: RuntimeModel): ModelMeta {
    const meta = (model as unknown as { [metaKey]?: ModelMeta })[metaKey]
    if (meta === undefined) {
        throw new ModelDefinitionError(
            `${model.name || 'This class'} is not a model. Declare one as: class Post extends Model('posts', { … }) {}`,
        )
    }
    return meta
}

/** `Post`, or `Model('posts')` for a class made by Model() and not extended. */
export function displayName(model: RuntimeModel): string {
    return model.name && !model.name.startsWith('Model(') ? model.name : `Model('${model.table}')`
}

/** What a model's queries need, made once per model class and kept on it. */
export function infoOf(model: RuntimeModel): QueryModel {
    const own = model as unknown as { [infoKey]?: QueryModel }
    if (Object.hasOwn(model, infoKey)) return own[infoKey]!
    const meta = metaOf(model)
    const resolved = new Map<string, ResolvedRelation>()
    let names: readonly string[] | undefined
    const info: QueryModel = Object.freeze({
        table: meta.table,
        get primaryKey() {
            return model.primaryKey
        },
        get routeKey() {
            return typeof model.routeKey === 'string' ? model.routeKey : model.primaryKey
        },
        prototype: model.prototype,
        displayName: displayName(model),
        meta,
        prepareUpdate: async (values: unknown, helper: string) => {
            const prepared = await prepare(model, values, `${helper}`, true)
            stamp(info, prepared, false)
            return prepared.stored
        },
        get relationNames() {
            names ??= Object.freeze(Object.keys(relationsOf(model)))
            return names
        },
        relation: (name: string) => resolveRelation(model, info, resolved, name),
        load: (rows: readonly object[], nodes: readonly LoadNode[], connection: string | undefined) =>
            loadRelations(info, rows, nodes, connection),
        create: (values: unknown, connection: string | undefined) => createRow(model, values, connection),
    })
    Object.defineProperty(model, infoKey, { value: info })
    return info
}

/** A relationship of the model with its related model and keys, resolved on first use and kept. */
function resolveRelation(model: RuntimeModel, info: QueryModel, resolved: Map<string, ResolvedRelation>, name: string): ResolvedRelation {
    const known = resolved.get(name)
    if (known !== undefined) return known
    const relations = relationsOf(model)
    const relation = Object.hasOwn(relations, name) ? relations[name] : undefined
    if (relation === undefined) throw new UnknownRelationError(info.displayName, name, Object.keys(relations))
    const related = relation.related() as unknown as RuntimeModel
    if (!isModel(related)) {
        throw new ModelDefinitionError(`${info.displayName}.relations() declares ${name}, and its function does not return a model class.`)
    }
    const entry: ResolvedRelation = Object.freeze({
        name,
        relation,
        related: infoOf(related),
        keys: relationKeys(model, name, relation, related),
    })
    resolved.set(name, entry)
    return entry
}

/** Whether a value is a model class: one made by Model(), or a class extending it. */
export function isModel(value: unknown): value is RuntimeModel {
    return typeof value === 'function' && value.prototype instanceof ModelBase && metaKey in value
}

/** The model's relationships, read once from `relations()` without a row. */
export function relationsOf(model: RuntimeModel): Readonly<Record<string, Relation>> {
    const own = model as unknown as { [relationsKey]?: Readonly<Record<string, Relation>> }
    if (Object.hasOwn(model, relationsKey)) return own[relationsKey]!
    const declared: unknown = (model.prototype as ModelBase).relations.call(undefined as never)
    if (typeof declared !== 'object' || declared === null || Array.isArray(declared)) {
        throw new ModelDefinitionError(
            `${displayName(model)}.relations() returned ${declared === null ? 'null' : typeof declared}. It returns an object of relationships: relations() { return { user: belongsTo(() => User) } }.`,
        )
    }
    for (const [name, relation] of Object.entries(declared)) {
        if (!isRelation(relation)) {
            throw new ModelDefinitionError(
                `${displayName(model)}.relations() declares ${name}, which is not a relationship. Declare it with belongsTo, hasOne, hasMany or belongsToMany: ${name}: hasMany(() => Comment).`,
            )
        }
    }
    const relations = Object.freeze({ ...(declared as Record<string, Relation>) })
    Object.defineProperty(model, relationsKey, { value: relations })
    return relations
}

function valuesObject(info: QueryModel, helper: string, values: unknown): Values {
    if (typeof values !== 'object' || values === null || Array.isArray(values) || isSql(values)) {
        throw new InvalidModelValueError(`${info.displayName}.${helper} takes an object of column values: { title: 'Hello' }.`)
    }
    return values as Values
}

/** A value as the database stores it, and as the row holds it. */
async function convert(info: QueryModel, column: ColumnMeta, value: unknown, expressions: boolean): Promise<[unknown, unknown]> {
    const where = `${info.displayName}.${column.property}`
    if (value === null) {
        if (!column.options.nullable) {
            throw new InvalidModelValueError(
                `${where} cannot be null: the column is not nullable. If it may be empty, declare it with .nullable().`,
            )
        }
        return [null, null]
    }
    if (isSql(value) || (typeof value === 'object' && typeof (value as { toSubquery?: unknown }).toSubquery === 'function')) {
        if (expressions) return [value, undefined]
        throw new InvalidModelValueError(
            `${where} was given a SQL expression. A row's own write needs the values it stores; for an expression, write through the query (${info.displayName}.query().where(…).update({ … })) and read the row again with refresh().`,
        )
    }
    switch (column.options.kind) {
        case 'password': {
            if (value instanceof Password) {
                const hashed = await hash.make(value)
                return [hashed, hashed]
            }
            if (typeof value === 'string' && /^\$[a-z0-9-]+\$/i.test(value)) return [value, value]
            throw new InvalidModelValueError(
                `${where} takes a Password, which is hashed before it is stored, or a password hash. Wrap the text: new Password(text). A plain string is refused so that no password is stored as it was typed.`,
            )
        }
        case 'encrypted':
            return [crypt.encrypt(value as JsonValue), value]
        case 'enum': {
            const values = column.options.values ?? []
            if (!values.includes(value as string)) {
                throw new InvalidModelValueError(
                    `${where} is one of ${values.map((each) => `"${each}"`).join(', ')}, not ${JSON.stringify(value) ?? String(value)}.`,
                )
            }
            return [value, value]
        }
        case 'json':
            return [JSON.stringify(value), value]
        case 'vector': {
            const numbers = value instanceof Float32Array ? Array.from(value) : Array.isArray(value) ? (value as number[]) : null
            if (numbers === null || numbers.some((number) => typeof number !== 'number' || !Number.isFinite(number))) {
                throw new InvalidModelValueError(`${where} takes a Float32Array or an array of numbers.`)
            }
            if (column.options.dimensions !== undefined && numbers.length !== column.options.dimensions) {
                throw new InvalidModelValueError(`${where} holds ${column.options.dimensions} numbers, not ${numbers.length}.`)
            }
            return [`[${numbers.join(',')}]`, Float32Array.from(numbers)]
        }
        case 'timestamp':
            return value instanceof Temporal.ZonedDateTime ? [value.toInstant(), value.toInstant()] : [value, value]
        default:
            return [value, value]
    }
}

/** Checks and converts the values of a write. Undefined values are left out, as if they were not given. */
async function prepare(model: RuntimeModel, values: unknown, helper: string, expressions: boolean): Promise<Prepared> {
    const info = infoOf(model)
    const stored: Values = {}
    const read: Values = {}
    for (const [property, value] of Object.entries(valuesObject(info, helper, values))) {
        if (value === undefined) continue
        const column = info.meta.byProperty.get(property)
        if (column === undefined) {
            throw new UnknownModelColumnError(
                info.displayName,
                property,
                info.meta.columns.map((each) => each.property),
            )
        }
        const [storedValue, readValue] = await convert(info, column, value, expressions)
        stored[property] = storedValue
        if (readValue !== undefined) read[property] = readValue
    }
    return { stored, read }
}

/** Fills what the framework owns: `updatedAt` on every write, `createdAt` and generated keys on create. */
function stamp(info: QueryModel, prepared: Prepared, creating: boolean): void {
    let at: Temporal.Instant | undefined
    for (const column of info.meta.columns) {
        const generated = column.options.generated
        if (generated === undefined || column.property in prepared.stored) continue
        if (generated === 'updatedAt' || (creating && generated === 'createdAt')) {
            at ??= now()
            prepared.stored[column.property] = at
            prepared.read[column.property] = at
        } else if (creating && (generated === 'uuid' || generated === 'ulid')) {
            at ??= now()
            const milliseconds = Number(at.epochMilliseconds)
            const key = generated === 'uuid' ? uuid(milliseconds) : ulid(milliseconds)
            prepared.stored[column.property] = key
            prepared.read[column.property] = key
        }
    }
}

function connectionOf(info: QueryModel, connection: string | undefined): DatabaseConnection {
    return scope(info.displayName).app.resolve(DatabaseManager).connection(connection)
}

/** Where a model keeps its events, made the first time they are asked for. */
const eventsKey = Symbol.for('mimar.model.events')

type ModelEventKind = 'created' | 'updated' | 'deleted'

/** The model's own event of this kind: `Post.created` is the same value every time, and only Post's. */
function modelEventOf(model: RuntimeModel, kind: ModelEventKind): AnyEvent {
    if (!Object.hasOwn(model, eventsKey)) Object.defineProperty(model, eventsKey, { value: {} })
    const events = (model as unknown as { [eventsKey]: Partial<Record<ModelEventKind, AnyEvent>> })[eventsKey]
    events[kind] ??= makeEvent(`${displayName(model)}.${kind}`, model)
    return events[kind]
}

/** Dispatches a model's event after its write, when anything listens to it; inside a transaction, after it commits. */
async function announce(model: RuntimeModel, kind: ModelEventKind, payload: object): Promise<void> {
    const event = modelEventOf(model, kind)
    const dispatcher = scope(`${displayName(model)}.${kind}`).app.resolve(EventDispatcher)
    if (dispatcher.listening(event)) await dispatcher.dispatch(event, payload, `${displayName(model)}.${kind}`)
}

/** Runs a write in a transaction when the model has the hook, so that the hook and the statement commit together. */
function withHook<T>(model: RuntimeModel, hook: keyof RuntimeHooks, connection: string | undefined, work: () => Promise<T>): Promise<T> {
    if (typeof model.hooks?.[hook] !== 'function') return work()
    return connectionOf(infoOf(model), connection).transaction(work)
}

/** A row object from values the framework already holds, in the order of the columns. */
function rowFrom(model: RuntimeModel, info: QueryModel, values: Values, connection: string | undefined): object {
    const row: Values = Object.create(model.prototype)
    for (const column of info.meta.columns) {
        if (column.property in values) setColumn(row, column, values[column.property])
    }
    if (connection !== undefined) Object.defineProperty(row, connectionKey, { value: connection })
    return guardRow(info, row)
}

/** Inserts prepared values and returns the row, with its key and the columns the database filled. */
async function insertRow(model: RuntimeModel, prepared: Prepared, connection: string | undefined): Promise<object> {
    const info = infoOf(model)
    const key = model.primaryKey
    const keyColumn = info.meta.byProperty.get(key)
    if (keyColumn === undefined) throw missingKey(info)
    const { stored, read } = prepared
    if (stored[key] === undefined) {
        const id = await baseQuery(info, connection).insertGetId(stored)
        read[key] = readModelValue(info.displayName, keyColumn, id)
    } else {
        await baseQuery(info, connection).insert(stored)
    }
    const filled = info.meta.columns.filter((column) => column.options.hasDefault && !(column.property in read))
    if (filled.length > 0) {
        const row = await baseQuery(info, connection)
            .select(...filled.map((column) => column.property))
            .where(key, read[key])
            .first()
        if (row !== null) Object.assign(read, row)
    }
    for (const column of info.meta.columns) {
        if (column.options.nullable && !(column.property in read)) read[column.property] = null
    }
    return rowFrom(model, info, read, connection)
}

function missingKey(info: QueryModel): ModelDefinitionError {
    return new ModelDefinitionError(
        `${info.displayName} has no column for its primary key "${info.primaryKey}". Declare it (id: column.id()), or name another key: static override primaryKey = 'uuid'.`,
    )
}

/** The model of a row, its key, and the connection it came from. Throws for a row its own delete() removed. */
function target(row: ModelBase, helper: string): { model: RuntimeModel; info: QueryModel; id: unknown; connection: string | undefined } {
    const model = row.constructor as unknown as RuntimeModel
    const info = infoOf(model)
    const id = (row as unknown as Values)[model.primaryKey]
    if (id === undefined || id === null) {
        throw new ModelDefinitionError(
            `${info.displayName}.${helper} needs the row's key "${model.primaryKey}", and this object has none. Rows written through the model come from a query or from create().`,
        )
    }
    if ((row as unknown as { [deletedKey]?: true })[deletedKey] === true) {
        throw new ModelNotFoundError(
            info.displayName,
            [id],
            `${info.displayName} ${String(id)} was deleted by delete(), so ${helper} cannot write it.`,
        )
    }
    return { model, info, id, connection: (row as unknown as { [connectionKey]?: string })[connectionKey] }
}

async function step(row: ModelBase, helper: string, column: unknown, by: unknown, sign: 1 | -1): Promise<ModelBase> {
    const { info, id, connection, model } = target(row, helper)
    const meta = typeof column === 'string' ? info.meta.byProperty.get(column) : undefined
    if (meta === undefined || !numericKinds.includes(meta.options.kind)) {
        const numeric = info.meta.columns.filter((each) => numericKinds.includes(each.options.kind)).map((each) => each.property)
        throw new InvalidModelValueError(
            `${info.displayName}.${helper} takes a numeric column, and ${String(column)} is not one. The numeric columns are: ${numeric.join(', ')}`,
        )
    }
    const prepared: Prepared = { stored: {}, read: {} }
    stamp(info, prepared, false)
    const query = baseQuery(info, connection).where(model.primaryKey, id)
    const affected =
        sign === 1
            ? await query.increment(meta.property, by as number, prepared.stored)
            : await query.decrement(meta.property, by as number, prepared.stored)
    if (affected === 0) throw new ModelNotFoundError(info.displayName, [id])
    const value = await baseQuery(info, connection).where(model.primaryKey, id).value(meta.property)
    setColumn(row, meta, readModelValue(info.displayName, meta, value))
    assignColumns(info.meta, row, prepared.read)
    return row
}

/** The key `toWire()` (in `mimarjs/http`) looks for: a row's wire form is its JSON. */
const toWireKey = Symbol.for('mimar.toWire')
/** The key `toWire()` asks first: the properties it sends of a row, which it converts itself, walking each value once. */
const wireKeysKey = Symbol.for('mimar.wireKeys')
/** The key validation's database rules (`unique`, `exists`) ask a model under, so validation never imports the database. */
const presenceKey = Symbol.for('mimar.presence')

/** The base of every model. Its statics act on the model's table; its methods on one row. */
export class ModelBase {
    /** The primary key's property. */
    static primaryKey = 'id'
    /** The column `route()` and `fromRoute()` use for the model: the primary key unless a model names another. */
    static routeKey: string | undefined = undefined
    /** Functions run around the model's own writes. */
    static hooks: RuntimeHooks = Object.freeze({})

    /** Dispatched after a row is created (after the transaction commits, inside one): `listen(Post.created, ({ model }) => …)`. */
    static get created(): AnyEvent {
        return modelEventOf(this as unknown as RuntimeModel, 'created')
    }

    /** Dispatched after a row is updated, with the properties written: `listen(Post.updated, ({ model, changed }) => …)`. */
    static get updated(): AnyEvent {
        return modelEventOf(this as unknown as RuntimeModel, 'updated')
    }

    /** Dispatched after a row is deleted: `listen(Post.deleted, ({ model }) => …)`. */
    static get deleted(): AnyEvent {
        return modelEventOf(this as unknown as RuntimeModel, 'deleted')
    }

    constructor() {
        if (!Object.hasOwn(new.target, probeKey)) {
            const name = displayName(new.target as unknown as RuntimeModel)
            throw new ModelDefinitionError(
                `${name} rows come from the database: ${name}.create({ … }) inserts one and ${name}.find(id) reads one. new ${name}() is not supported.`,
            )
        }
    }

    // ── statics: reading ─────────────────────────────────────────────────────────────────────────────────────────────

    static query(this: RuntimeModel): ModelQuery {
        return ModelQuery.for(infoOf(this), undefined)
    }

    static on(this: RuntimeModel, connection: string): ModelQuery {
        if (typeof connection !== 'string' || connection === '') {
            throw new ModelDefinitionError(`${displayName(this)}.on() takes the name of a connection in config/database.ts.`)
        }
        return ModelQuery.for(infoOf(this), connection)
    }

    static find(this: RuntimeModel, id: unknown): Promise<object | null> {
        return ModelQuery.for(infoOf(this), undefined).find(id)
    }

    static findOrFail(this: RuntimeModel, id: unknown): Promise<object> {
        return ModelQuery.for(infoOf(this), undefined).findOrFail(id)
    }

    static findMany(this: RuntimeModel, ids: readonly unknown[]): Promise<object[]> {
        return ModelQuery.for(infoOf(this), undefined).findMany(ids)
    }

    /**
     * The row a route parameter names: `Post.fromRoute(request, 'post')`, by the model's route key, or by `column`.
     * ModelNotFoundError (404) when there is none, or when the value cannot be one of the column's.
     */
    static fromRoute(this: RuntimeModel, request: unknown, name: unknown, column?: unknown): Promise<object> {
        return ModelQuery.for(infoOf(this), undefined).fromRoute(request, name, column)
    }

    /**
     * For validation's `unique()` and `exists()`: whether a row holds a value in `column` (default: the primary key).
     * The column is checked when the rule is declared; the query joins the ambient transaction.
     */
    static [presenceKey](this: RuntimeModel, column: string | undefined, helper: string) {
        const info = infoOf(this)
        const property = column ?? this.primaryKey
        const meta = info.meta.byProperty.get(property)
        if (meta === undefined) {
            throw new UnknownModelColumnError(
                info.displayName,
                property,
                info.meta.columns.map((each) => each.property),
            )
        }
        // A hidden column is only kept out of JSON; a hashed or encrypted one stores what no value compares equal to.
        if (meta.options.kind === 'password' || meta.options.kind === 'encrypted') {
            throw new InvalidModelValueError(
                `${helper} compares stored values, and ${info.displayName}.${property} is ${meta.options.kind === 'password' ? 'hashed' : 'encrypted'}.`,
            )
        }
        const model = this
        return Object.freeze({
            column: meta.property,
            async exists(value: unknown, options: { ignore?: unknown; constrain?: (query: never) => unknown }): Promise<boolean> {
                const lookup = lookupValue(meta, value)
                if (lookup === undefined || lookup === null) return false
                let query = ModelQuery.for(info, undefined).where(meta.property, lookup)
                const ignored = options.ignore
                if (ignored !== undefined && ignored !== null) {
                    const key = typeof ignored === 'object' ? (ignored as Values)[model.primaryKey] : ignored
                    if (key !== undefined && key !== null) query = query.where(model.primaryKey, '!=', key)
                }
                if (options.constrain !== undefined) {
                    const narrowed = options.constrain(query as never)
                    if (!(narrowed instanceof ModelQuery)) {
                        throw new InvalidModelValueError(
                            `The function given to ${helper} must return the query it was given, with its clauses added.`,
                        )
                    }
                    query = narrowed
                }
                return query.exists()
            },
        })
    }

    static all(this: RuntimeModel): Promise<object[]> {
        return ModelQuery.for(infoOf(this), undefined).get()
    }

    /** Loads relationships onto rows already read, one query per relationship: `Post.loadMany(posts, 'user')`. */
    static async loadMany(this: RuntimeModel, rows: readonly object[], ...args: unknown[]): Promise<object[]> {
        const info = infoOf(this)
        if (!Array.isArray(rows) || rows.some((row) => !(row instanceof this))) {
            throw new InvalidModelValueError(
                `${info.displayName}.loadMany() takes an array of ${info.displayName} rows, then the relationships.`,
            )
        }
        const nodes = parseLoads(info, 'loadMany()', args)
        // Rows read from different connections load from their own.
        const byConnection = new Map<string | undefined, object[]>()
        for (const row of rows) {
            const connection = (row as { [connectionKey]?: string })[connectionKey]
            const group = byConnection.get(connection)
            if (group === undefined) byConnection.set(connection, [row])
            else group.push(row)
        }
        for (const [connection, group] of byConnection) await info.load(group, nodes, connection)
        return rows as object[]
    }

    // ── statics: writing ─────────────────────────────────────────────────────────────────────────────────────────────

    static create(this: RuntimeModel, values: unknown): Promise<object> {
        return createRow(this, values, undefined)
    }

    static async destroy(this: RuntimeModel, ids: readonly unknown[]): Promise<number> {
        const rows = (await ModelQuery.for(infoOf(this), undefined).findMany(ids)) as ModelBase[]
        for (const row of rows) await row.delete()
        return rows.length
    }

    static async firstOrCreate(this: RuntimeModel, attributes: unknown, values: unknown = {}): Promise<[object, boolean]> {
        const found = await matching(this, attributes, 'firstOrCreate()').first()
        if (found !== null) return [found, false]
        return [
            await ModelBase.create.call(this, { ...(attributes as Values), ...valuesObject(infoOf(this), 'firstOrCreate()', values) }),
            true,
        ]
    }

    static async updateOrCreate(this: RuntimeModel, attributes: unknown, values: unknown = {}): Promise<object> {
        const found = (await matching(this, attributes, 'updateOrCreate()').first()) as ModelBase | null
        const rest = valuesObject(infoOf(this), 'updateOrCreate()', values)
        if (found !== null) return found.update(rest)
        return ModelBase.create.call(this, { ...(attributes as Values), ...rest })
    }

    static async insertMany(this: RuntimeModel, rows: readonly unknown[]): Promise<number> {
        const stored = await storedRows(this, rows, 'insertMany()')
        return stored.length === 0 ? 0 : baseQuery(infoOf(this), undefined).insert(stored)
    }

    static async upsert(this: RuntimeModel, rows: readonly unknown[], uniqueBy: unknown, update?: readonly string[]): Promise<number> {
        const info = infoOf(this)
        const stored = await storedRows(this, rows, 'upsert()')
        const [first] = stored
        if (first === undefined) return 0
        const unique = typeof uniqueBy === 'string' ? [uniqueBy] : Array.isArray(uniqueBy) ? (uniqueBy as string[]) : []
        for (const property of unique) {
            if (!info.meta.byProperty.has(property)) {
                throw new UnknownModelColumnError(
                    info.displayName,
                    property,
                    info.meta.columns.map((each) => each.property),
                )
            }
        }
        const created = info.meta.columns.find((column) => column.options.generated === 'createdAt')?.property
        const updated = info.meta.columns.find((column) => column.options.generated === 'updatedAt')?.property
        const columns =
            update === undefined
                ? Object.keys(first).filter((property) => !unique.includes(property) && property !== created)
                : [...update, ...(updated !== undefined && !update.includes(updated) ? [updated] : [])]
        return baseQuery(info, undefined).upsert(stored, unique, columns)
    }

    // ── a row ────────────────────────────────────────────────────────────────────────────────────────────────────────

    relations(): Readonly<Record<string, Relation>> {
        return {}
    }

    async update(values: unknown): Promise<this> {
        const { model, info, id, connection } = target(this, 'update()')
        const written = await withHook(model, 'updating', connection, async () => {
            let given: Values = { ...valuesObject(info, 'update()', values) }
            if (typeof model.hooks.updating === 'function') {
                const changed = await model.hooks.updating(this, { ...given })
                if (changed !== undefined) given = { ...valuesObject(info, 'hooks.updating()', changed) }
            }
            const prepared = await prepare(model, given, 'update()', false)
            if (Object.keys(prepared.stored).length === 0) return null
            stamp(info, prepared, false)
            const affected = await baseQuery(info, connection).where(model.primaryKey, id).update(prepared.stored)
            if (affected === 0) throw new ModelNotFoundError(info.displayName, [id])
            assignColumns(info.meta, this, prepared.read)
            return Object.keys(prepared.read)
        })
        if (written !== null) await announce(model, 'updated', { model: this, changed: written })
        return this
    }

    async delete(): Promise<void> {
        const { model, info, id, connection } = target(this, 'delete()')
        await withHook(model, 'deleting', connection, async () => {
            if (typeof model.hooks.deleting === 'function') await model.hooks.deleting(this)
            await baseQuery(info, connection).where(model.primaryKey, id).delete()
        })
        Object.defineProperty(this, deletedKey, { value: true })
        await announce(model, 'deleted', { model: this })
    }

    increment(column: unknown, by: number | bigint = 1): Promise<this> {
        return step(this, 'increment()', column, by, 1) as Promise<this>
    }

    decrement(column: unknown, by: number | bigint = 1): Promise<this> {
        return step(this, 'decrement()', column, by, -1) as Promise<this>
    }

    async refresh(): Promise<this> {
        const { model, info, id, connection } = target(this, 'refresh()')
        const fresh = (await baseQuery(info, connection).where(model.primaryKey, id).first()) as Values | null
        if (fresh === null) throw new ModelNotFoundError(info.displayName, [id])
        for (const column of info.meta.columns) {
            if (column.property in fresh) setColumn(this, column, fresh[column.property])
        }
        const loads = (this as { [loadsKey]?: readonly LoadNode[] })[loadsKey]
        if (loads !== undefined) await info.load([this], loads, connection)
        return this
    }

    /** Loads relationships onto this row and returns it: `post.load('tags', 'comments.user')`. */
    async load(...args: unknown[]): Promise<this> {
        const model = this.constructor as unknown as RuntimeModel
        const info = infoOf(model)
        await info.load([this], parseLoads(info, 'load()', args), (this as { [connectionKey]?: string })[connectionKey])
        return this
    }

    /** A relationship of this row as a query of its related rows: `post.related('comments').where(…).get()`. */
    related(name: unknown): ModelQuery {
        const info = infoOf(this.constructor as unknown as RuntimeModel)
        if (typeof name !== 'string' || name === '') {
            throw new InvalidModelValueError(`${info.displayName}.related() takes the name of a relationship: post.related('comments').`)
        }
        return relationQuery(info, this, name, (this as { [connectionKey]?: string })[connectionKey])
    }

    /** The row as `toWire()` sends it: the same as its JSON. */
    [toWireKey](): Record<string, unknown> {
        return this.toJSON()
    }

    /** The properties `toWire()` sends: the columns but the hidden ones, and the relationships loaded. */
    [wireKeysKey](): readonly string[] {
        const hidden = infoOf(this.constructor as unknown as RuntimeModel).meta.hidden
        const keys = Object.keys(this)
        return hidden.size === 0 ? keys : keys.filter((key) => !hidden.has(key))
    }

    /** What a row is called when it is passed where plain data belongs: a cached value, a job's payload. */
    [plainDataKey](): PlainDataDescription {
        return { kind: 'model', name: displayName(this.constructor as unknown as RuntimeModel) }
    }

    /** The columns, minus hidden ones, and the relationships loaded, recursively. */
    toJSON(): Record<string, unknown> {
        const hidden = infoOf(this.constructor as unknown as RuntimeModel).meta.hidden
        const json: Record<string, unknown> = {}
        for (const key of Object.keys(this)) {
            if (hidden.has(key)) continue
            const value = (this as unknown as Record<string, unknown>)[key]
            json[key] = typeof value === 'bigint' ? value.toString() : value instanceof Float32Array ? Array.from(value) : value
        }
        return json
    }
}

/** Inserts a row, with the `creating` hook, on the connection given. */
async function createRow(model: RuntimeModel, values: unknown, connection: string | undefined): Promise<object> {
    const info = infoOf(model)
    const row = await withHook(model, 'creating', connection, async () => {
        let given: Values = { ...valuesObject(info, 'create()', values) }
        if (typeof model.hooks.creating === 'function') {
            const changed = await model.hooks.creating({ ...given })
            if (changed !== undefined) given = { ...valuesObject(info, 'hooks.creating()', changed) }
        }
        const prepared = await prepare(model, given, 'create()', false)
        stamp(info, prepared, true)
        return insertRow(model, prepared, connection)
    })
    await announce(model, 'created', { model: row })
    return row
}

/** A query for the rows whose columns equal `attributes`. */
function matching(model: RuntimeModel, attributes: unknown, helper: string): ModelQuery {
    const info = infoOf(model)
    let query = ModelQuery.for(info, undefined)
    for (const [property, value] of Object.entries(valuesObject(info, helper, attributes))) {
        if (value === undefined) continue
        if (!info.meta.byProperty.has(property)) {
            throw new UnknownModelColumnError(
                info.displayName,
                property,
                info.meta.columns.map((each) => each.property),
            )
        }
        query = query.where(property, value)
    }
    return query
}

async function storedRows(model: RuntimeModel, rows: readonly unknown[], helper: string): Promise<Values[]> {
    const info = infoOf(model)
    if (!Array.isArray(rows)) throw new InvalidModelValueError(`${info.displayName}.${helper} takes an array of rows.`)
    const stored: Values[] = []
    for (const row of rows) {
        const prepared = await prepare(model, row, helper, false)
        stamp(info, prepared, true)
        stored.push(prepared.stored)
    }
    return stored
}

/**
 * A model's base class: `class Post extends Model('posts', { id: column.id(), title: column.string() }) {}`. The table
 * name is explicit; property names are camelCase and their columns the snake_case form.
 */
export function Model<const T extends string, C extends Columns>(table: T, columns: C): ModelClass<T, C> {
    if (typeof table !== 'string' || table.trim() === '') {
        throw new ModelDefinitionError("Model() takes the table's name first: class Post extends Model('posts', { … }) {}")
    }
    if (typeof columns !== 'object' || columns === null || Array.isArray(columns)) {
        throw new ModelDefinitionError(`Model('${table}') takes the columns second: Model('${table}', { id: column.id(), … }).`)
    }
    for (const [property, declaration] of Object.entries(columns)) {
        if (!isColumn(declaration)) {
            throw new ModelDefinitionError(
                `Model('${table}') was given ${property}, which is not a column. Declare it with column: ${property}: column.string().`,
            )
        }
        if (rowMethods.includes(property)) {
            throw new ModelDefinitionError(
                `Model('${table}') declares the column ${property}, which is also a method of every row. Name the property differently and keep the column with .named('${property}').`,
            )
        }
    }
    const meta = describeColumns(`Model('${table}')`, table, columns)
    const frozen = Object.freeze({ ...columns })
    const Base = class extends ModelBase {
        static readonly table = table
        static readonly columns = frozen
    }
    Object.defineProperty(Base, metaKey, { value: meta })
    Object.defineProperty(Base, 'name', { value: `Model(${table})` })
    // The runtime class has every static and row method; the column properties exist on the rows it makes, and the
    // statics' `this` types are declared in ModelStatics.
    return Base as unknown as ModelClass<T, C>
}
