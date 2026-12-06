// `feature`: checks and changes features for the signed-in user (or the application, for a feature that takes no
// argument), or for another scope with `feature.for(team)`. `requireFeature(flag)` guards a route; `lottery(1, 100)`
// draws the odds a feature's function rolls out with.
import type { AuthUser } from '../auth/index.ts'
import { abort, MimarError } from '../errors/index.ts'
import { defineMiddleware, type HttpRequest, type Middleware, type MiddlewareFactory } from '../http/index.ts'
import { currentApplication, currentScope } from '../scope/index.ts'
import { createFeatureTable } from './database.ts'
import { type AnyFeature, type Feature, type FeatureValueOf, type GlobalScope, isFeature } from './feature.ts'
import { drawOutside, FeatureManager } from './manager.ts'

function manager(helper: string): FeatureManager {
    return currentApplication(helper).resolve(FeatureManager)
}

/** What `activate` takes after the feature: the value, which may be left out (for `true`) when the feature can be true. */
export type ActivateValue<V> = true extends V ? [value?: V] : [value: V]

/** A feature `deactivate` accepts: one whose value can be false. */
export type Deactivatable<V> = false extends V ? unknown : { readonly 'deactivate() needs a feature whose value can be false': never }

/** A feature checked without a scope: one that takes none, or one decided for the signed-in user. */
export type UnscopedFeature<V = unknown> = Feature<string, GlobalScope, V> | Feature<string, AuthUser, V>

/** A feature's value checked without a scope: false for a guest when the feature is decided for the user. */
export type UnscopedValue<F> = F extends Feature<string, infer S, infer V> ? ([S] extends [GlobalScope] ? V : V | false) : never

/** The values `values([a, b])` gives, by feature name. */
export type FeatureValues<F extends readonly AnyFeature[]> = { readonly [K in F[number] as K['name']]: FeatureValueOf<K> }

/** The checks and changes for one scope: `feature.for(team)`. */
export interface ScopedFeatures<S> {
    /** Whether the feature is active for the scope: its value is anything but false. */
    active(feature: Feature<string, S, unknown>): Promise<boolean>
    inactive(feature: Feature<string, S, unknown>): Promise<boolean>
    /** The feature's value for the scope: `'blue'`, or true. */
    value<V>(feature: Feature<string, S, V>): Promise<V>
    /** Several features' values by name, read from the store at once: `{ 'new-dashboard': true, 'checkout-button': 'blue' }`. */
    values<const F extends readonly Feature<string, S, unknown>[]>(features: F): Promise<FeatureValues<F>>
    /** Stores the feature's value for the scope: true, or the value given. */
    activate<V>(feature: Feature<string, S, V>, ...value: ActivateValue<NoInfer<V>>): Promise<void>
    /** Stores false for the scope. */
    deactivate<V>(feature: Feature<string, S, V> & Deactivatable<V>): Promise<void>
    /** Removes the scope's stored value, so the next check runs the feature's function again. */
    forget(feature: Feature<string, S, unknown>): Promise<void>
}

/** Checks and changes features: `await feature.active(newDashboard)`, `await feature.for(team).value(billing)`. */
export interface Features {
    /** Whether the feature is active for the signed-in user (false for a guest), or for the application. */
    active(feature: UnscopedFeature): Promise<boolean>
    inactive(feature: UnscopedFeature): Promise<boolean>
    /** The feature's value for the signed-in user (false for a guest), or for the application. */
    value<V>(feature: Feature<string, GlobalScope, V>): Promise<V>
    value<V>(feature: Feature<string, AuthUser, V>): Promise<V | false>
    /** Several features' values by name, read from the store at once: for the pages, `{ features: await feature.values([…]) }`. */
    values<const F extends readonly UnscopedFeature[]>(features: F): Promise<{ readonly [K in F[number] as K['name']]: UnscopedValue<K> }>
    /** Stores the feature's value for the signed-in user, or for the application: true, or the value given. */
    activate<V>(feature: UnscopedFeature<V>, ...value: ActivateValue<NoInfer<V>>): Promise<void>
    deactivate<V>(feature: UnscopedFeature<V> & Deactivatable<V>): Promise<void>
    forget(feature: UnscopedFeature): Promise<void>
    /** The checks and changes for another scope: a team, a user who is not signed in, a string such as a tenant's id. */
    for<S>(scope: S): ScopedFeatures<S>
    /** Replaces the stored value of every scope that has one. Scopes not yet checked still run the function. */
    activateForEveryone<V>(feature: Feature<string, never, V>, ...value: ActivateValue<NoInfer<V>>): Promise<void>
    deactivateForEveryone<V>(feature: Feature<string, never, V> & Deactivatable<V>): Promise<void>
    /** Removes the stored values of these features, or of every feature; resolves to how many values were removed. */
    purge(features?: readonly (AnyFeature | string)[]): Promise<number>
    /** In tests: these features have these values, or the value a function gives for each scope: `feature.fake({ 'new-dashboard': true })`. */
    fake(values: Readonly<Record<string, unknown>>): void
    /** Makes the `database` store's table, in a migration: `await feature.createTable()`. */
    createTable(): Promise<void>
}

