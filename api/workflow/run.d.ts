import diagnostics from 'node:diagnostics_channel';
import { type Scope } from '../scope/index.ts';
import { type Clock, type DurationInput } from '../support/index.ts';
import { TokenTakenError, WorkflowReplayError } from './errors.ts';
import type { Entry, EntryKind, RunAttributes, RunRecord, WorkflowStore } from './store.ts';
import { type TokenLike } from './token.ts';
import { type AnyWorkflow, type Workflow } from './workflow.ts';
type TemporalValue = Temporal.Instant | Temporal.ZonedDateTime | Temporal.PlainDate | Temporal.PlainTime | Temporal.PlainDateTime | Temporal.PlainYearMonth | Temporal.PlainMonthDay | Temporal.Duration;
/**
 * What a step may return: plain data (JSON values and Temporal values), or nothing. A model instance, a Date, a Map or
 * anything else with methods is a type error: the result is stored and given back as plain data on every replay. A
 * value typed `unknown`, such as a column of a database row, is checked when it is stored.
 */
export type Storable<T> = unknown extends T ? T : T extends string | number | boolean | null | undefined | void | TemporalValue ? T : T extends (...args: never[]) => unknown ? never : {
    [K in keyof T]: Storable<T[K]>;
};
/**
 * Refuses, as a type error, a step whose result is not plain data. `unknown` passes: it is also what TypeScript tries
 * first, before it reads the function's return type.
 */
