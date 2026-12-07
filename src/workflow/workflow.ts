// Workflows: a process of several steps, run on the queue workers, that keeps the result of each step and can stop and
// go on any number of times. A workflow is a value made by `defineWorkflow` and found by discovery in app/workflows/;
// its name is its identity in every stored run, so it is explicit and never derived from a file path.
import { currentApplication } from '../scope/index.ts'
import type { DurationInput } from '../support/index.ts'
import { InvalidWorkflowError } from './errors.ts'
import type { Run } from './run.ts'
import type { RunAttributes } from './store.ts'
import type { TokenLike } from './token.ts'

const workflowBrand = Symbol.for('mimar.workflow')

/** Where and when a run starts. */
export interface StartOptions {
    /** Starts the run only if no unfinished run holds this key; otherwise gives that run's id. */
    readonly unique?: string
    /** Starts the run no sooner than this. */
    readonly delay?: DurationInput
    /** The queue of the run's advances, for its whole life. Default: the workflow's, else the connection's. */
    readonly queue?: string
    /** The queue connection of the run's advances. Default: the workflow's, else QUEUE_CONNECTION. */
    readonly connection?: string
    /** Searchable labels: `{ plan: 'pro', userId: 42 }`. */
    readonly attributes?: RunAttributes
    /**
     * Tokens the run owns from its start, so that values resumed before it first waits for them are kept for it. A
     * token another unfinished run owns fails the start.
     */
    readonly claim?: readonly TokenLike<unknown>[]
}

/** What `start` did. */
export interface Started {
    /** The run's id: the new run's, or, for a `unique` start, the id of the unfinished run that holds the key. */
    readonly id: string
    /** True when an unfinished run held the `unique` key, so no run was started. */
    readonly existing: boolean
    /**
     * True when the start waits for the current database transaction to commit: the run starts then, and never if the
     * transaction rolls back. A `unique` key is checked at the commit.
     */
    readonly pending: boolean
}

export interface WorkflowOptions<Input> {
    /** Runs once when a run fails for good, with its input and the error. */
    failed?(input: Input, error: Error): void | Promise<void>
    /** The queue of the runs' advances unless `start` says otherwise. */
    queue?: string
    /** The queue connection of the runs' advances unless `start` says otherwise. */
    connection?: string
}

/** The arguments of `start`: the input, which may be left out when the workflow takes none, then the options. */
export type StartArgs<Input> = undefined extends Input
    ? [input?: Input, options?: StartOptions]
    : null extends Input
      ? [input?: Input, options?: StartOptions]
      : [input: Input, options?: StartOptions]

/** The arguments of `with`: the input, which may be left out when the workflow takes none. */
export type InputArgs<Input> = undefined extends Input ? [input?: Input] : null extends Input ? [input?: Input] : [input: Input]

/** A workflow with its input, to start later: from a schedule, or in a test. `OnboardUser.with({ userId })`. */
export interface PendingWorkflow<Input, Output> {
    readonly workflow: Workflow<Input, Output>
    readonly input: Input
    start(options?: StartOptions): Promise<Started>
}

export interface Workflow<Input, Output> {
    readonly [workflowBrand]: true
    /** The stable identity stored with each run. Renaming it orphans the runs in flight. */
    readonly name: string
    readonly handler: (run: Run, input: Input) => Promise<Output>
    readonly failed: ((input: Input, error: Error) => void | Promise<void>) | null
    readonly queue: string | null
    readonly connection: string | null
    /** Starts a run: `const { id } = await OnboardUser.start({ userId: user.id })`. */
    start(...args: StartArgs<Input>): Promise<Started>
    /** The workflow with its input, to start later. */
    with(...args: InputArgs<Input>): PendingWorkflow<Input, Output>
}

// biome-ignore lint/suspicious/noExplicitAny: a workflow of any input and output.
export type AnyWorkflow = Workflow<any, any>

/** The input type of a workflow. */
export type WorkflowInput<W> = W extends Workflow<infer I, unknown> ? I : never
/** The output type of a workflow. */
export type WorkflowOutput<W> = W extends Workflow<infer _Input, infer O> ? O : never

/** What starts runs: the application's workflow manager, registered under this key. */
export abstract class WorkflowStarter {
    abstract start(workflow: AnyWorkflow, input: unknown, options: StartOptions): Promise<Started>
}

/**
 * Defines a workflow. Its handler runs from the top on every advance; each `run.step()` that has a stored result gives
 * it back without running again, so code outside steps must give the same `run.*` calls every time:
 *
 * ```ts
 * export const OnboardUser = defineWorkflow('users.onboard', async (run, input: { userId: number }) => {
 *     await run.step('send welcome email', () => sendWelcomeEmail(input.userId))
 * })
 * ```
 */
export function defineWorkflow<Input = void, Output = void>(
    name: string,
    handler: (run: Run, input: Input) => Promise<Output>,
    options: WorkflowOptions<NoInfer<Input>> = {},
): Workflow<Input, Output> {
    if (typeof name !== 'string' || name.trim() === '' || name !== name.trim() || name.length > 255) {
        throw new InvalidWorkflowError(
            `A workflow needs a name of at most 255 characters: defineWorkflow('users.onboard', async (run, input) => …), not ${JSON.stringify(name)}.`,
        )
    }
    if (typeof handler !== 'function') {
        throw new InvalidWorkflowError(`The workflow "${name}" has no handler: defineWorkflow('${name}', async (run, input) => …).`)
    }
    if (options.failed !== undefined && typeof options.failed !== 'function') {
        throw new InvalidWorkflowError(`The workflow "${name}" has a failed option that is not a function.`)
    }
    const start = (input: unknown, startOptions: StartOptions = {}): Promise<Started> =>
        currentApplication(`${name}.start()`)
            .resolve(WorkflowStarter)
            .start(definition, input ?? null, startOptions)
    const definition: Workflow<Input, Output> = {
        [workflowBrand]: true,
        name,
        handler,
        failed: options.failed ?? null,
        queue: options.queue ?? null,
        connection: options.connection ?? null,
        start: (...args: StartArgs<Input>) => start(args[0], args[1]),
        with: (...args: InputArgs<Input>) =>
            Object.freeze({
                workflow: definition,
                input: (args[0] ?? null) as Input,
                start: (startOptions?: StartOptions) => start(args[0], startOptions),
            }),
    }
    return Object.freeze(definition)
}

export function isWorkflow(value: unknown): value is AnyWorkflow {
    return typeof value === 'object' && value !== null && workflowBrand in value
}
