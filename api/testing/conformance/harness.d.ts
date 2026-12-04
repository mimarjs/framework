import type { DatabaseConnectionConfig } from '../../config/index.ts';
import { type DatabaseConnection, DatabaseManager, type DriverFactory } from '../../db/index.ts';
import { FactoryRegistry, Faker } from '../../factory/index.ts';
import { TestClock } from '../../time/index.ts';
export interface ConformanceDatabase {
    /** Where the test database is: a URL or the separate fields. Every table in it may be dropped by the suite. */
    connection: DatabaseConnectionConfig;
    /** The driver under test, when it is not the built-in one for the connection's driver name. */
    driver?: DriverFactory;
}
export interface Harness {
    readonly basePath: string;
    readonly manager: DatabaseManager;
    readonly connection: DatabaseConnection;
    /** The units of work's clock: `now()` reads it. */
    readonly clock: TestClock;
    /** The units of work's fake generator; a suite replaces it to start a fresh run (`fake.unique`) or to seed it. */
    faker: Faker;
    /** The factories the units of work see as registered. */
    readonly factories: FactoryRegistry;
    /** Errors the units of work reported; the suites check it stays empty. */
    readonly reported: unknown[];
    /** A second manager on the same database, with pools of its own: another process, as far as locks go. */
    another(): DatabaseManager;
    /** Runs `work` as one unit of work of an application whose database manager is `manager` (default: the harness's). */
    unit<T>(work: () => Promise<T>, manager?: DatabaseManager): Promise<T>;
    close(): Promise<void>;
}
export declare function openHarness(options: ConformanceDatabase, prefix: string): Promise<Harness>;