export type StorableCheck<T> = unknown extends T ? unknown : [T] extends [Storable<T>] ? unknown : {
    readonly 'a step returns plain data: JSON values and Temporal values, not a model, a Date, a Map or an object with methods': never;
};
/** What a step's function receives. */
export interface StepInfo {
    readonly name: string;
    /** This attempt's number, from 1. */
    readonly attempt: number;
    readonly runId: string;
    /** `<run id>:<step name>`: the same on every attempt, for idempotency keys sent to payment gateways and APIs. */
    readonly key: string;
    /** Aborted at the step's timeout and when the worker stops. Pass it to work that can be cancelled. */
    readonly signal: AbortSignal;
}
export interface StepOptions {
    /** Attempts in all. Default 3. */
    readonly tries?: number;
    /** The wait before each retry: one duration, or one per retry (the last repeats). Default `['10s', '1 minute']`. */
    readonly backoff?: DurationInput | readonly DurationInput[];
    /** How long an attempt may run. Default 60 seconds. */
    readonly timeout?: DurationInput;
}
export interface WaitOptions {
    /** How long to wait: past it, the wait gives null. */
    readonly timeout?: DurationInput;
}
/** A token that takes many values, read in the order they arrived: `run.inbox(token)`. */
export interface Inbox<T> {
    /** The token's key. */
    readonly token: string;
    /**
     * Suspends the run until the next value arrives, and gives it; with `timeout`, null when the time passes first. A
     * value that arrives after a read timed out goes to the next read.
     */
    next(): Promise<T>;
    next(options: WaitOptions): Promise<T | null>;
}
/** The arguments of `run.child()` after the workflow: the input, which may be left out when it takes none, then the name. */
export type ChildArgs<Input> = undefined extends Input ? [input?: Input, name?: string] : null extends Input ? [input?: Input, name?: string] : [input: Input, name?: string];
/** What a workflow's handler receives: its run. Every `run.*` call is recorded, so a replay gives the same answers. */
export interface Run {
    readonly id: string;
    /** The workflow's name. */
    readonly name: string;
    readonly startedAt: Temporal.Instant;
    /** How many times the run has been started, from 1: retrying a failed run adds one. */
    readonly attempt: number;
    /**
     * Runs `work` once and records what it returns; on every later advance gives the recorded result without running it.
     * A failing attempt is tried again after the backoff, on a later advance. Throw PermanentFailure to skip the
     * remaining tries. When the tries run out, throws StepFailedError, now and on every replay.
     */
    step<T>(name: string, work: ((step: StepInfo) => Promise<T> | T) & StorableCheck<NoInfer<T>>, options?: StepOptions): Promise<T>;
    /**
     * Suspends the run for `duration`, on the application's clock. No worker holds the run meanwhile, and the sleep
     * survives a restart. Unnamed sleeps are numbered in the order the run reaches them; name a sleep that runs beside
     * other calls, or one you may move: `run.sleep('3 days', 'cooling off')`.
     */
    sleep(duration: DurationInput, name?: string): Promise<void>;
    /** Suspends the run until `time`. A time that has passed goes on at once. */
    sleepUntil(time: Temporal.Instant | Temporal.ZonedDateTime, name?: string): Promise<void>;
    /**
     * Suspends the run until `workflow.resume()` gives the token a value, and gives the value. The wait claims the
     * token: the run owns it until it ends, and a token another unfinished run owns fails the run. A run waits for each
     * token once; read several values with `run.inbox()`. With `timeout`, gives null when the time passes first.
     */
    waitFor<T = unknown>(token: TokenLike<T>): Promise<T>;
    waitFor<T = unknown>(token: TokenLike<T>, options: WaitOptions): Promise<T | null>;
    /** A token that takes many values, such as votes or replies: `const vote = await votes.next({ timeout: '5 days' })`. */
    inbox<T = unknown>(token: TokenLike<T>): Inbox<T>;
    /**
     * Starts a run of another workflow, on that workflow's queue, and suspends this run until the child ends; gives what
     * the child returned. A child that fails or is cancelled throws ChildWorkflowError, now and on every replay. The child
     * starts once: a replay finds it in the journal. A child is named by its workflow; name the call when a run starts
     * one workflow more than once: `run.child(ShipParcel, { parcelId }, \`ship parcel ${parcelId}\`)`.
     */
    child<I, O>(workflow: Workflow<I, O>, ...args: ChildArgs<I>): Promise<O>;
    /** The time, read once and recorded. */
    now(): Promise<Temporal.Instant>;
    /** A random number from 0 up to 1, made once and recorded. */
    random(): Promise<number>;
    /** A version 4 UUID, made once and recorded. */
    uuid(): Promise<string>;
    /** Sets searchable labels on the run, merged with those it has. */
    setAttributes(attributes: RunAttributes): Promise<void>;
}
/** What `mimar:workflow.step` publishes for each attempt of a step. */
export interface WorkflowStepEvent {
    readonly run: string;
    readonly workflow: string;
    readonly step: string;
    readonly attempt: number;
    /** How the attempt ended, set before the trace ends. */
    outcome?: 'completed' | 'retrying' | 'failed';
}
/** Traces every step attempt: subscribe with `diagnostics.tracingChannel('mimar:workflow.step')`. */
export declare const workflowStepChannel: diagnostics.TracingChannel<WorkflowStepEvent, WorkflowStepEvent>;
/** How a drive ended. */
export type Driven = {
    readonly kind: 'returned';
    readonly output: unknown;
} | {
    readonly kind: 'threw';
    readonly error: unknown;
}
/** Blocked on suspended calls; the earliest wake time among them, or null when only a resume moves it on. */
 | {
    readonly kind: 'suspended';
    readonly wakeAt: Temporal.Instant | null;
}
/** The workflow broke a rule of replay, or waited for a token another run owns. */
 | {
    readonly kind: 'broken';
    readonly error: WorkflowReplayError | TokenTakenError;
}
/** A write under the lease was refused: the lease ran out, or the run was cancelled. */
 | {
    readonly kind: 'lost';
}
/** The store failed. */
 | {
    readonly kind: 'store';
    readonly error: unknown;
};
/** The run that started a child, and the token the child resumes when it ends. */
export interface ParentLink {
    readonly run: string;
    readonly token: string;
}
/** How a child run ended: the value it resumes its parent's token with. */
export type ChildEnded = {
    readonly status: 'completed';
    readonly output: unknown;
} | {
    readonly status: 'failed';
    readonly error: string;
} | {
    readonly status: 'cancelled';
    readonly reason: string | null;
};
/** The token a parent run waits on for its child's end. */
export declare function childToken(run: string): string;
/** What a drive needs from the manager to start child runs. */
export interface ChildRuns {
    /** Throws when the application does not register the workflow. */
    check(workflow: AnyWorkflow): void;
    /** Saves the child run with this id and queues its first advance. */
    start(child: {
        readonly workflow: AnyWorkflow;
        readonly input: unknown;
        readonly id: string;
        readonly parent: ParentLink;
    }): Promise<void>;
}
export interface DriveOptions {
    readonly workflow: AnyWorkflow;
    readonly record: RunRecord;
    /** The run's journal by kind and name, updated as the drive records. */
    readonly journal: Map<string, Entry>;
    readonly input: unknown;
    readonly store: WorkflowStore;
    readonly lease: string;
    readonly clock: Clock;
    /** The advance's scope, where the engine reads and writes. */
    readonly scope: Scope;
    /** A check replay: no step function runs and nothing is written; a call with no recorded result suspends. */
    readonly check: boolean;
    /** Aborted when the worker stops: given to step functions. */
    readonly signal: AbortSignal;
    /** Starts child runs. */
    readonly children: ChildRuns;
    /** Results a test gave for steps, by name: such a step is recorded as completed after no tries, and never runs. */
    readonly stubs?: ReadonlyMap<string, unknown> | undefined;
}
export interface DriveResult {
    readonly driven: Driven;
    /** The `run.*` calls in the order they were made, for the determinism check: `step "send welcome email"`. */
    readonly calls: readonly string[];
}
export declare const entryKey: (kind: EntryKind, name: string) => string;
/** The text an error is stored as. */
export declare function errorText(error: unknown): string;
/** Checks attributes a store can keep: keys of up to 64 characters, values strings, finite numbers or booleans. */
export declare function checkAttributes(attributes: unknown): RunAttributes;
/** Drives a workflow's handler once against the run's journal. */
export declare function drive(options: DriveOptions): Promise<DriveResult>;
export {};
