import type { DatabaseConnectionConfig } from '../../config/index.ts';
import { type DriverFactory } from '../../db/index.ts';
export interface DatabaseConformanceOptions {
    /** Where the test database is: a URL or the separate fields. Its tables are created and dropped by the suite. */
    connection: DatabaseConnectionConfig;
    /** The driver under test, when it is not the built-in one for the connection's driver name. */
    driver?: DriverFactory;
}
/** Runs the conformance suite for a driver: `testDatabaseDriver('postgres', { connection: { url } })`. */
export declare function testDatabaseDriver(name: string, options: DatabaseConformanceOptions): void;
