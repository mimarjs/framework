// Factories: a model's fake rows, as values. `defineFactory(Post, (fake) => ({ … }))` gives an immutable factory;
// `state`, `count`, `sequence`, `for`, `has`, `attach` and `recycle` return new ones, and `create()` inserts through the
// model. A `belongsTo` the values leave out is filled with a parent made by the related model's registered factory (the
// one exported from database/factories/), unless `for()` or `recycle()` supplies one.
import { MimarError } from '../errors/index.ts'
import {
    type AnyModel,
    type CreateValues,
    displayName,
    isModel,
    type RelatedModel,
    type RelationKind,
    type RuntimeModel,
    relationKeys,
    relationsOf,
    type UpdateValues,
} from '../model/index.ts'
import { currentScope } from '../scope/index.ts'
import { Faker } from './fake.ts'

const factoryBrand: unique symbol = Symbol.for('mimar.factory')

/** Thrown for a factory that cannot be built or used as written. */
export class FactoryError extends MimarError {
    constructor(message: string) {
        super('E_FACTORY', message)
    }
}

// ── types ────────────────────────────────────────────────────────────────────────────────────────────────────────────

type RelationsOf<I> = I extends { relations(): infer R } ? R : {}

/** The names of a row's relationships of the given kinds. */
type NamesOfKind<I, K extends RelationKind> = string extends keyof RelationsOf<I>
    ? never
    : { [N in keyof RelationsOf<I>]: RelationsOf<I>[N] extends { readonly kind: K } ? N : never }[keyof RelationsOf<I>] & string

/** The foreign keys of a row's `belongsTo` relationships: the named one, or `<name>Id`. */
type BelongsToForeignKey<I> = string extends keyof RelationsOf<I>
    ? never
    : {
          [N in keyof RelationsOf<I>]: RelationsOf<I>[N] extends { readonly kind: 'belongsTo'; readonly foreignKey: infer FK }
              ? FK extends string
                  ? FK
                  : `${N & string}Id`
              : never
      }[keyof RelationsOf<I>]

type Simplify<T> = { [K in keyof T]: T[K] } & {}
type Optional<T, K extends PropertyKey> = Simplify<Omit<T, K> & Partial<Pick<T, Extract<keyof T, K>>>>

/**
 * What a factory's definition returns: the values `create` needs, except the foreign keys of `belongsTo`
 * relationships, which a parent fills.
 */
export type FactoryValues<M extends AnyModel> = Optional<CreateValues<M['columns']>, BelongsToForeignKey<InstanceType<M>>>

/** Values over the definition's: a state, a sequence step, or what `create()` and `make()` are given. */
export type FactoryOverrides<M extends AnyModel> = UpdateValues<M['columns']>

/** Refuses a definition that returns a key the model has no column for, naming it in the error. */
type NoUnknownColumns<R, V> = [Exclude<keyof R, keyof V>] extends [never]
    ? unknown
    : { readonly [K in Exclude<keyof R, keyof V> & string as `${K} is not a column of the model`]: never }

type Row<M extends AnyModel> = InstanceType<M>
type Related<M extends AnyModel, N extends string> = RelatedModel<InstanceType<M>, N>

/** A model's factory. Each method returns a new factory; `Many` is true after `count()`. */
export interface Factory<M extends AnyModel, Many extends boolean = false> {
    readonly [factoryBrand]: true
    readonly model: M
    /** Values over the definition's, or a function of the generator and the row's index: `state({ publishedAt: null })`. */
    state(values: FactoryOverrides<M> | ((fake: Faker, index: number) => FactoryOverrides<M>)): Factory<M, Many>
    /** Makes `n` rows: `create()` then returns an array. */
    count(n: number): Factory<M, true>
    /** Values that change with each row: a function of its index (from 0), or values used in turn. */
    sequence(next: (index: number, fake: Faker) => FactoryOverrides<M>): Factory<M, Many>
    sequence(...values: readonly FactoryOverrides<M>[]): Factory<M, Many>
    /** The parent of a `belongsTo`: a row, or a factory that makes one parent for all the rows. */
    for<N extends NamesOfKind<Row<M>, 'belongsTo'>>(name: N, parent: Factory<Related<M, N>> | Row<Related<M, N>>): Factory<M, Many>
    /** Children through a `hasMany` or `hasOne`, made for each row: `has('comments', comments.count(3))`. */
    has<N extends NamesOfKind<Row<M>, 'hasMany' | 'hasOne'>>(name: N, children: Factory<Related<M, N>, boolean>): Factory<M, Many>
    /** Rows linked through a `belongsToMany`: made by a factory for each row, or given. Pivot values optional. */
    attach<N extends NamesOfKind<Row<M>, 'belongsToMany'>>(
        name: N,
        related: Factory<Related<M, N>, boolean> | Row<Related<M, N>> | readonly Row<Related<M, N>>[],
        pivot?: Readonly<Record<string, unknown>>,
    ): Factory<M, Many>
    /** Rows to use as the parents of every `belongsTo` to their model, here and in the factories this one uses. */
    recycle(rows: object | readonly object[]): Factory<M, Many>
    /** The values a row would be created with, without inserting anything (no parents are made). */
    make(overrides?: FactoryOverrides<M>): Many extends true ? FactoryValues<M>[] : FactoryValues<M>
    /** Inserts the rows (and the parents and children they need) and returns them. */
    create(overrides?: FactoryOverrides<M>): Promise<Many extends true ? Row<M>[] : Row<M>>
}

