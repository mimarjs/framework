import type { FeatureStore } from '../../feature/index.ts';
export interface FeatureConformanceOptions {
    /** Runs each test's work where the store can reach what it needs, such as inside an application's scope. */
    scope?: <T>(work: () => Promise<T>) => Promise<T>;
}
/** Runs the feature store conformance suite: `testFeatureStore('redis', () => new RedisFeatureStore(…))`. */
export declare function testFeatureStore(name: string, factory: () => FeatureStore | Promise<FeatureStore>, options?: FeatureConformanceOptions): void;
