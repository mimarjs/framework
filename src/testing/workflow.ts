// Workflows in tests: `app.runWorkflow()` starts a run in the test's application and advances it in the test's process,
// without a queue or a worker, until it ends or waits. The test then moves the clock or resumes a token and advances it
// again; the run's assertions check it as it stood after the last advance.
import { AssertionError } from 'node:assert'
import { isDeepStrictEqual } from 'node:util'
import type { Application } from '../foundation/index.ts'
import { encodePlainData, NotPlainDataError } from '../support/index.ts'
import {
    type AnyWorkflow,
    type RunAttributes,
    type RunInfo,
    StepResultError,
    type StepRecord,
    type Token,
    type TokenLike,
    WorkflowManager,
} from '../workflow/index.ts'

/** How `app.runWorkflow()` starts its run. */
export interface RunWorkflowOptions {
    /**
     * Results for steps, by name: each is recorded as completed after no tries, and its function never runs, so the test
     * needs no fake of the service it calls: `{ steps: { 'charge card': { id: 're_1' } } }`.
     */
    readonly steps?: Readonly<Record<string, unknown>>
    /** Tokens the run owns from its start, so the test can resume them before the run waits for them. */
    readonly claim?: readonly TokenLike<unknown>[]
    /** The run's attributes. */
    readonly attributes?: RunAttributes
}

/** The arguments of `app.runWorkflow()` after the workflow: its input, which may be left out when it takes none, then the options. */
export type RunWorkflowArgs<Input> = undefined extends Input
    ? [input?: Input, options?: RunWorkflowOptions]
    : null extends Input
      ? [input?: Input, options?: RunWorkflowOptions]
      : [input: Input, options?: RunWorkflowOptions]

type Scoped = <T>(work: () => Promise<T>) => Promise<T>

/** What a test run needs from its test application: a unit of work, and the application's clock. */
interface Harness {
    readonly scoped: Scoped
    readonly now: () => Temporal.Instant
}

function keyOf(token: TokenLike<unknown>): string {
    return typeof token === 'string' ? token : token.key
}

/** A run a test started with `app.runWorkflow()`. It advances only when the test calls `advance()` or `resume()`. */
export class TestRun<Output = unknown> {
    readonly id: string
    readonly #manager: WorkflowManager
    readonly #harness: Harness
    #info: RunInfo | null = null

    constructor(id: string, manager: WorkflowManager, harness: Harness) {
        this.id = id
        this.#manager = manager
        this.#harness = harness
    }

    /** The run as it stood after the last advance, or null once its store no longer has it. */
    get info(): RunInfo | null {
        return this.#info
    }