function checkFeature(value: unknown, helper: string): AnyFeature {
    if (!isFeature(value)) {
        throw new MimarError(
            'E_INVALID_FEATURE',
            `${helper} takes a feature made by defineFeature(): ${helper.replace('()', '(newDashboard)')}.`,
        )
    }
    return value
}

const isActive = (value: unknown) => value !== false

function scoped<S>(scope: S): ScopedFeatures<S> {
    const value = async (feature: unknown, helper: string) => manager(helper).value(checkFeature(feature, helper), scope)
    return Object.freeze({
        active: async (feature: unknown) => isActive(await value(feature, 'feature.for().active()')),
        inactive: async (feature: unknown) => !isActive(await value(feature, 'feature.for().inactive()')),
        value: (feature: unknown) => value(feature, 'feature.for().value()'),
        values: async (features: readonly unknown[]) => {
            const checked = features.map((feature) => checkFeature(feature, 'feature.for().values()'))
            const values = await manager('feature.for().values()').values(checked.map((feature) => ({ feature, scope })))
            return Object.fromEntries(checked.map((feature, index) => [feature.name, values[index]]))
        },
        activate: async (feature: unknown, ...rest: unknown[]) =>
            manager('feature.for().activate()').set(
                checkFeature(feature, 'feature.for().activate()'),
                scope,
                rest.length === 0 ? true : rest[0],
                'feature.for().activate()',
            ),
        deactivate: async (feature: unknown) =>
            manager('feature.for().deactivate()').set(
                checkFeature(feature, 'feature.for().deactivate()'),
                scope,
                false,
                'feature.for().deactivate()',
            ),
        forget: async (feature: unknown) =>
            manager('feature.for().forget()').forget(checkFeature(feature, 'feature.for().forget()'), scope, 'feature.for().forget()'),
    }) as unknown as ScopedFeatures<S>
}

/** The value of a feature for the implicit scope: the application, or the signed-in user. */
async function unscopedValue(feature: unknown, helper: string) {
    const features = manager(helper)
    const checked = checkFeature(feature, helper)
    return features.value(checked, features.implicitScope(checked))
}

export const feature: Features = Object.freeze({
    active: async (flag: unknown) => isActive(await unscopedValue(flag, 'feature.active()')),
    inactive: async (flag: unknown) => !isActive(await unscopedValue(flag, 'feature.inactive()')),
    value: (flag: unknown) => unscopedValue(flag, 'feature.value()'),
    values: async (flags: readonly unknown[]) => {
        const features = manager('feature.values()')
        const checked = flags.map((flag) => checkFeature(flag, 'feature.values()'))
        const values = await features.values(checked.map((flag) => ({ feature: flag, scope: features.implicitScope(flag) })))
        return Object.fromEntries(checked.map((flag, index) => [flag.name, values[index]]))
    },
    activate: async (flag: unknown, ...rest: unknown[]) => {
        const features = manager('feature.activate()')
        const checked = checkFeature(flag, 'feature.activate()')
        await features.set(checked, features.implicitScope(checked), rest.length === 0 ? true : rest[0], 'feature.activate()')
    },
    deactivate: async (flag: unknown) => {
        const features = manager('feature.deactivate()')
        const checked = checkFeature(flag, 'feature.deactivate()')
        await features.set(checked, features.implicitScope(checked), false, 'feature.deactivate()')
    },
    forget: async (flag: unknown) => {
        const features = manager('feature.forget()')
        const checked = checkFeature(flag, 'feature.forget()')
        await features.forget(checked, features.implicitScope(checked), 'feature.forget()')
    },
    for: <S>(scope: S): ScopedFeatures<S> => scoped(scope),
    activateForEveryone: async (flag: unknown, ...rest: unknown[]) =>
        manager('feature.activateForEveryone()').setForAllScopes(
            checkFeature(flag, 'feature.activateForEveryone()'),
            rest.length === 0 ? true : rest[0],
        ),
    deactivateForEveryone: async (flag: unknown) =>
        manager('feature.deactivateForEveryone()').setForAllScopes(checkFeature(flag, 'feature.deactivateForEveryone()'), false),
    purge: async (flags?: readonly (AnyFeature | string)[]) => {
        if (flags !== undefined && (!Array.isArray(flags) || !flags.every((flag) => typeof flag === 'string' || isFeature(flag)))) {
            throw new MimarError(
                'E_INVALID_FEATURE',
                "feature.purge() takes features or their names: feature.purge([newDashboard, 'old-banner']).",
            )
        }
        return manager('feature.purge()').purge(
            flags === undefined ? {} : { only: flags.map((flag) => (typeof flag === 'string' ? flag : flag.name)) },
        )
    },
    fake: (values: Readonly<Record<string, unknown>>) => manager('feature.fake()').fake(values),
    createTable: async () => createFeatureTable(),
}) as unknown as Features