/** Any factory, as code that takes one without knowing its model sees it. */
// biome-ignore lint/suspicious/noExplicitAny: any model's factory, single or many
export type AnyFactory = Factory<any, boolean>

// ── run time ─────────────────────────────────────────────────────────────────────────────────────────────────────────

type Values = Record<string, unknown>
type StateEntry = Values | ((fake: Faker, index: number) => Values)

interface Plan {
    readonly model: RuntimeModel
    readonly definition: (fake: Faker) => Values
    readonly states: readonly StateEntry[]
    readonly sequence: ((index: number, fake: Faker) => Values) | undefined
    readonly count: number | undefined
    readonly parents: ReadonlyMap<string, ModelFactory | object>
    readonly children: readonly { readonly name: string; readonly factory: ModelFactory }[]
    readonly attached: readonly {
        readonly name: string
        readonly related: ModelFactory | readonly object[]
        readonly pivot: Readonly<Values> | undefined
    }[]
    readonly recycled: readonly object[]
}

/** The factories an application registered: one per model, by being exported from database/factories/. */
export class FactoryRegistry {
    readonly #byModel = new Map<RuntimeModel, { factory: AnyFactory; source: string }>()

    /** Registers a factory made by `defineFactory`. Returns a problem message when its model already has one. */
    add(factory: AnyFactory, source: string): string | null {
        const model = factory.model as RuntimeModel
        const earlier = this.#byModel.get(model)
        if (earlier !== undefined) {
            if (earlier.factory === factory) return null
            return `Two factories are defined for ${displayName(model)}:\n  ${earlier.source}\n  ${source}\nEach model has one, made by defineFactory(); derive the others from it with .state().`
        }
        this.#byModel.set(model, { factory, source })
        return null
    }

    /** The registered factory of a model. */
    for<M extends AnyModel>(model: M): Factory<M> | undefined {
        return this.#byModel.get(model as unknown as RuntimeModel)?.factory as Factory<M> | undefined
    }

    /** Every registered factory, with where it was found. */
    all(): readonly { readonly model: RuntimeModel; readonly source: string }[] {
        return [...this.#byModel].map(([model, { source }]) => ({ model, source }))
    }
}

/** The generator of the current run: the application's (seeded with FAKER_SEED), or a new one outside an application. */
export function currentFaker(): Faker {
    const app = currentScope()?.app
    return app === undefined ? new Faker() : app.resolve(Faker)
}

function currentRegistry(): FactoryRegistry | undefined {
    return currentScope()?.app.resolve(FactoryRegistry)
}

/** Whether a value is a factory. */
export function isFactory(value: unknown): value is AnyFactory {
    return value instanceof ModelFactory
}

/** Whether a value is a factory made by `defineFactory` itself, which registers for its model. */
export function isRootFactory(value: unknown): value is AnyFactory {
    return value instanceof ModelFactory && value.root
}

function asValues(helper: string, value: unknown): Values {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        throw new FactoryError(
            `${helper} returned ${value === null ? 'null' : Array.isArray(value) ? 'an array' : typeof value}. It returns an object of column values.`,
        )
    }
    return value as Values
}

class ModelFactory {
    readonly [factoryBrand] = true as const
    readonly #plan: Plan
    readonly root: boolean

    constructor(plan: Plan, root = false) {
        this.#plan = plan
        this.root = root
    }

    get model(): RuntimeModel {
        return this.#plan.model
    }

