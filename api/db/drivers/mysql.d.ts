import type { DatabaseFailure, Driver } from '../contract.ts';
export declare function classifyMysql(error: unknown): DatabaseFailure;
/** The MySQL driver; `mysqlDriver('mariadb')` for MariaDB. */
export declare function mysqlDriver(name?: 'mysql' | 'mariadb'): Driver;
