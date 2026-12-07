// What `workflow.fake()` returns: every run the application started while it was on, with its input and where its
// advances would have gone, and assertions about them. A faked start saves nothing and runs nothing; it gives an id no
// store knows.
import { AssertionError } from 'node:assert'
import type { RunAttributes } from './store.ts'
import type { AnyWorkflow, WorkflowInput } from './workflow.ts'

/** A start the fake caught. */
export interface StartedRun<Input = unknown> {
    readonly workflow: AnyWorkflow
    /** The input as the run would have read it: plain data, after a round trip through the store's encoding. */
    readonly input: Input
    /** The id `start` gave. */
    readonly id: string
    readonly connection: string
    readonly queue: string
    /** Milliseconds before its first advance. */
    readonly delay: number
    readonly unique: string | null
    readonly attributes: RunAttributes
    /** The tokens it claimed, which it would have owned from its start. */
    readonly claim: readonly string[]
}

function times(count: number): string {
    return count === 1 ? 'once' : `${count} times`
}

/** Records the runs an application starts instead of starting them. */
export class WorkflowFake {
    readonly runs: StartedRun[] = []

    /** Records a start. Called by the workflow manager. */
    record(run: StartedRun): void {
        this.runs.push(run)
    }

    /** The starts of `workflow` (whose input passes `check`), in the order they were made. */
    started<W extends AnyWorkflow>(
        workflow: W,
        check?: (input: WorkflowInput<W>, run: StartedRun<WorkflowInput<W>>) => boolean,
    ): StartedRun<WorkflowInput<W>>[] {
        return (this.runs as StartedRun<WorkflowInput<W>>[]).filter(
            (run) => run.workflow === workflow && (check === undefined || check(run.input, run)),
        )
    }

    #summary(): string {
        if (this.runs.length === 0) return 'No workflow was started.'
        const counts = new Map<string, number>()
        for (const run of this.runs) counts.set(run.workflow.name, (counts.get(run.workflow.name) ?? 0) + 1)
        return `Started: ${[...counts].map(([name, count]) => (count === 1 ? `"${name}"` : `"${name}" ×${count}`)).join(', ')}.`
    }

    #fail(message: string, stack: (...args: never[]) => unknown): never {
        throw new AssertionError({ message: `${message} ${this.#summary()}`, stackStartFn: stack })
    }

    /** Fails unless a run of `workflow` was started (with an input that passes `check`). */
    assertStarted<W extends AnyWorkflow>(
        workflow: W,
        check?: (input: WorkflowInput<W>, run: StartedRun<WorkflowInput<W>>) => boolean,
    ): void {
        const runs = this.started(workflow)
        if (runs.length === 0)
            this.#fail(`Expected a run of the workflow "${workflow.name}" to be started, but none was.`, this.assertStarted)
        if (check !== undefined && !runs.some((run) => check(run.input, run))) {
            this.#fail(
                `The workflow "${workflow.name}" was started ${times(runs.length)}, but no input passed the check.`,
                this.assertStarted,
            )
        }
    }

    /** Fails unless `workflow` was started exactly `count` times. */
    assertStartedTimes(workflow: AnyWorkflow, count: number): void {
        const started = this.started(workflow).length
        if (started !== count) {
            this.#fail(
                `Expected the workflow "${workflow.name}" to be started ${times(count)}, but it was started ${started === 0 ? 'no times' : times(started)}.`,
                this.assertStartedTimes,
            )
        }
    }

    /** Fails if a run of `workflow` was started (with an input that passes `check`). */
    assertNotStarted<W extends AnyWorkflow>(
        workflow: W,
        check?: (input: WorkflowInput<W>, run: StartedRun<WorkflowInput<W>>) => boolean,
    ): void {
        if (this.started(workflow, check).length > 0) {
            this.#fail(
                `Expected no run of the workflow "${workflow.name}"${check === undefined ? '' : ' with an input like that'} to be started, but one was.`,
                this.assertNotStarted,
            )
        }
    }

    /** Fails if any workflow was started. */
    assertNothingStarted(): void {
        if (this.runs.length > 0) this.#fail('Expected no workflow to be started.', this.assertNothingStarted)
    }
}
