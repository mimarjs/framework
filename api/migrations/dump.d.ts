import { type DatabaseConnection } from '../db/index.ts';
import { type EnvValues } from '../env/index.ts';
import { MimarError } from '../errors/index.ts';
/** A program the dump needs is not on PATH. */
export declare class MissingToolError extends MimarError {
    constructor(tools: readonly string[], purpose: string, install: string);
}
/** A program the dump ran exited with an error. */
export declare class ToolFailedError extends MimarError {
    constructor(tool: string, code: number | null, stderr: string);
}
/** The first of `names` found on PATH, as an absolute path, or null. */
export declare function findExecutable(names: readonly string[], environment?: EnvValues): string | null;
/** The statements of a SQLite dump. A trigger's body holds statements of its own, ended by `end`. */
export declare function sqliteStatements(text: string): string[];
export interface DumpOptions {
    /** The migrations table, whose rows the dump carries. Default `migrations`. */
    readonly table?: string;
    /** The environment the tools run with (PATH, and the variables they read). Default: this process's. */
    readonly environment?: EnvValues;
    readonly signal?: AbortSignal;
}
/** Writes the connection's schema, and the rows of its migrations table, to `file`. */
export declare function dumpSchema(connection: DatabaseConnection, file: string, options?: DumpOptions): Promise<void>;
/** Runs a schema dump's statements on the connection's database. */
export declare function loadSchema(connection: DatabaseConnection, file: string, options?: DumpOptions): Promise<void>;
