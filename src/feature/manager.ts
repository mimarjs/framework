// Deciding features: a feature's value for a scope is read from the store, or decided by its function and stored when
// there is none, so the scope keeps its answer. Within one unit of work (a request, a command, a job) each value is
// read once and remembered, so every check in it agrees even if another process changes the stored value meanwhile.
import { randomInt } from 'node:crypto'
import type { FeatureConfig } from '../config/index.ts'
import type { DatabaseConnection } from '../db/index.ts'
import { MimarError } from '../errors/index.ts'
import { isModel } from '../model/index.ts'
import { currentScope, currentUser } from '../scope/index.ts'
import { type Clock, type Frozen, isJsonValue } from '../support/index.ts'
import { DatabaseFeatureStore } from './database.ts'
import type { AnyFeature, FeatureValue } from './feature.ts'
import { type FeatureKey, type FeaturePurge, type FeatureStore, type FeatureStoreFactory, MemoryFeatureStore } from './store.ts'

/** The scope a feature that takes no argument is decided for. */
export const globalScope = Symbol('the application')

/** The key of the scope of a feature that takes no argument. */
const globalKey = '__global'
/** The key guests share, for a feature that decides for guests. */
const guestKey = '__guest'

/** A store name that is neither built in nor registered. */
export class UnknownFeatureStoreError extends MimarError {
    constructor(name: string, known: readonly string[]) {
        super(
            'E_UNKNOWN_DRIVER',
            `There is no feature store named "${name}". The stores are: ${known.join(', ')}. Register another with app.feature().extend().`,
        )
    }
}

/** A value a feature cannot hold. */
export class FeatureValueError extends MimarError {
    constructor(feature: string, value: unknown, decided: boolean) {
        const shown =
            value === undefined ? 'undefined' : typeof value === 'function' ? 'a function' : `a ${typeof value} that is not JSON data`
        super(
            'E_FEATURE_VALUE',
            decided
                ? `The function of the feature "${feature}" returned ${shown}. A feature is true or false, or JSON data such as 'blue'; every value but false is active.`
                : `The feature "${feature}" cannot hold ${shown}: its values are JSON data, such as true or 'blue'.`,
        )
    }
}

export interface FeatureManagerOptions {
    readonly config: Frozen<FeatureConfig>
    readonly clock: Clock
    readonly drivers?: ReadonlyMap<string, FeatureStoreFactory>
    /** The `database` store's connection by name, or the default connection for null. */
    readonly database?: (name: string | null) => DatabaseConnection
}

type Fake = { readonly value: FeatureValue } | { readonly decide: (scope: unknown) => unknown }

/** The features of an application, the stores they are kept in, the fake and the lottery. */
export class FeatureManager {
    static readonly builtInStores: readonly string[] = ['database', 'memory']

    readonly config: Frozen<FeatureConfig>
    readonly #options: FeatureManagerOptions
    readonly #drivers: ReadonlyMap<string, FeatureStoreFactory>
    readonly #stores = new Map<string, FeatureStore>()
    readonly #defined = new Map<string, AnyFeature>()
    readonly #fakes = new Map<string, Fake>()
    #draws: boolean[] = []
    #always: boolean | null = null

    constructor(options: FeatureManagerOptions) {
        this.config = options.config
        this.#options = options
        this.#drivers = options.drivers ?? new Map()
    }

    /** Whether `name` is a store this manager can build. */
    static knows(name: string, drivers: ReadonlyMap<string, unknown>): boolean {
        return FeatureManager.builtInStores.includes(name) || drivers.has(name)
    }

