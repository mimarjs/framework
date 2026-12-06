import type { AuthUser } from '../auth/index.ts';
import { type HttpRequest, type Middleware, type MiddlewareFactory } from '../http/index.ts';
import { type AnyFeature, type Feature, type FeatureValueOf, type GlobalScope } from './feature.ts';
/** What `activate` takes after the feature: the value, which may be left out (for `true`) when the feature can be true. */
export type ActivateValue<V> = true extends V ? [value?: V] : [value: V];
/** A feature `deactivate` accepts: one whose value can be false. */
export type Deactivatable<V> = false extends V ? unknown : {
    readonly 'deactivate() needs a feature whose value can be false': never;
};
/** A feature checked without a scope: one that takes none, or one decided for the signed-in user. */
export type UnscopedFeature<V = unknown> = Feature<string, GlobalScope, V> | Feature<string, AuthUser, V>;
/** A feature's value checked without a scope: false for a guest when the feature is decided for the user. */
export type UnscopedValue<F> = F extends Feature<string, infer S, infer V> ? ([S] extends [GlobalScope] ? V : V | false) : never;
/** The values `values([a, b])` gives, by feature name. */
export type FeatureValues<F extends readonly AnyFeature[]> = {
    readonly [K in F[number] as K['name']]: FeatureValueOf<K>;
};
/** The checks and changes for one scope: `feature.for(team)`. */
export interface ScopedFeatures<S> {
    /** Whether the feature is active for the scope: its value is anything but false. */
    active(feature: Feature<string, S, unknown>): Promise<boolean>;
    inactive(feature: Feature<string, S, unknown>): Promise<boolean>;
    /** The feature's value for the scope: `'blue'`, or true. */
    value<V>(feature: Feature<string, S, V>): Promise<V>;
    /** Several features' values by name, read from the store at once: `{ 'new-dashboard': true, 'checkout-button': 'blue' }`. */
    values<const F extends readonly Feature<string, S, unknown>[]>(features: F): Promise<FeatureValues<F>>;
    /** Stores the feature's value for the scope: true, or the value given. */
    activate<V>(feature: Feature<string, S, V>, ...value: ActivateValue<NoInfer<V>>): Promise<void>;
    /** Stores false for the scope. */
    deactivate<V>(feature: Feature<string, S, V> & Deactivatable<V>): Promise<void>;
    /** Removes the scope's stored value, so the next check runs the feature's function again. */
    forget(feature: Feature<string, S, unknown>): Promise<void>;
}
/** Checks and changes features: `await feature.active(newDashboard)`, `await feature.for(team).value(billing)`. */
export interface Features {
    /** Whether the feature is active for the signed-in user (false for a guest), or for the application. */
    active(feature: UnscopedFeature): Promise<boolean>;
    inactive(feature: UnscopedFeature): Promise<boolean>;
    /** The feature's value for the signed-in user (false for a guest), or for the application. */
    value<V>(feature: Feature<string, GlobalScope, V>): Promise<V>;
    value<V>(feature: Feature<string, AuthUser, V>): Promise<V | false>;
    /** Several features' values by name, read from the store at once: for the pages, `{ features: await feature.values([…]) }`. */
    values<const F extends readonly UnscopedFeature[]>(features: F): Promise<{
        readonly [K in F[number] as K['name']]: UnscopedValue<K>;
    }>;
    /** Stores the feature's value for the signed-in user, or for the application: true, or the value given. */
    activate<V>(feature: UnscopedFeature<V>, ...value: ActivateValue<NoInfer<V>>): Promise<void>;
    deactivate<V>(feature: UnscopedFeature<V> & Deactivatable<V>): Promise<void>;
    forget(feature: UnscopedFeature): Promise<void>;
    /** The checks and changes for another scope: a team, a user who is not signed in, a string such as a tenant's id. */
    for<S>(scope: S): ScopedFeatures<S>;
    /** Replaces the stored value of every scope that has one. Scopes not yet checked still run the function. */
    activateForEveryone<V>(feature: Feature<string, never, V>, ...value: ActivateValue<NoInfer<V>>): Promise<void>;
    deactivateForEveryone<V>(feature: Feature<string, never, V> & Deactivatable<V>): Promise<void>;
    /** Removes the stored values of these features, or of every feature; resolves to how many values were removed. */
    purge(features?: readonly (AnyFeature | string)[]): Promise<number>;
    /** In tests: these features have these values, or the value a function gives for each scope: `feature.fake({ 'new-dashboard': true })`. */
    fake(values: Readonly<Record<string, unknown>>): void;
    /** Makes the `database` store's table, in a migration: `await feature.createTable()`. */
    createTable(): Promise<void>;
}
export declare const feature: Features;
/** Draws a lottery: true `chances` times in `outOf`. In tests, `lottery.alwaysWin()` and the rest decide the draws. */
export interface Lottery {
    (chances: number, outOf: number): boolean;
    /** Every draw wins, in this application, until `reset()`. */
    alwaysWin(): void;
    /** Every draw loses, in this application, until `reset()`. */
    alwaysLose(): void;
    /** The next draws give these results, in order: `lottery.fix([true, false])`. */
    fix(results: readonly boolean[]): void;
    /** Draws are at random again. */
    reset(): void;
}
/** `lottery(1, 100)`: true once in a hundred draws. A feature's function calls it once per scope, and the result is stored. */
export declare const lottery: Lottery;
/** Where `requireFeature` finds the scope of a feature that is not the user's: `{ for: (request) => team }`. */
export interface RequireFeatureOptions<S> {
    /** The request's route parameters are open to it: `(request) => Team.findOrFail(request.param('team'))`. */
    readonly for: (request: HttpRequest<Record<string, string>>) => S | Promise<S>;
}
/** `requireFeature(newDashboard)`: answers 400 Bad Request unless the feature is active for the signed-in user. */
export type RequireFeature = {
    (feature: UnscopedFeature): Middleware;
    <S>(feature: Feature<string, S, unknown>, options: RequireFeatureOptions<S>): Middleware;
} & MiddlewareFactory<never[]>;
/**
 * Guards a route with a feature: `route.get('/dashboard/next', next.show).middleware(requireFeature(newDashboard))`.
 * The request is answered with 400 Bad Request when the feature is inactive for the signed-in user (or a guest), or
 * for the application. For another scope, say where it comes from: `requireFeature(teamBilling, { for: (request) => … })`.
 */
export declare const requireFeature: RequireFeature;
