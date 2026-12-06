import diagnostics from 'node:diagnostics_channel';
import type { WorkflowConfig } from '../config/index.ts';
import type { Encrypter } from '../crypt/index.ts';
import type { DatabaseConnection } from '../db/index.ts';
import { type JobContext, type QueueManager } from '../queue/index.ts';
import { type ScopeApplication } from '../scope/index.ts';
import { type Clock, type Frozen } from '../support/index.ts';
import { type EntryStatus, type RunAttributes, type RunStatus, type WorkflowStore, type WorkflowStoreFactory } from './store.ts';
import { type AnyWorkflow, type StartOptions, type Started, WorkflowStarter } from './workflow.ts';
/** What `mimar:workflow.advance` publishes for each advance. */
export interface WorkflowAdvanceEvent {
    readonly run: string;
    readonly workflow: string;
    /** How the advance ended, set before the trace ends. `lost`: its lease ran out or the run was cancelled meanwhile. */
    outcome?: 'waiting' | 'completed' | 'failed' | 'lost';
}
/** Traces every advance of a run: subscribe with `diagnostics.tracingChannel('mimar:workflow.advance')`. */
export declare const workflowAdvanceChannel: diagnostics.TracingChannel<WorkflowAdvanceEvent, WorkflowAdvanceEvent>;
/** The payload of an advance: the run, and the time it was queued for (epoch milliseconds), or null for at once. */
export interface AdvancePayload {
    readonly run: string;
    readonly at?: number | null;
}
/** The job that advances a run once. Queued by `start`, and by each advance for the run's next wake time. */
export declare const advanceJob: import("../queue/job.ts").JobDefinition<AdvancePayload>;
/** A step of a run, as `workflow.find()` gives it. */
export interface StepRecord {
    readonly name: string;
    readonly status: EntryStatus;
    readonly tries: number;
    readonly output: unknown;
    readonly error: string | null;
    /** When a step that failed is tried again. */
    readonly wakeAt: Temporal.Instant | null;
    readonly startedAt: Temporal.Instant;
    readonly finishedAt: Temporal.Instant | null;
}
/** A run, as `workflow.find()` gives it. */
export interface RunInfo {
    readonly id: string;
    readonly name: string;
    readonly status: RunStatus;
    readonly input: unknown;
    readonly output: unknown;
    readonly error: string | null;
    readonly attributes: RunAttributes;
    readonly attempt: number;
    /** When the run next has something to do. */
    readonly wakeAt: Temporal.Instant | null;
    readonly startedAt: Temporal.Instant;
    readonly finishedAt: Temporal.Instant | null;
    readonly steps: readonly StepRecord[];
}
export interface WorkflowManagerOptions {
    readonly config: Frozen<WorkflowConfig>;
    readonly app: ScopeApplication;
    readonly clock: Clock;
    /** Stores registered with `app.workflow().extend()`, by name. */
    readonly drivers?: ReadonlyMap<string, WorkflowStoreFactory>;
    /** The `database` store's connection by name, or the default connection for null. */
    readonly database?: (name: string | null) => DatabaseConnection;
    /** Encrypts the hidden context values a run keeps. */
    readonly encrypter: () => Encrypter;
    readonly queue: () => QueueManager;
}
/** The application's workflows and the store of their runs. */
export declare class WorkflowManager extends WorkflowStarter {
    #private;
    static readonly builtInStores: readonly string[];
    readonly config: Frozen<WorkflowConfig>;
    constructor(options: WorkflowManagerOptions);
    /** Whether `name` is a store this manager can build. */
    static knows(name: string, drivers: ReadonlyMap<string, unknown>): boolean;
    /** The store of this name, built once: WORKFLOW_STORE when no name is given. */
    store(name?: string): WorkflowStore;
    /** Registers a workflow discovery found. Returns the workflow already registered under its name, when that is another. */
    register(workflow: AnyWorkflow): AnyWorkflow | null;
    /** The workflow named `name`, or undefined. */
    workflow(name: string): AnyWorkflow | undefined;
    /** Every registered workflow. */
    workflows(): AnyWorkflow[];
    start(workflow: AnyWorkflow, input: unknown, options: StartOptions): Promise<Started>;
    /** Advances a run once: the `workflow:advance` job. `wokeFor` is the time the advance was queued for, or null. */
    advance(id: string, job: Pick<JobContext, 'signal'>, wokeFor?: Temporal.Instant | null): Promise<void>;
    /** The run with this id, with its steps, or null. */
    find(id: string): Promise<RunInfo | null>;
}
