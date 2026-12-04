import { DatabaseConnection } from '../db/index.ts';
/** Whether a connection failed because its database does not exist (PostgreSQL 3D000, MySQL 1049). */
export declare function isMissingDatabase(error: unknown): boolean;
/** Creates the connection's database, connecting to the server without it (PostgreSQL: through `postgres`). */
export declare function createDatabase(connection: DatabaseConnection): Promise<void>;