    /** Advances the run once at the application's current time, as a worker does when the run wakes. */
    async advance(): Promise<this> {
        this.#info = await this.#harness.scoped(async () => {
            await this.#manager.advance(this.id, { signal: new AbortController().signal })
            return this.#manager.find(this.id)
        })
        return this
    }

    /**
     * Gives `value` to the run's wait for the token, as `workflow.resume()` does, then advances the run. Fails when the
     * run does not own the token: claim a token the test resumes before the run reaches its wait, with
     * `app.runWorkflow(Workflow, input, { claim: [token] })`.
     */
    async resume<T>(token: Token<T> | string, value: NoInfer<T>): Promise<this> {
        const key = keyOf(token)
        const delivery = await this.#harness.scoped(() =>
            this.#manager.store().resume(key, encodePlainData(value ?? null), this.#harness.now()),
        )
        if (delivery.kind === 'not-found') {
            this.#fail(
                `The run ${this.id} does not own the token "${key}": it has not reached a wait for it. Claim the token at the start: app.runWorkflow(Workflow, input, { claim: [token] }).`,
                this.resume,
            )
        }
        if (delivery.run !== this.id) {
            this.#fail(`The token "${key}" belongs to the run ${delivery.run}, not to the run ${this.id}.`, this.resume)
        }
        return this.advance()
    }

    #run(): RunInfo {
        if (this.#info === null) this.#fail(`The run ${this.id} is gone from its store.`, this.#run)
        return this.#info
    }

    #step(name: string): StepRecord | undefined {
        return this.#run().steps.find((step) => step.kind === 'step' && step.name === name)
    }

    /** The run as `workflow:show` lists it, with a line for each step, for assertion messages. */
    #describe(): string {
        const run = this.#info
        if (run === null) return `The run ${this.id} is gone from its store.`
        const lines = [`The run ${run.id} of "${run.name}" is ${run.status}${run.error === null ? '.' : `: ${run.error}`}`]
        for (const step of run.steps) {
            const tries = step.kind === 'step' ? ` after ${step.tries === 1 ? '1 try' : `${step.tries} tries`}` : ''
            lines.push(`  ${step.kind} "${step.name}" ${step.status}${tries}${step.error === null ? '' : `: ${step.error}`}`)
        }
        return lines.join('\n')
    }

    #fail(message: string, stack: (...args: never[]) => unknown): never {
        throw new AssertionError({ message, stackStartFn: stack })
    }

    #expect(holds: boolean, message: string, stack: (...args: never[]) => unknown): this {
        if (!holds) this.#fail(`${message}\n${this.#describe()}`, stack)
        return this
    }

    /** Fails unless the run completed (and its workflow returned `output`, when given). */
    assertCompleted(...output: [output?: Output]): this {
        const run = this.#run()
        this.#expect(run.status === 'completed', 'Expected the run to complete.', this.assertCompleted)
        if (output.length > 0 && !isDeepStrictEqual(run.output, output[0])) {
            this.#fail(
                `Expected the run to return ${JSON.stringify(output[0])}, but it returned ${JSON.stringify(run.output)}.`,
                this.assertCompleted,
            )
        }
        return this
    }

    /** Fails unless the run failed for good (with an error that contains `message`, or matches it, when given). */
    assertFailed(message?: string | RegExp): this {
        const run = this.#run()
        this.#expect(run.status === 'failed', 'Expected the run to fail.', this.assertFailed)
        const error = run.error ?? ''
        if (message !== undefined && !(typeof message === 'string' ? error.includes(message) : message.test(error))) {
            this.#fail(`Expected the run to fail with ${String(message)}, but it failed with: ${error}`, this.assertFailed)
        }
        return this
    }

    /** Fails unless the run waits for a sleep to end. */
    assertSleeping(): this {
        const run = this.#run()
        const sleeping = run.status === 'waiting' && run.steps.some((step) => step.kind === 'sleep' && step.status === 'pending')
        return this.#expect(sleeping, 'Expected the run to be sleeping.', this.assertSleeping)
    }

    /** Fails unless the run waits for a value of the token. */
    assertWaitingFor(token: TokenLike<unknown>): this {
        const key = keyOf(token)
        const run = this.#run()
        return this.#expect(
            run.status === 'waiting' && run.waitingFor.includes(key),
            `Expected the run to wait for the token "${key}".`,
            this.assertWaitingFor,
        )
    }

    /** Fails unless the step failed a try and waits for its backoff before it is tried again. */
    assertRetrying(step: string): this {
        const run = this.#run()
        return this.#expect(
            run.status === 'waiting' && this.#step(step)?.status === 'pending',
            `Expected the step "${step}" to wait to be tried again.`,
            this.assertRetrying,
        )
    }

    /** Fails unless the step completed. */
    assertStepRan(step: string): this {
        return this.#expect(this.#step(step)?.status === 'completed', `Expected the step "${step}" to complete.`, this.assertStepRan)
    }

    /** Fails if the step was tried, or given a result. */
    assertStepNotRan(step: string): this {
        return this.#expect(this.#step(step) === undefined, `Expected the step "${step}" not to run.`, this.assertStepNotRan)
    }

    /** Fails unless the step's function ran exactly `times` times: tries, failed ones included; 0 for a step given a result. */
    assertStepRanTimes(step: string, times: number): this {
        const tries = this.#step(step)?.tries ?? 0
        return this.#expect(
            tries === times,
            `Expected the step "${step}" to run ${times === 1 ? 'once' : `${times} times`}, but it ran ${tries === 1 ? 'once' : `${tries} times`}.`,
            this.assertStepRanTimes,
        )
    }
}

/** Starts a run for `app.runWorkflow()` and advances it once. */
export async function startTestRun(
    app: Application,
    harness: Harness,
    workflow: AnyWorkflow,
    input: unknown,
    options: RunWorkflowOptions,
): Promise<TestRun> {
    const manager = app.resolve(WorkflowManager)
    const steps = options.steps ?? {}
    for (const [name, value] of Object.entries(steps)) {
        try {
            encodePlainData(value ?? null)
        } catch (error) {
            if (error instanceof NotPlainDataError) throw new StepResultError(workflow.name, name, error)
            throw error
        }
    }
    const started = await harness.scoped(() =>
        manager.create(workflow, input, {
            ...(options.claim === undefined ? {} : { claim: options.claim }),
            ...(options.attributes === undefined ? {} : { attributes: options.attributes }),
        }),
    )
    if (Object.keys(steps).length > 0) manager.stubSteps(started.id, steps)
    return new TestRun(started.id, manager, harness).advance()
}
