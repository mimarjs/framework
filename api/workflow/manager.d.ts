import diagnostics from 'node:diagnostics_channel';
import type { WorkflowConfig } from '../config/index.ts';
import type { Encrypter } from '../crypt/index.ts';
import type { DatabaseConnection } from '../db/index.ts';
import { type JobContext, type QueueManager } from '../queue/index.ts';
import { type ScopeApplication } from '../scope/index.ts';
import { type Clock, type DurationInput, type Frozen } from '../support/index.ts';
import { WorkflowFake } from './fake.ts';
import { type EntryKind, type EntryStatus, type RunAttributes, type RunFilter, type RunStatus, type WorkflowStore, type WorkflowStoreFactory } from './store.ts';
import { type TokenLike } from './token.ts';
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
/** The path of the framework's route that signed resume and webhook URLs point at. */
export declare const resumePath = "/_workflow/resume";
/**
 * What `workflow.resume()` did: gave the value to the run that waits for it (and queued its advance), kept it for the
 * run that owns the token to read later, found no unfinished run that owns the token (and kept nothing), or waits for
 * the current database transaction to commit.
 */
export type Resumed = 'delivered' | 'buffered' | 'not-found' | 'pending';
/** A signed resume or webhook URL's limits. */
export interface ResumeUrlOptions {
    /** When the URL stops working: a duration from now, or a time. */
    readonly expires?: DurationInput | Temporal.Instant;
    /**
     * The id of the run the URL resumes: it answers 404 unless that run owns the token. Inside a workflow it is the run
     * the code belongs to; null makes a URL for whichever run owns the token when it is requested.
     */
    readonly run?: string | null;
}
/** A step, sleep, wait or child of a run, as `workflow.find()` gives it. */
export interface StepRecord {
    /** `step`, `sleep`, `wait` (a `run.waitFor()`), `inbox` (one read of an inbox) or `child` (a `run.child()`). */
    readonly kind: Extract<EntryKind, 'step' | 'sleep' | 'wait' | 'inbox' | 'child'>;
    /**
     * The step's or sleep's name, the wait's token, the inbox's token and the read's number (`votes.7 #2`), or the
     * child's name. A child's output is `{ run, workflow }`, with the child's `output` once it has completed.
     */
    readonly name: string;
    readonly status: EntryStatus;
    readonly tries: number;
    readonly output: unknown;
    readonly error: string | null;
    /** When a step that failed is tried again, a sleep ends, or a wait times out. */
    readonly wakeAt: Temporal.Instant | null;
    readonly startedAt: Temporal.Instant;
    readonly finishedAt: Temporal.Instant | null;
}
/** A run without its input, output and steps, as `workflow.list()` gives it. */
export interface RunSummary {
    readonly id: string;
    /** The workflow's name. */
    readonly name: string;
    readonly status: RunStatus;
    /** The error the run failed with, or the reason it was cancelled. */
    readonly error: string | null;
    readonly attributes: RunAttributes;
    /** How many times the run has been started, from 1: each retry adds one. */
    readonly attempt: number;
    /** When the run next has something to do. */
    readonly wakeAt: Temporal.Instant | null;
    readonly startedAt: Temporal.Instant;
    readonly finishedAt: Temporal.Instant | null;
}
/** A run, as `workflow.find()` gives it. */
export interface RunInfo extends RunSummary {
    readonly input: unknown;
    readonly output: unknown;
    readonly steps: readonly StepRecord[];
    /** The tokens the run waits for now. */
    readonly waitingFor: readonly string[];
}
/** The attempt of the advance job, which decides when a run of a workflow the application does not register fails. */
type AdvanceJob = Pick<JobContext, 'signal'> & Partial<Pick<JobContext, 'attempt' | 'maxTries'>>;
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
    /**
     * Saves a run as `start` does, without queueing its first advance and without waiting for a transaction: the caller
     * advances it, as `app.runWorkflow()` does in a test.
     */
    create(workflow: AnyWorkflow, input: unknown, options?: StartOptions): Promise<Started>;
    /**
     * Records the runs `start` would start instead of starting them (only those of `only`, when given), for the rest of
     * the test: `const started = workflow.fake()`.
     */
    fake(only?: readonly AnyWorkflow[]): WorkflowFake;
    /**
     * Gives results for steps of one run, by name: each such step is recorded as completed after no tries, and never runs.
     * For tests: `app.runWorkflow(Checkout, input, { steps: { 'charge card': receipt } })`.
     */
    stubSteps(id: string, steps: Readonly<Record<string, unknown>>): void;
    /**
     * Gives `value` to the run that owns the token; with `run`, only when that run (by id) owns it. Inside a database
     * transaction, the resume happens when it commits, and never if it rolls back.
     */
    resume(token: TokenLike<unknown>, value: unknown, options?: {
        readonly run?: string;
    }): Promise<Resumed>;
    /**
     * Cancels an unfinished run: no further step starts, and a step that is running finishes without its result being
     * kept. The run gives up its unique key and its tokens. False when the run does not exist or has ended.
     */
    cancel(id: string, options?: {
        readonly reason?: string;
    }): Promise<boolean>;
    /**
     * Makes a failed run go on from the step that failed, keeping the steps it passed: the failed steps start again with
     * all their tries, and the run's attempt goes up by one. False when the run does not exist or has not failed.
     */
    retry(id: string): Promise<boolean>;
    /** The runs `filter` selects, newest first: at most 100 unless it sets `limit`. */
    list(filter?: RunFilter): Promise<RunSummary[]>;
    /**
     * Queues an advance of every run that should have moved on and has not: a pending or waiting run whose wake time
     * has passed, or a running run whose lease ran out (its worker stopped). Gives their ids. A crash between saving a
     * run and queueing its next advance, or a queue that was cleared, leaves such runs; `workflow:recover` runs this.
     */
    recover(): Promise<string[]>;
    /** Deletes the runs that ended before `before`, with their steps and values; gives how many. */
    prune(before: Temporal.Instant): Promise<number>;
    /** The unfinished run that waits for the token now, or null. */
    waitingFor(token: TokenLike<unknown>): Promise<RunInfo | null>;
    /**
     * A signed URL that resumes the token with `value` when it is requested (GET or POST): for links in emails. The
     * route answers 202, 404 when the run the URL is for does not own the token (or, for a URL made outside a workflow
     * without `run`, when no unfinished run does), and 403 when the signature is wrong or expired.
     */
    resumeUrl(token: TokenLike<unknown>, value: unknown, options?: ResumeUrlOptions): string;
    /** A signed URL that resumes the token with the JSON body POSTed to it: for services that call back. */
    webhookUrl(token: TokenLike<unknown>, options?: ResumeUrlOptions): string;
    /**
     * Advances a run once: the `workflow:advance` job. `wokeFor` is the time the advance was queued for, or null. A run
     * of a workflow the application does not register waits while the job has tries left, and fails at its last.
     */
    advance(id: string, job: AdvanceJob, wokeFor?: Temporal.Instant | null): Promise<void>;
    /** The run with this id, with its steps, or null. */
    find(id: string): Promise<RunInfo | null>;
}
export {};
