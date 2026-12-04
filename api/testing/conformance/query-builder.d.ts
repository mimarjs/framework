import type { DatabaseConformanceOptions } from './database.ts';
/** Runs the grammar conformance suite on one database: `testQueryBuilder('pgsql', { connection: { url } })`. */
export declare function testQueryBuilder(name: string, options: DatabaseConformanceOptions): void;
