// Feature stores keep each feature's value for each scope: `database` (the `features` table) and `memory`. A provider
// adds another with `app.feature().extend()`; it passes the feature store conformance suite.
import type { FeatureValue } from './feature.ts'

/** One stored value's place: the feature's name and the scope's key, such as `users|42`. */
export interface FeatureKey {
    readonly feature: string
    readonly scope: string
}

/** Which stored features `purge` removes: those named in `only` (all when absent), but none named in `except`. */
export interface FeaturePurge {
    readonly only?: readonly string[]
    readonly except?: readonly string[]
}

/** Where feature values are kept. Values are JSON data and come back as they went in. */
export interface FeatureStore {
    /** The stored values of `keys`, in their order; undefined for a key that has none. */
    get(keys: readonly FeatureKey[]): Promise<readonly (FeatureValue | undefined)[]>
    /**
     * Stores `value` unless the key already has one, in one atomic step, and resolves to the value the key holds
     * afterwards: `value`, or the one stored first. Two processes deciding the same scope at once agree on one value.
     */
    add(key: FeatureKey, value: FeatureValue): Promise<FeatureValue>
    /** Stores `value`, replacing any. */
    set(key: FeatureKey, value: FeatureValue): Promise<void>
    /** Replaces the value of every scope that has one stored for `feature`. Scopes without one keep none. */
    setForAllScopes(feature: string, value: FeatureValue): Promise<void>
    /** Removes the key's value. */
    delete(key: FeatureKey): Promise<void>
    /** Removes the stored values of the features `purge` selects; resolves to how many values were removed. */
    purge(purge: FeaturePurge): Promise<number>
}

/** Builds a feature store: `app.feature().extend('redis', (context) => new RedisFeatureStore(…))`. */
export type FeatureStoreFactory = (context: { readonly name: string }) => FeatureStore

/** Whether `purge` selects the feature `name`. */
export function purges(purge: FeaturePurge, name: string): boolean {
    return (purge.only === undefined || purge.only.includes(name)) && !(purge.except ?? []).includes(name)
}

/** Keeps values in this process: lost when it stops. For tests, and applications without a database. */
export class MemoryFeatureStore implements FeatureStore {
    readonly #features = new Map<string, Map<string, FeatureValue>>()

    async get(keys: readonly FeatureKey[]): Promise<readonly (FeatureValue | undefined)[]> {
        return keys.map((key) => {
            const value = this.#features.get(key.feature)?.get(key.scope)
            return value === undefined ? undefined : structuredClone(value)
        })
    }

    async add(key: FeatureKey, value: FeatureValue): Promise<FeatureValue> {
        const scopes = this.#scopes(key.feature)
        if (!scopes.has(key.scope)) scopes.set(key.scope, structuredClone(value))
        return structuredClone(scopes.get(key.scope)!)
    }

    async set(key: FeatureKey, value: FeatureValue): Promise<void> {
        this.#scopes(key.feature).set(key.scope, structuredClone(value))
    }

    async setForAllScopes(feature: string, value: FeatureValue): Promise<void> {
        const scopes = this.#features.get(feature)
        if (scopes === undefined) return
        for (const scope of scopes.keys()) scopes.set(scope, structuredClone(value))
    }

    async delete(key: FeatureKey): Promise<void> {
        this.#features.get(key.feature)?.delete(key.scope)
    }

    async purge(purge: FeaturePurge): Promise<number> {
        let removed = 0
        for (const [name, scopes] of this.#features) {
            if (!purges(purge, name)) continue
            removed += scopes.size
            this.#features.delete(name)
        }
        return removed
    }

    #scopes(feature: string): Map<string, FeatureValue> {
        let scopes = this.#features.get(feature)
        if (scopes === undefined) {
            scopes = new Map()
            this.#features.set(feature, scopes)
        }
        return scopes
    }
}
