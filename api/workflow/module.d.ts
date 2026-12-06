import { type RunInfo } from './manager.ts';
export declare const workflow: Readonly<{
    /**
     * Makes the tables of the `database` store (`workflow_runs`, `workflow_steps`, `workflow_attributes`) on
     * DB_WORKFLOW_CONNECTION, or on the migration's connection. Call it in a migration.
     */
    createTables: () => Promise<void>;
    /** The run with this id, with its steps, or null. */
    find: (id: string) => Promise<RunInfo | null>;
}>;
