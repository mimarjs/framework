// `workflow`: the workflow helpers. `workflow.createTables()` makes the `database` store's tables in a migration;
// `workflow.find(id)` reads a run with its steps.
import { currentApplication } from '../scope/index.ts'
import { createWorkflowTables } from './database.ts'
import { type RunInfo, WorkflowManager } from './manager.ts'

function manager(helper: string): WorkflowManager {
    return currentApplication(helper).resolve(WorkflowManager)
}

export const workflow = Object.freeze({
    /**
     * Makes the tables of the `database` store (`workflow_runs`, `workflow_steps`, `workflow_attributes`) on
     * DB_WORKFLOW_CONNECTION, or on the migration's connection. Call it in a migration.
     */
    createTables: (): Promise<void> => createWorkflowTables(),
    /** The run with this id, with its steps, or null. */
    find: (id: string): Promise<RunInfo | null> => manager('workflow.find()').find(id),
})
