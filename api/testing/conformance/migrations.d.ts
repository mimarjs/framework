import { type ConformanceDatabase } from './harness.ts';
/** Runs the migrator conformance suite: `testMigrator('postgres', { connection: { url } })`. */
export declare function testMigrator(name: string, options: ConformanceDatabase): void;
