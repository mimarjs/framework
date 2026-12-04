import { type ConformanceDatabase } from './harness.ts';
/** Runs the factories conformance suite: `testFactories('postgres', { connection: { url } })`. */
export declare function testFactories(name: string, options: ConformanceDatabase): void;
