import type { JsonValue } from '../support/index.ts';
declare const globalBrand: unique symbol;
/** What a feature's function returns: JSON data. Every value but `false` is active. */
export type FeatureValue = JsonValue;
/** The scope of a feature whose function takes no argument: the application as a whole. Type only. */
export interface GlobalScope {
    readonly [globalBrand]: true;
}
/** How a feature is decided, besides its function. */
export interface FeatureOptions {
    /**
     * Decides the feature for guests too: the function receives null when nobody is signed in, and every guest shares
     * one stored value. Without it, the feature is inactive for guests and the function does not run. The function's
     * parameter must accept null: `(user: User | null) => …`.
     */
    readonly guests?: boolean;
}
/** A feature, as `defineFeature` returns it: its name, its scope's type `S` and its value's type `V`. */
export interface Feature<N extends string, S, V> {
    readonly name: N;
    /** Decides the value for a scope that has none stored. */
    readonly resolve: (scope: S) => V | Promise<V>;
    /** Whether the function takes no scope, so the feature has one value for the whole application. */
    readonly global: boolean;
    readonly guests: boolean;
    /** Type only: what it is checked for and what it gives; never set. */
    readonly types?: {
        readonly scope: (scope: S) => void;
        readonly value: V;
    };
}
export type AnyFeature = Feature<string, any, any>;
/** The type of a feature's value: `FeatureValueOf<typeof checkoutButton>` is `'blue' | 'green'`. */
export type FeatureValueOf<F> = F extends Feature<string, infer _S, infer V> ? V : never;
/** The value a function gives: always true or always false is a switch, `boolean`, so it can be turned either way. */
export type DecidedValue<V> = [V] extends [boolean] ? boolean : V;
/**
 * Defines a feature flag. Features live in app/features/:
 * `export const newDashboard = defineFeature('new-dashboard', (user: User) => user.isStaff() || lottery(1, 100))`.
 * A function that takes no argument decides the feature once for the whole application.
 */
export declare function defineFeature<const N extends string, V extends FeatureValue>(name: N, resolve: () => V | Promise<V>): Feature<N, GlobalScope, DecidedValue<V>>;
export declare function defineFeature<const N extends string, S, V extends FeatureValue>(name: N, resolve: (scope: S) => V | Promise<V>, options?: FeatureOptions & (null extends S ? unknown : {
    readonly guests?: false;
})): Feature<N, S, DecidedValue<V>>;
export declare function isFeature(value: unknown): value is AnyFeature;
export {};
