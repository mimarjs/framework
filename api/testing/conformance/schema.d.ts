import { type ConformanceDatabase } from './harness.ts';
/** Runs the schema builder conformance suite: `testSchemaBuilder('postgres', { connection: { url } })`. */
export declare function testSchemaBuilder(name: string, options: ConformanceDatabase): void;
