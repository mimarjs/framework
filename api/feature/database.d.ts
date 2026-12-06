import type { DatabaseConnection } from '../db/index.ts';
import type { Blueprint } from '../schema/index.ts';
import type { Clock } from '../support/index.ts';
import type { FeatureValue } from './feature.ts';
import type { FeatureKey, FeaturePurge, FeatureStore } from './store.ts';
export interface DatabaseFeatureStoreOptions {
    /** The connection to use, looked up on every call. */
    readonly connection: () => DatabaseConnection;
    readonly table: string;
    readonly clock: Clock;
}
/** The columns of the `features` table. */
export declare function featureColumns(table: Blueprint): void;
/**
 * Makes the table of the `database` store (DB_FEATURE_TABLE, `features` by default) on DB_FEATURE_CONNECTION, or on
 * the migration's connection when that is unset. Call it in a migration: `await feature.createTable()`.
 */
export declare function createFeatureTable(): Promise<void>;
export declare class DatabaseFeatureStore implements FeatureStore {
    #private;
    constructor(options: DatabaseFeatureStoreOptions);
    get(keys: readonly FeatureKey[]): Promise<readonly (FeatureValue | undefined)[]>;
    add(key: FeatureKey, value: FeatureValue): Promise<FeatureValue>;
    set(key: FeatureKey, value: FeatureValue): Promise<void>;
    setForAllScopes(feature: string, value: FeatureValue): Promise<void>;
    delete(key: FeatureKey): Promise<void>;
    purge(purge: FeaturePurge): Promise<number>;
}
