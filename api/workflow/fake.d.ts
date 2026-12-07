import type { RunAttributes } from './store.ts';
import type { AnyWorkflow, WorkflowInput } from './workflow.ts';
/** A start the fake caught. */
export interface StartedRun<Input = unknown> {
    readonly workflow: AnyWorkflow;
    /** The input as the run would have read it: plain data, after a round trip through the store's encoding. */
    readonly input: Input;
    /** The id `start` gave. */
    readonly id: string;
    readonly connection: string;
    readonly queue: string;
    /** Milliseconds before its first advance. */
    readonly delay: number;
    readonly unique: string | null;
    readonly attributes: RunAttributes;
    /** The tokens it claimed, which it would have owned from its start. */
    readonly claim: readonly string[];
}
/** Records the runs an application starts instead of starting them. */
export declare class WorkflowFake {
    #private;
    readonly runs: StartedRun[];
    /** Records a start. Called by the workflow manager. */
    record(run: StartedRun): void;
    /** The starts of `workflow` (whose input passes `check`), in the order they were made. */
    started<W extends AnyWorkflow>(workflow: W, check?: (input: WorkflowInput<W>, run: StartedRun<WorkflowInput<W>>) => boolean): StartedRun<WorkflowInput<W>>[];
    /** Fails unless a run of `workflow` was started (with an input that passes `check`). */
    assertStarted<W extends AnyWorkflow>(workflow: W, check?: (input: WorkflowInput<W>, run: StartedRun<WorkflowInput<W>>) => boolean): void;
    /** Fails unless `workflow` was started exactly `count` times. */
    assertStartedTimes(workflow: AnyWorkflow, count: number): void;
    /** Fails if a run of `workflow` was started (with an input that passes `check`). */
    assertNotStarted<W extends AnyWorkflow>(workflow: W, check?: (input: WorkflowInput<W>, run: StartedRun<WorkflowInput<W>>) => boolean): void;
    /** Fails if any workflow was started. */
    assertNothingStarted(): void;
}
