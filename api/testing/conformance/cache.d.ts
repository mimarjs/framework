import { type CacheStoreFactory } from '../../cache/index.ts';
import type { CacheConfig } from '../../config/index.ts';
export interface CacheConformanceOptions {
    /**
     * Whose clock decides when entries and locks expire. 'application' (the default): the clock in the store's context,
     * which the suite moves. 'server': the store's own, as Redis does; the suite then waits for real, with short durations.
     */
    clock?: 'application' | 'server';
    /**
     * Whether two stores the factory makes share their entries and locks, as the stores of two processes on one
     * database or Redis do. True by default; false for a store kept in memory.
     */
    shared?: boolean;
    /**
     * Runs each test inside a unit of work of an application, for a store that needs one (the database store:
     * `{ scope: (work) => app.scope(work) }`).
     */
    scope?: (work: () => Promise<void>) => Promise<void>;
    /** Changes the configuration the store's context holds: the table of the database store. */
    config?: Partial<CacheConfig>;
}
/** Runs the cache store conformance suite: `testCacheStore('dynamo', (context) => new DynamoCacheStore(…))`. */
export declare function testCacheStore(name: string, factory: CacheStoreFactory, options?: CacheConformanceOptions): void;
