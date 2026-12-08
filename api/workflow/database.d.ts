import type { DatabaseConnection } from '../db/index.ts';
import type { Blueprint } from '../schema/index.ts';
import { type Claim, type Created, type Delivery, type Entry, type NewRun, type Outcome, type Released, type RunAttributes, type RunFilter, type RunRecord, type Waited, type WorkflowStore } from './store.ts';
/** The tables of the `database` store. */
export declare const workflowTables: Readonly<{
    runs: "workflow_runs";
    steps: "workflow_steps";
    attributes: "workflow_attributes";
    waits: "workflow_waits";
    resumes: "workflow_resumes";
}>;
/** The columns of `workflow_runs`. */
export declare function workflowRunColumns(table: Blueprint): void;
/** The columns of `workflow_steps`: a run's journal, one row per kind and name. */
export declare function workflowStepColumns(table: Blueprint): void;
/** The columns of `workflow_attributes`: a run's labels, each value as JSON text. */
export declare function workflowAttributeColumns(table: Blueprint): void;
/** The columns of `workflow_waits`: the token each unfinished run owns, and the number of the value it waits for now. */
export declare function workflowWaitColumns(table: Blueprint): void;
/** The columns of `workflow_resumes`: the values resumed for a run's tokens, numbered from 1 per token. */
export declare function workflowResumeColumns(table: Blueprint): void;
/**
 * Makes the tables of the `database` store on DB_WORKFLOW_CONNECTION, or on the migration's connection when that is
 * unset. Call it in a migration: `await workflow.createTables()`.
 */
export declare function createWorkflowTables(): Promise<void>;
export interface DatabaseWorkflowStoreOptions {
    /** The connection to use, looked up on every call. */
    readonly connection: () => DatabaseConnection;
}
export declare class DatabaseWorkflowStore implements WorkflowStore {
    #private;
    constructor(options: DatabaseWorkflowStoreOptions);
    create(run: NewRun): Promise<Created>;
    claim(id: string, lease: number): Promise<Claim>;
    record(id: string, lease: string, entry: Entry): Promise<boolean>;
    wait(id: string, lease: string, token: string, number: number): Promise<Waited>;
    stopWaiting(id: string, lease: string, token: string): Promise<boolean>;
    resume(token: string, value: string, now: Temporal.Instant, run?: string): Promise<Delivery>;
    waiting(token: string): Promise<string | null>;
    setAttributes(id: string, lease: string, attributes: RunAttributes): Promise<boolean>;
    renew(id: string, lease: string, duration: number): Promise<boolean>;
    release(id: string, lease: string, outcome: Outcome, now: Temporal.Instant): Promise<Released>;
    find(id: string): Promise<RunRecord | null>;
    entries(id: string): Promise<readonly Entry[]>;
    list(filter?: RunFilter): Promise<readonly RunRecord[]>;
    cancel(id: string, reason: string | null, now: Temporal.Instant): Promise<boolean>;
    retry(id: string, now: Temporal.Instant): Promise<boolean>;
    overdue(now: Temporal.Instant): Promise<readonly RunRecord[]>;
    prune(before: Temporal.Instant): Promise<number>;
}
