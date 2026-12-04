import { type ConformanceDatabase } from './harness.ts';
/** Runs the model conformance suite: `testModels('postgres', { connection: { url } })`. */
export declare function testModels(name: string, options: ConformanceDatabase): void;