    get #name(): string {
        return `The ${displayName(this.#plan.model)} factory`
    }

    #with(change: Partial<Plan>): ModelFactory {
        return new ModelFactory({ ...this.#plan, ...change })
    }

    #relation(helper: string, name: unknown, kinds: readonly RelationKind[]) {
        const relations = relationsOf(this.#plan.model)
        const relation = typeof name === 'string' && Object.hasOwn(relations, name) ? relations[name] : undefined
        const fitting = Object.entries(relations)
            .filter(([, each]) => kinds.includes(each.kind))
            .map(([each]) => each)
        if (relation === undefined || !kinds.includes(relation.kind)) {
            throw new FactoryError(
                `${helper} takes the name of a ${kinds.join(' or ')} relationship of ${displayName(this.#plan.model)}, not ${JSON.stringify(name)}. ${fitting.length === 0 ? `${displayName(this.#plan.model)} has none.` : `They are: ${fitting.join(', ')}.`}`,
            )
        }
        const related = relation.related() as RuntimeModel
        return { relation, related, keys: relationKeys(this.#plan.model, name as string, relation, related) }
    }

    state(values: StateEntry): ModelFactory {
        if (typeof values !== 'function') asValues('state()', values)
        return this.#with({ states: [...this.#plan.states, values] })
    }

    count(n: number): ModelFactory {
        if (!Number.isSafeInteger(n) || n < 0) throw new FactoryError(`count() takes a whole number of rows, not ${n}.`)
        return this.#with({ count: n })
    }

    sequence(...steps: unknown[]): ModelFactory {
        const [first] = steps
        if (steps.length === 1 && typeof first === 'function') {
            const next = first as (index: number, fake: Faker) => Values
            return this.#with({ sequence: (index, fake) => asValues('sequence()', next(index, fake)) })
        }
        if (steps.length === 0) throw new FactoryError('sequence() takes a function of the index, or the values to use in turn.')
        const values = steps.map((step) => asValues('sequence()', step))
        return this.#with({ sequence: (index) => values[index % values.length]! })
    }

    for(name: string, parent: unknown): ModelFactory {
        const { related } = this.#relation('for()', name, ['belongsTo'])
        if (parent instanceof ModelFactory) {
            if (parent.model !== related)
                throw new FactoryError(`for('${name}') takes a ${displayName(related)} factory, not ${parent.#name.toLowerCase()}.`)
            if (parent.#plan.count !== undefined) throw new FactoryError(`for('${name}') takes a factory of one parent: drop its count().`)
        } else if (!(parent instanceof related)) {
            throw new FactoryError(`for('${name}') takes a ${displayName(related)} row or factory.`)
        }
        const parents = new Map(this.#plan.parents)
        parents.set(name, parent as object)
        return this.#with({ parents })
    }

    has(name: string, children: unknown): ModelFactory {
        const { related } = this.#relation('has()', name, ['hasMany', 'hasOne'])
        if (!(children instanceof ModelFactory) || children.model !== related) {
            throw new FactoryError(`has('${name}') takes a ${displayName(related)} factory: has('${name}', ${'factory'}.count(3)).`)
        }
        return this.#with({ children: [...this.#plan.children, { name, factory: children }] })
    }

    attach(name: string, related: unknown, pivot?: Readonly<Values>): ModelFactory {
        const { related: model } = this.#relation('attach()', name, ['belongsToMany'])
        const rows = related instanceof ModelFactory ? related : Array.isArray(related) ? related : [related]
        if (rows instanceof ModelFactory ? rows.model !== model : !rows.every((row) => row instanceof model)) {
            throw new FactoryError(`attach('${name}') takes ${displayName(model)} rows or a ${displayName(model)} factory.`)
        }
        if (pivot !== undefined) asValues(`attach('${name}', …, pivot)`, pivot)
        return this.#with({ attached: [...this.#plan.attached, { name, related: rows as ModelFactory | readonly object[], pivot }] })
    }

    recycle(rows: object | readonly object[]): ModelFactory {
        const list = Array.isArray(rows) ? rows : [rows]
        if (!list.every((row) => row !== null && typeof row === 'object' && isModel(row.constructor))) {
            throw new FactoryError('recycle() takes rows of models: recycle(user) or recycle(users).')
        }
        return this.#with({ recycled: [...this.#plan.recycled, ...list] })
    }

    /** The values of row `index`: definition, states, sequence, overrides. */
    #values(index: number, overrides: Values, fake: Faker): Values {
        const values = { ...asValues(`${this.#name}'s definition`, this.#plan.definition(fake)) }
        for (const state of this.#plan.states)
            Object.assign(values, typeof state === 'function' ? asValues('state()', state(fake, index)) : state)
        if (this.#plan.sequence !== undefined) Object.assign(values, this.#plan.sequence(index, fake))
        return Object.assign(values, overrides)
    }

    make(overrides: Values = {}): Values | Values[] {
        const fake = currentFaker()
        const made = Array.from({ length: this.#plan.count ?? 1 }, (_, index) => this.#values(index, asValues('make()', overrides), fake))
        return this.#plan.count === undefined ? made[0]! : made
    }

    async create(overrides: Values = {}): Promise<object | object[]> {
        asValues('create()', overrides)
        const fake = currentFaker()
        const registry = currentRegistry()
        const shared = new Map<string, Promise<object>>()
        const made: object[] = []
        for (let index = 0; index < (this.#plan.count ?? 1); index++)
            made.push(await this.#createOne(index, overrides, fake, registry, shared))
        return this.#plan.count === undefined ? made[0]! : made
    }

    /** This factory with more rows to recycle: the ones the factory using it was given. */
    #recycling(rows: readonly object[]): ModelFactory {
        return rows.length === 0 ? this : this.#with({ recycled: [...this.#plan.recycled, ...rows] })
    }

    async #createOne(
        index: number,
        overrides: Values,
        fake: Faker,
        registry: FactoryRegistry | undefined,
        shared: Map<string, Promise<object>>,
    ): Promise<object> {
        const { model, recycled } = this.#plan
        const values = this.#values(index, overrides, fake)
        for (const [name, relation] of Object.entries(relationsOf(model))) {
            if (relation.kind !== 'belongsTo') continue
            const related = relation.related() as RuntimeModel
            const keys = relationKeys(model, name, relation, related)
            if (keys.kind !== 'belongsTo') continue
            const given = this.#plan.parents.get(name)
            let parent: object | undefined
            if (given !== undefined) {
                if (given instanceof ModelFactory) {
                    let pending = shared.get(name)
                    if (pending === undefined) {
                        pending = given.#recycling(recycled).create() as Promise<object>
                        shared.set(name, pending)
                    }
                    parent = await pending
                } else parent = given
            } else if (values[keys.foreignKey] !== undefined) continue
            else {
                const reusable = recycled.filter((row) => row instanceof related)
                if (reusable.length > 0) parent = fake.pick(reusable)
                else if (model.columns[keys.foreignKey]?.options.nullable) continue
                else {
                    const factory = registry?.for(related as unknown as AnyModel) as unknown as ModelFactory | undefined
                    if (factory === undefined) {
                        throw new FactoryError(
                            `${this.#name} needs ${displayName(model)}.${keys.foreignKey}: the values leave it out, and ${displayName(related)} has no factory in database/factories/. Pass a parent with .for('${name}', ${'row'}), set ${keys.foreignKey}, or define a factory for ${displayName(related)}.`,
                        )
                    }
                    parent = await factory.#recycling(recycled).create()
                }
            }
            values[keys.foreignKey] = (parent as Values)[keys.ownerKey]
        }
        const row = (await (model as unknown as { create(values: Values): Promise<object> }).create(values)) as Values
        for (const { name, factory } of this.#plan.children) {
            const { keys } = this.#relation('has()', name, ['hasMany', 'hasOne'])
            if (keys.kind !== 'hasMany' && keys.kind !== 'hasOne') continue
            await factory.#recycling(recycled).create({ [keys.foreignKey]: row[keys.localKey] })
        }
        for (const { name, related, pivot } of this.#plan.attached) {
            const rows = related instanceof ModelFactory ? await related.#recycling(recycled).create() : related
            const relation = (
                row as unknown as { related(name: string): { attach(ids: unknown, values?: unknown): Promise<void> } }
            ).related(name)
            await (pivot === undefined ? relation.attach(rows) : relation.attach(rows, pivot))
        }
        return row
    }
}

/**
 * A model's factory: the values of a fake row, from the generator. Export it from a file in database/factories/ to
 * register it, so that rows of other models that belong to this one get a parent made by it.
 */
export function defineFactory<M extends AnyModel, F extends (fake: Faker) => FactoryValues<M>>(
    model: M,
    definition: F & NoUnknownColumns<ReturnType<F>, FactoryValues<M>>,
): Factory<M> {
    if (!isModel(model)) throw new FactoryError('defineFactory() takes a model class first: defineFactory(Post, (fake) => ({ … })).')
    if (typeof definition !== 'function') {
        throw new FactoryError(
            `defineFactory(${displayName(model)}, …) takes a function of the generator: (fake) => ({ title: fake.sentence() }).`,
        )
    }
    const plan: Plan = {
        model,
        definition: definition as (fake: Faker) => Values,
        states: [],
        sequence: undefined,
        count: undefined,
        parents: new Map(),
        children: [],
        attached: [],
        recycled: [],
    }
    return new ModelFactory(plan, true) as unknown as Factory<M>
}
