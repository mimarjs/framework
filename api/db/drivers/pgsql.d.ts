import type { DatabaseFailure, Driver } from '../contract.ts';
export declare function classifyPgsql(error: unknown): DatabaseFailure;
/** The PostgreSQL driver. */
export declare function pgsqlDriver(): Driver;
