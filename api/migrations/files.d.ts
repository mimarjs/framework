import { MimarError } from '../errors/index.ts';
import { type Migration } from '../schema/index.ts';
/** `2026_12_10_093000_create_posts_table.ts`, or `.js` compiled in a package. */
export declare const migrationFileName: RegExp;
/** One migration file, found but not yet imported. */
export interface MigrationSource {
    /** The file name without `.ts` (or `.js`): what the migrations table records. */
    readonly name: string;
    /** The absolute path of the file. */
    readonly file: string;
    /** `database/migrations/…` for the application's own files, or the package directory it came from. */
    readonly where: string;
    /** Whether it is one of the application's own migrations (`schema:dump --prune` deletes only those). */
    readonly own: boolean;
    /** Imports the file and returns its migration. */
    load(): Promise<Migration>;
}
export declare class InvalidMigrationError extends MimarError {
    constructor(message: string);
}
/**
 * The migration files of one directory, and the problems with its contents. Files starting with a dot are ignored
 * (`.gitkeep`), and so are declarations and source maps; anything else that is not a migration file is a problem, so a
 * mistyped name never goes unnoticed.
 */
export declare function readMigrationDirectory(directory: string, options: {
    basePath: string;
    own: boolean;
}): {
    sources: MigrationSource[];
    problems: string[];
};
/** Every migration of the application and its packages, in the order they run; duplicate names are problems. */
export declare function collectMigrations(directories: readonly {
    directory: string;
    own: boolean;
}[], basePath: string): {
    sources: MigrationSource[];
    problems: string[];
};
