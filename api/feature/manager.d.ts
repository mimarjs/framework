import type { FeatureConfig } from '../config/index.ts';
import type { DatabaseConnection } from '../db/index.ts';
import { MimarError } from '../errors/index.ts';
import { type Clock, type Frozen } from '../support/index.ts';
import type { AnyFeature, FeatureValue } from './feature.ts';
import { type FeatureKey, type FeaturePurge, type FeatureStore, type FeatureStoreFactory } from './store.ts';
/** The scope a feature that takes no argument is decided for. */
export declare const globalScope: unique symbol;
/** A store name that is neither built in nor registered. */
export declare class UnknownFeatureStoreError extends MimarError {
    constructor(name: string, known: readonly string[]);
}
/** A value a feature cannot hold. */
export declare class FeatureValueError extends MimarError {
    constructor(feature: string, value: unknown, decided: boolean);
}
export interface FeatureManagerOptions {
    readonly config: Frozen<FeatureConfig>;
    readonly clock: Clock;
    readonly drivers?: ReadonlyMap<string, FeatureStoreFactory>;
    /** The `database` store's connection by name, or the default connection for null. */
    readonly database?: (name: string | null) => DatabaseConnection;
}
/** The features of an application, the stores they are kept in, the fake and the lottery. */
export declare class FeatureManager {
    #private;
    static readonly builtInStores: readonly string[];
    readonly config: Frozen<FeatureConfig>;
    constructor(options: FeatureManagerOptions);
    /** Whether `name` is a store this manager can build. */
    static knows(name: string, drivers: ReadonlyMap<string, unknown>): boolean;
    /** The store of this name, built once: FEATURE_STORE when no name is given. */
    store(name?: string): FeatureStore;
    /** Records a feature the application defines (found in app/features/ or added with `app.add()`). */
    define(feature: AnyFeature): void;
    /** The features the application defines, by name. */
    defined(): readonly AnyFeature[];
    /** The scope an unscoped check uses: the application for a feature that takes no argument, else the signed-in user. */
    implicitScope(feature: AnyFeature): unknown;
    /** The stored key of `scope` for `feature`; null when the feature has no value for it (a guest). */
    key(feature: AnyFeature, scope: unknown): string | null;
    /** The value of `feature` for `scope`: faked, remembered, stored, or decided by its function and stored. */
    value(feature: AnyFeature, scope: unknown): Promise<FeatureValue>;
    /** The values of several features, each for its scope, reading the store once for all that are not remembered. */
    values(checks: readonly {
        readonly feature: AnyFeature;
        readonly scope: unknown;
    }[]): Promise<FeatureValue[]>;
    /** Stores `value` for `scope`, replacing what was there. */
    set(feature: AnyFeature, scope: unknown, value: unknown, helper: string): Promise<void>;
    /** Removes the stored value for `scope`, so the next check decides it again. */
    forget(feature: AnyFeature, scope: unknown, helper: string): Promise<void>;
    /** Replaces the stored value of every scope that has one. */
    setForAllScopes(feature: AnyFeature, value: unknown): Promise<void>;
    /** Removes the stored values of the features `purge` selects. */
    purge(purge: FeaturePurge): Promise<number>;
    /** In tests: these features have these values for every scope, or the value a function gives for each scope. */
    fake(values: Readonly<Record<string, unknown>>): void;
    /** One draw of a lottery with `chances` in `outOf`: fixed results first, then always or at random. */
    draw(chances: number, outOf: number): boolean;
    /** In tests: every draw wins (true), loses (false), or is random again (null). Clears fixed results. */
    always(result: boolean | null): void;
    /** In tests: the next draws give these results, in order; then draws are as before. */
    fix(results: readonly boolean[]): void;
}
/** The key a scope's values are stored under: `users|42` for a model's row, the string or number itself otherwise. */
export declare function scopeKey(scope: unknown): string;
/** A lottery draw outside an application: always at random. */
export declare function drawOutside(chances: number, outOf: number): boolean;
export type { FeatureKey };
