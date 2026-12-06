import type { FeatureValue } from './feature.ts';
/** One stored value's place: the feature's name and the scope's key, such as `users|42`. */
export interface FeatureKey {
    readonly feature: string;
    readonly scope: string;
}
/** Which stored features `purge` removes: those named in `only` (all when absent), but none named in `except`. */
export interface FeaturePurge {
    readonly only?: readonly string[];
    readonly except?: readonly string[];
}
/** Where feature values are kept. Values are JSON data and come back as they went in. */
export interface FeatureStore {
    /** The stored values of `keys`, in their order; undefined for a key that has none. */
    get(keys: readonly FeatureKey[]): Promise<readonly (FeatureValue | undefined)[]>;
    /**
     * Stores `value` unless the key already has one, in one atomic step, and resolves to the value the key holds
     * afterwards: `value`, or the one stored first. Two processes deciding the same scope at once agree on one value.
     */
    add(key: FeatureKey, value: FeatureValue): Promise<FeatureValue>;
    /** Stores `value`, replacing any. */
    set(key: FeatureKey, value: FeatureValue): Promise<void>;
    /** Replaces the value of every scope that has one stored for `feature`. Scopes without one keep none. */
    setForAllScopes(feature: string, value: FeatureValue): Promise<void>;
    /** Removes the key's value. */
    delete(key: FeatureKey): Promise<void>;
    /** Removes the stored values of the features `purge` selects; resolves to how many values were removed. */
    purge(purge: FeaturePurge): Promise<number>;
}
/** Builds a feature store: `app.feature().extend('redis', (context) => new RedisFeatureStore(…))`. */
export type FeatureStoreFactory = (context: {
    readonly name: string;
}) => FeatureStore;
/** Whether `purge` selects the feature `name`. */
export declare function purges(purge: FeaturePurge, name: string): boolean;
/** Keeps values in this process: lost when it stops. For tests, and applications without a database. */
export declare class MemoryFeatureStore implements FeatureStore {
    #private;
    get(keys: readonly FeatureKey[]): Promise<readonly (FeatureValue | undefined)[]>;
    add(key: FeatureKey, value: FeatureValue): Promise<FeatureValue>;
    set(key: FeatureKey, value: FeatureValue): Promise<void>;
    setForAllScopes(feature: string, value: FeatureValue): Promise<void>;
    delete(key: FeatureKey): Promise<void>;
    purge(purge: FeaturePurge): Promise<number>;
}