    /** The store of this name, built once: FEATURE_STORE when no name is given. */
    store(name: string = this.config.store): FeatureStore {
        let store = this.#stores.get(name)
        if (store !== undefined) return store
        const factory = this.#drivers.get(name)
        if (factory !== undefined) store = factory({ name })
        else if (name === 'memory') store = new MemoryFeatureStore()
        else if (name === 'database' && this.#options.database !== undefined) {
            const database = this.#options.database
            const connection = this.config.connection
            store = new DatabaseFeatureStore({
                connection: () => database(connection),
                table: this.config.table,
                clock: this.#options.clock,
            })
        } else {
            throw new UnknownFeatureStoreError(name, [...new Set([...FeatureManager.builtInStores, ...this.#drivers.keys()])].sort())
        }
        this.#stores.set(name, store)
        return store
    }

    /** Records a feature the application defines (found in app/features/ or added with `app.add()`). */
    define(feature: AnyFeature): void {
        this.#defined.set(feature.name, feature)
    }

    /** The features the application defines, by name. */
    defined(): readonly AnyFeature[] {
        return [...this.#defined.values()]
    }

    /** The scope an unscoped check uses: the application for a feature that takes no argument, else the signed-in user. */
    implicitScope(feature: AnyFeature): unknown {
        return feature.global ? globalScope : currentUser()
    }

    /** The stored key of `scope` for `feature`; null when the feature has no value for it (a guest). */
    key(feature: AnyFeature, scope: unknown): string | null {
        if (scope === globalScope) {
            if (!feature.global) {
                throw new MimarError(
                    'E_FEATURE_SCOPE',
                    `The feature "${feature.name}" is decided for a scope: check it with feature.for(scope).`,
                )
            }
            return globalKey
        }
        if (feature.global) {
            throw new MimarError(
                'E_FEATURE_SCOPE',
                `The feature "${feature.name}" takes no scope: it has one value for the whole application. Check it with feature.active(${feature.name}), without for().`,
            )
        }
        if (scope === null || scope === undefined) return feature.guests ? guestKey : null
        return scopeKey(scope)
    }

    /** The value of `feature` for `scope`: faked, remembered, stored, or decided by its function and stored. */
    async value(feature: AnyFeature, scope: unknown): Promise<FeatureValue> {
        const key = this.key(feature, scope)
        if (key === null) return false
        const fake = this.#fakes.get(feature.name)
        if (fake !== undefined) return 'value' in fake ? fake.value : this.#checked(feature, await fake.decide(this.#argument(scope)), true)
        const memo = currentScope()?.memo
        const memoKey = rememberedAs(feature.name, key)
        const remembered = memo?.get(memoKey)
        if (remembered !== undefined) return remembered as Promise<FeatureValue>
        const promise = this.#read(feature, scope, key)
        if (memo !== undefined) {
            memo.set(memoKey, promise)
            promise.catch(() => {
                if (memo.get(memoKey) === promise) memo.delete(memoKey)
            })
        }
        return promise
    }

    /** The values of several features, each for its scope, reading the store once for all that are not remembered. */
    async values(checks: readonly { readonly feature: AnyFeature; readonly scope: unknown }[]): Promise<FeatureValue[]> {
        const memo = currentScope()?.memo
        const unread: { feature: AnyFeature; scope: unknown; key: string }[] = []
        for (const { feature, scope } of checks) {
            const key = this.key(feature, scope)
            if (key === null || this.#fakes.has(feature.name) || memo?.has(rememberedAs(feature.name, key))) continue
            if (!unread.some((entry) => entry.feature.name === feature.name && entry.key === key)) unread.push({ feature, scope, key })
        }
        if (unread.length > 0) {
            const stored = await this.store().get(unread.map(({ feature, key }) => ({ feature: feature.name, scope: key })))
            unread.forEach(({ feature, key }, index) => {
                const value = stored[index]
                if (value !== undefined) memo?.set(rememberedAs(feature.name, key), Promise.resolve(value))
            })
        }
        return Promise.all(checks.map(({ feature, scope }) => this.value(feature, scope)))
    }

    /** Stores `value` for `scope`, replacing what was there. */
    async set(feature: AnyFeature, scope: unknown, value: unknown, helper: string): Promise<void> {
        const key = this.#writableKey(feature, scope, helper)
        const checked = this.#checked(feature, value, false)
        await this.store().set({ feature: feature.name, scope: key }, checked)
        currentScope()?.memo.set(rememberedAs(feature.name, key), Promise.resolve(checked))
    }

    /** Removes the stored value for `scope`, so the next check decides it again. */
    async forget(feature: AnyFeature, scope: unknown, helper: string): Promise<void> {
        const key = this.#writableKey(feature, scope, helper)
        await this.store().delete({ feature: feature.name, scope: key })
        currentScope()?.memo.delete(rememberedAs(feature.name, key))
    }

    /** Replaces the stored value of every scope that has one. */
    async setForAllScopes(feature: AnyFeature, value: unknown): Promise<void> {
        const checked = this.#checked(feature, value, false)
        await this.store().setForAllScopes(feature.name, checked)
        this.#forgetRemembered((name) => name === feature.name)
    }

    /** Removes the stored values of the features `purge` selects. */
    async purge(purge: FeaturePurge): Promise<number> {
        const removed = await this.store().purge(purge)
        const only = purge.only
        const except = purge.except ?? []
        this.#forgetRemembered((name) => (only === undefined || only.includes(name)) && !except.includes(name))
        return removed
    }

    /** In tests: these features have these values for every scope, or the value a function gives for each scope. */
    fake(values: Readonly<Record<string, unknown>>): void {
        if (typeof values !== 'object' || values === null || Array.isArray(values)) {
            throw new MimarError(
                'E_INVALID_FEATURE',
                "feature.fake() takes values by feature name: feature.fake({ 'new-dashboard': true }).",
            )
        }
        for (const [name, value] of Object.entries(values)) {
            if (typeof value === 'function') this.#fakes.set(name, { decide: value as (scope: unknown) => unknown })
            else if (isJsonValue(value)) this.#fakes.set(name, { value })
            else throw new FeatureValueError(name, value, false)
        }
        this.#forgetRemembered((name) => Object.hasOwn(values, name))
    }

    /** One draw of a lottery with `chances` in `outOf`: fixed results first, then always or at random. */
    draw(chances: number, outOf: number): boolean {
        validOdds(chances, outOf)
        const fixed = this.#draws.shift()
        if (fixed !== undefined) return fixed
        if (this.#always !== null) return this.#always
        return randomDraw(chances, outOf)
    }

    /** In tests: every draw wins (true), loses (false), or is random again (null). Clears fixed results. */
    always(result: boolean | null): void {
        this.#always = result
        this.#draws = []
    }

    /** In tests: the next draws give these results, in order; then draws are as before. */
    fix(results: readonly boolean[]): void {
        if (!Array.isArray(results) || !results.every((result) => typeof result === 'boolean')) {
            throw new MimarError('E_INVALID_FEATURE', 'lottery.fix() takes the results of the next draws: lottery.fix([true, false]).')
        }
        this.#draws.push(...results)
    }

    async #read(feature: AnyFeature, scope: unknown, key: string): Promise<FeatureValue> {
        const store = this.store()
        const stored = (await store.get([{ feature: feature.name, scope: key }]))[0]
        if (stored !== undefined) return stored
        const decided = this.#checked(feature, await feature.resolve(this.#argument(scope)), true)
        return store.add({ feature: feature.name, scope: key }, decided)
    }

    /** What the function receives: nothing for the application, null for a guest, else the scope. */
    #argument(scope: unknown): unknown {
        if (scope === globalScope) return undefined
        return scope ?? null
    }

    #writableKey(feature: AnyFeature, scope: unknown, helper: string): string {
        const key = this.key(feature, scope)
        if (key === null) {
            throw new MimarError(
                'E_FEATURE_SCOPE',
                `Nobody is signed in, so ${helper} has no user to change "${feature.name}" for. Name the scope: feature.for(user).`,
            )
        }
        return key
    }

    #checked(feature: AnyFeature, value: unknown, decided: boolean): FeatureValue {
        if (!isJsonValue(value)) throw new FeatureValueError(feature.name, value, decided)
        return value
    }

    #forgetRemembered(matches: (name: string) => boolean): void {
        const memo = currentScope()?.memo
        if (memo === undefined) return
        for (const memoKey of [...memo.keys()]) {
            if (!memoKey.startsWith(memoPrefix)) continue
            const name = memoKey.slice(memoPrefix.length, memoKey.indexOf('\u0000', memoPrefix.length))
            if (matches(name)) memo.delete(memoKey)
        }
    }
}

const memoPrefix = 'mimar.feature\u0000'

/** The key a feature's value for a scope is remembered under in the unit of work. */
function rememberedAs(feature: string, scope: string): string {
    return `${memoPrefix}${feature}\u0000${scope}`
}

/** The key a scope's values are stored under: `users|42` for a model's row, the string or number itself otherwise. */
export function scopeKey(scope: unknown): string {
    if (typeof scope === 'string') return scope
    if (typeof scope === 'number' && Number.isFinite(scope)) return String(scope)
    const model = typeof scope === 'object' && scope !== null ? (scope as { constructor?: unknown }).constructor : undefined
    if (isModel(model)) {
        const key = (scope as Record<string, unknown>)[model.primaryKey]
        if (typeof key === 'string' || typeof key === 'number') return `${model.table}|${key}`
        throw new MimarError('E_FEATURE_SCOPE', `A feature's scope must be saved, so it has its key: this ${model.name} has none yet.`)
    }
    throw new MimarError('E_FEATURE_SCOPE', "A feature's scope is a model's row, such as a User or a Team, a string or a number.")
}

function validOdds(chances: number, outOf: number): void {
    if (!Number.isInteger(chances) || !Number.isInteger(outOf) || outOf < 1 || chances < 0 || chances > outOf || outOf >= 2 ** 48) {
        throw new MimarError(
            'E_INVALID_FEATURE',
            `lottery(${chances}, ${outOf}): the odds are whole numbers, chances out of at least 1: lottery(1, 100).`,
        )
    }
}

function randomDraw(chances: number, outOf: number): boolean {
    return randomInt(outOf) < chances
}

/** A lottery draw outside an application: always at random. */
export function drawOutside(chances: number, outOf: number): boolean {
    validOdds(chances, outOf)
    return randomDraw(chances, outOf)
}

export type { FeatureKey }
