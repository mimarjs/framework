import { type ConformanceDatabase } from './harness.ts';
/** Runs the relationships conformance suite: `testRelationships('postgres', { connection: { url } })`. */
export declare function testRelationships(name: string, options: ConformanceDatabase): void;
