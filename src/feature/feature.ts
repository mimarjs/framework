// Feature flags: `defineFeature('new-dashboard', (user: User) => user.isStaff() || lottery(1, 100))` names a flag and
// the function that decides it. The function runs once for each scope (a user, a team, or the application as a whole
// when it takes no argument) and its result is stored, so the scope keeps the same answer on every later check.
import { MimarError } from '../errors/index.ts'
import type { JsonValue } from '../support/index.ts'

const featureBrand = Symbol.for('mimar.feature')
const globalBrand = Symbol.for('mimar.feature.global')

/** What a feature's function returns: JSON data. Every value but `false` is active. */
export type FeatureValue = JsonValue

/** The scope of a feature whose function takes no argument: the application as a whole. Type only. */
export interface GlobalScope {
    readonly [globalBrand]: true
}

/** How a feature is decided, besides its function. */
export interface FeatureOptions {
    /**
     * Decides the feature for guests too: the function receives null when nobody is signed in, and every guest shares
     * one stored value. Without it, the feature is inactive for guests and the function does not run. The function's
     * parameter must accept null: `(user: User | null) => …`.
     */
    readonly guests?: boolean
}

/** A feature, as `defineFeature` returns it: its name, its scope's type `S` and its value's type `V`. */
export interface Feature<N extends string, S, V> {
    readonly name: N
    /** Decides the value for a scope that has none stored. */
    readonly resolve: (scope: S) => V | Promise<V>
    /** Whether the function takes no scope, so the feature has one value for the whole application. */
    readonly global: boolean
    readonly guests: boolean
    /** Type only: what it is checked for and what it gives; never set. */
    readonly types?: { readonly scope: (scope: S) => void; readonly value: V }
}

// biome-ignore lint/suspicious/noExplicitAny: a feature of any scope and value
export type AnyFeature = Feature<string, any, any>

/** The type of a feature's value: `FeatureValueOf<typeof checkoutButton>` is `'blue' | 'green'`. */
export type FeatureValueOf<F> = F extends Feature<string, infer _S, infer V> ? V : never

/** The value a function gives: always true or always false is a switch, `boolean`, so it can be turned either way. */
export type DecidedValue<V> = [V] extends [boolean] ? boolean : V

class FeatureImpl<N extends string, S, V> implements Feature<N, S, V> {
    readonly [featureBrand] = true
    readonly name: N
    readonly resolve: (scope: S) => V | Promise<V>
    readonly global: boolean
    readonly guests: boolean

    constructor(name: N, resolve: (scope: S) => V | Promise<V>, global: boolean, guests: boolean) {
        this.name = name
        this.resolve = resolve
        this.global = global
        this.guests = guests
        Object.freeze(this)
    }
}

function invalid(message: string): never {
    throw new MimarError('E_INVALID_FEATURE', `defineFeature(): ${message}`)
}

/**
 * Defines a feature flag. Features live in app/features/:
 * `export const newDashboard = defineFeature('new-dashboard', (user: User) => user.isStaff() || lottery(1, 100))`.
 * A function that takes no argument decides the feature once for the whole application.
 */
export function defineFeature<const N extends string, V extends FeatureValue>(
    name: N,
    resolve: () => V | Promise<V>,
): Feature<N, GlobalScope, DecidedValue<V>>
export function defineFeature<const N extends string, S, V extends FeatureValue>(
    name: N,
    resolve: (scope: S) => V | Promise<V>,
    options?: FeatureOptions & (null extends S ? unknown : { readonly guests?: false }),
): Feature<N, S, DecidedValue<V>>
export function defineFeature(name: string, resolve: (scope: unknown) => unknown, options: FeatureOptions = {}): AnyFeature {
    if (typeof name !== 'string' || name.trim() === '' || name !== name.trim() || name.length > 255) {
        invalid('the name is what the feature is stored under, such as "new-dashboard": text without spaces at either end.')
    }
    if (typeof resolve !== 'function') {
        invalid(`the feature "${name}" needs the function that decides it: defineFeature('${name}', (user: User) => user.isStaff()).`)
    }
    if (typeof options !== 'object' || options === null || (options.guests !== undefined && typeof options.guests !== 'boolean')) {
        invalid(`the options of "${name}" are { guests: true } or nothing.`)
    }
    const global = resolve.length === 0
    if (global && options.guests === true) {
        invalid(`"${name}" takes no scope, so it has one value for everyone, guests included. Remove guests: true.`)
    }
    return new FeatureImpl(name, resolve as (scope: unknown) => FeatureValue, global, options.guests === true)
}

export function isFeature(value: unknown): value is AnyFeature {
    return typeof value === 'object' && value !== null && (value as Record<symbol, unknown>)[featureBrand] === true
}
