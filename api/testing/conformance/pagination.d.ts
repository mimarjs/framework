import { type ConformanceDatabase } from './harness.ts';
/** Runs the pagination conformance suite: `testPagination('postgres', { connection: { url } })`. */
export declare function testPagination(name: string, options: ConformanceDatabase): void;
