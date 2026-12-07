import type { Application } from '../foundation/index.ts';
import { type AnyWorkflow, type RunAttributes, type RunInfo, type Token, type TokenLike, WorkflowManager } from '../workflow/index.ts';
/** How `app.runWorkflow()` starts its run. */
export interface RunWorkflowOptions {
    /**
     * Results for steps, by name: each is recorded as completed after no tries, and its function never runs, so the test
     * needs no fake of the service it calls: `{ steps: { 'charge card': { id: 're_1' } } }`.
     */
    readonly steps?: Readonly<Record<string, unknown>>;
    /** Tokens the run owns from its start, so the test can resume them before the run waits for them. */
    readonly claim?: readonly TokenLike<unknown>[];
    /** The run's attributes. */
    readonly attributes?: RunAttributes;
}
/** The arguments of `app.runWorkflow()` after the workflow: its input, which may be left out when it takes none, then the options. */
export type RunWorkflowArgs<Input> = undefined extends Input ? [input?: Input, options?: RunWorkflowOptions] : null extends Input ? [input?: Input, options?: RunWorkflowOptions] : [input: Input, options?: RunWorkflowOptions];
type Scoped = <T>(work: () => Promise<T>) => Promise<T>;
/** What a test run needs from its test application: a unit of work, and the application's clock. */
interface Harness {
    readonly scoped: Scoped;
    readonly now: () => Temporal.Instant;
}
/** A run a test started with `app.runWorkflow()`. It advances only when the test calls `advance()` or `resume()`. */
export declare class TestRun<Output = unknown> {
    #private;
    readonly id: string;
    constructor(id: string, manager: WorkflowManager, harness: Harness);
    /** The run as it stood after the last advance, or null once its store no longer has it. */
    get info(): RunInfo | null;
    /** Advances the run once at the application's current time, as a worker does when the run wakes. */
    advance(): Promise<this>;
    /**
     * Gives `value` to the run's wait for the token, as `workflow.resume()` does, then advances the run. Fails when the
     * run does not own the token: claim a token the test resumes before the run reaches its wait, with
     * `app.runWorkflow(Workflow, input, { claim: [token] })`.
     */
    resume<T>(token: Token<T> | string, value: NoInfer<T>): Promise<this>;
    /** Fails unless the run completed (and its workflow returned `output`, when given). */
    assertCompleted(...output: [output?: Output]): this;
    /** Fails unless the run failed for good (with an error that contains `message`, or matches it, when given). */
    assertFailed(message?: string | RegExp): this;
    /** Fails unless the run waits for a sleep to end. */
    assertSleeping(): this;
    /** Fails unless the run waits for a value of the token. */
    assertWaitingFor(token: TokenLike<unknown>): this;
    /** Fails unless the step failed a try and waits for its backoff before it is tried again. */
    assertRetrying(step: string): this;
    /** Fails unless the step completed. */
    assertStepRan(step: string): this;
    /** Fails if the step was tried, or given a result. */
    assertStepNotRan(step: string): this;
    /** Fails unless the step's function ran exactly `times` times: tries, failed ones included; 0 for a step given a result. */
    assertStepRanTimes(step: string, times: number): this;
}
/** Starts a run for `app.runWorkflow()` and advances it once. */
export declare function startTestRun(app: Application, harness: Harness, workflow: AnyWorkflow, input: unknown, options: RunWorkflowOptions): Promise<TestRun>;
export {};