/** Draws a lottery: true `chances` times in `outOf`. In tests, `lottery.alwaysWin()` and the rest decide the draws. */
export interface Lottery {
    (chances: number, outOf: number): boolean
    /** Every draw wins, in this application, until `reset()`. */
    alwaysWin(): void
    /** Every draw loses, in this application, until `reset()`. */
    alwaysLose(): void
    /** The next draws give these results, in order: `lottery.fix([true, false])`. */
    fix(results: readonly boolean[]): void
    /** Draws are at random again. */
    reset(): void
}

/** `lottery(1, 100)`: true once in a hundred draws. A feature's function calls it once per scope, and the result is stored. */
export const lottery: Lottery = Object.freeze(
    Object.assign(
        (chances: number, outOf: number): boolean => {
            const app = currentScope()?.app
            return app === undefined ? drawOutside(chances, outOf) : app.resolve(FeatureManager).draw(chances, outOf)
        },
        {
            alwaysWin: () => manager('lottery.alwaysWin()').always(true),
            alwaysLose: () => manager('lottery.alwaysLose()').always(false),
            fix: (results: readonly boolean[]) => manager('lottery.fix()').fix(results),
            reset: () => manager('lottery.reset()').always(null),
        },
    ),
)

/** Where `requireFeature` finds the scope of a feature that is not the user's: `{ for: (request) => team }`. */
export interface RequireFeatureOptions<S> {
    /** The request's route parameters are open to it: `(request) => Team.findOrFail(request.param('team'))`. */
    readonly for: (request: HttpRequest<Record<string, string>>) => S | Promise<S>
}

/** `requireFeature(newDashboard)`: answers 400 Bad Request unless the feature is active for the signed-in user. */
export type RequireFeature = {
    (feature: UnscopedFeature): Middleware
    <S>(feature: Feature<string, S, unknown>, options: RequireFeatureOptions<S>): Middleware
} & MiddlewareFactory<never[]>

/**
 * Guards a route with a feature: `route.get('/dashboard/next', next.show).middleware(requireFeature(newDashboard))`.
 * The request is answered with 400 Bad Request when the feature is inactive for the signed-in user (or a guest), or
 * for the application. For another scope, say where it comes from: `requireFeature(teamBilling, { for: (request) => … })`.
 */
export const requireFeature = defineMiddleware((flag: AnyFeature, options?: RequireFeatureOptions<unknown>): Middleware => {
    const checked = checkFeature(flag, 'requireFeature()')
    if (options !== undefined && (typeof options !== 'object' || options === null || typeof options.for !== 'function')) {
        throw new MimarError('E_INVALID_FEATURE', 'requireFeature() takes the scope as { for: (request) => scope }.')
    }
    return async (request, next) => {
        const features = manager('requireFeature()')
        const scope = options === undefined ? features.implicitScope(checked) : await options.for(request)
        if (!isActive(await features.value(checked, scope))) abort(400)
        return next(request)
    }
}, 'requireFeature') as unknown as RequireFeature
