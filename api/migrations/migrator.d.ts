import { type DatabaseConnection } from '../db/index.ts';
import { MimarError } from '../errors/index.ts';
import type { Clock } from '../support/index.ts';
import type { MigrationSource } from './files.ts';
/** One row of the migrations table. */
export interface MigrationRecord {
    readonly name: string;
    readonly batch: number;
    readonly ranAt: Temporal.Instant | null;
}
/**
 * - `ran`: recorded in the migrations table.
 * - `pending`: not run yet.
 * - `out of order`: not run yet, and older than a migration that ran (merged from a branch after a later one ran).
 * - `missing`: recorded as run, but its file is gone. A migration the schema dump records is not missing: its file was
 *   pruned after the dump (`schema:dump --prune`).
 */
export type MigrationState = 'ran' | 'pending' | 'out of order' | 'missing';
export interface MigrationStatus {
    readonly name: string;
    readonly state: MigrationState;
    readonly batch: number | null;
    readonly ranAt: Temporal.Instant | null;
    /** Where the file is; null for a missing one. */
    readonly where: string | null;
}
/** What a run reports as it goes, for the console. */
export interface MigrationObserver {
    /** Another runner holds the lock: this one waits for it. */
    waiting?(): void;
    dumpLoading?(file: string): void;
    dumpLoaded?(file: string, durationMs: number): void;
    started?(name: string): void;
    finished?(name: string, durationMs: number): void;
}
export interface MigrateResult {
    /** The migrations that ran, in order. */
    readonly ran: readonly string[];
    /** Their batch number, or null when nothing ran. */
    readonly batch: number | null;
    /** The ones among them that were older than a migration that had already run. */
    readonly outOfOrder: readonly string[];
    /** The schema dump loaded first, if the database was empty and there was one. */
    readonly loadedDump: string | null;
}
/** A migration failed. The message says what the database is left with. */
export declare class MigrationFailedError extends MimarError {
    /** The name of the migration that failed. */
    readonly migration: string;
    /** Whether its changes were undone. */
    readonly rolledBack: boolean;
    /** The statements it ran before failing that stay applied (MySQL, or a migration without a transaction). */
    readonly statements: readonly string[];
    /** The migrations of this run that ran before it, and stay recorded. */
    readonly ran: readonly string[];
    constructor(details: {
        migration: string;
        where: string;
        cause: unknown;
        rolledBack: boolean;
        statements: readonly string[];
        ran: readonly string[];
        database: string;
    });
}
export interface MigratorOptions {
    /** The connection the migrations run on. Their `schema` and `db` calls use it. */
    readonly connection: DatabaseConnection;
    /** Every migration, in any order: the migrator sorts them by name. */
    readonly sources: readonly MigrationSource[];
    /** For the `ran_at` column. */
    readonly clock: Clock;
    /** The table that records which migrations ran. Default `migrations`. */
    readonly table?: string;
    /** A schema dump to load into an empty database before migrating (`database/schema/<connection>-schema.sql`). */
    readonly dump?: string;
}
export declare class Migrator {
    #private;
    readonly connection: DatabaseConnection;
    readonly table: string;
    constructor(options: MigratorOptions);
    get sources(): readonly MigrationSource[];
    /** Whether the migrations table exists. */
    repositoryExists(): Promise<boolean>;
    /** The rows of the migrations table, in the order they ran. */
    records(): Promise<MigrationRecord[]>;
    /** Every migration, run or not, and the recorded ones whose file is gone, in name order. */
    status(): Promise<MigrationStatus[]>;
    /** Runs the migrations that have not run, as one batch. */
    migrate(observer?: MigrationObserver): Promise<MigrateResult>;
    /** Drops every table and view, then runs every migration. For development databases. */
    fresh(observer?: MigrationObserver): Promise<MigrateResult>;
    /** Drops every table and view of the connection's database. */
    wipe(): Promise<void>;
}
