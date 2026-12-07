// The errors of workflows: those a workflow's own code may throw or catch (PermanentFailure, StepFailedError), and those
// that say a workflow broke a rule of replay.
import { MimarError } from '../errors/index.ts'
import type { NotPlainDataError } from '../support/index.ts'
import { humanize } from '../time/index.ts'

/**
 * Thrown by a step's function to fail the step at once, without its remaining tries:
 * `throw new PermanentFailure('The card was declined.')`.
 */
export class PermanentFailure extends MimarError {
    constructor(message: string, options?: { cause?: unknown }) {
        super('E_PERMANENT_FAILURE', message, options)
    }
}

/**
 * What `run.step()` throws when its step failed for good: its tries ran out, or it threw PermanentFailure. On every
 * later advance the step throws it again, with the same message, without running. Catch it to compensate.
 */
export class StepFailedError extends MimarError {
    /** The step's name. */
    readonly step: string
    /** How many times it was tried. */
    readonly tries: number
    /** The message of its last attempt's error. */
    readonly reason: string

    constructor(step: string, tries: number, reason: string) {
        super(
            'E_WORKFLOW_STEP_FAILED',
            tries > 1 ? `The step "${step}" failed ${tries} times. The last time: ${reason}` : `The step "${step}" failed: ${reason}`,
        )
        this.step = step
        this.tries = tries
        this.reason = reason
    }
}

/**
 * What `run.child()` throws when the child run failed or was cancelled. On every later advance it throws it again, with
 * the same message, without starting the child again. Catch it to compensate.
 */
export class ChildWorkflowError extends MimarError {
    /** The child run's id. */
    readonly run: string
    /** The child's workflow. */
    readonly workflow: string
    /** How the child ended. */
    readonly ended: 'failed' | 'cancelled'
    /** The child's error, or the reason it was cancelled (null when none was given). */
    readonly reason: string | null

    constructor(workflow: string, run: string, status: 'failed' | 'cancelled', reason: string | null) {
        super(
            'E_WORKFLOW_CHILD_FAILED',
            status === 'failed'
                ? `The child run ${run} of the workflow "${workflow}" failed: ${reason ?? 'no error was given.'}`
                : `The child run ${run} of the workflow "${workflow}" was cancelled${reason === null ? '.' : `: ${reason}`}`,
        )
        this.run = run
        this.workflow = workflow
        this.ended = status
        this.reason = reason
    }
}

/** The error of a step attempt that ran past its timeout. */
export class StepTimeoutError extends MimarError {
    constructor(step: string, timeout: number) {
        super('E_WORKFLOW_STEP_TIMEOUT', `The step "${step}" ran past its timeout of ${humanize(`${timeout}ms`, { exact: true })}.`)
    }
}

/** A workflow or step definition that cannot work, found when it is defined. */
export class InvalidWorkflowError extends MimarError {
    constructor(message: string) {
        super('E_INVALID_WORKFLOW', message)
    }
}

/**
 * A workflow started that the application does not register, or a run advanced whose workflow it does not register:
 * one that was renamed or removed while the run was in flight.
 */
export class UnregisteredWorkflowError extends MimarError {
    constructor(name: string, run?: string) {
        super(
            'E_UNREGISTERED_WORKFLOW',
            run === undefined
                ? `The workflow "${name}" is not registered. Workflows are found in app/workflows/; one defined elsewhere is added with app.add() in a provider.`
                : `The run ${run} is of the workflow "${name}", which this application does not register: was it renamed or removed while the run was in flight? Define it again under that name and retry the run (npx mimar workflow:retry ${run}), or cancel it.`,
        )
    }
}

/** A workflow's input that is not plain data. */
export class WorkflowInputError extends MimarError {
    constructor(workflow: string, problem: NotPlainDataError) {
        const where = problem.path === '' ? 'The input' : `\`${problem.path}\``
        const hint =
            problem.model !== null
                ? ` Pass \`${problem.path === '' ? 'model' : problem.path}.id\` and load the model in a step.`
                : ' A run keeps its input for as long as it lives, so it is plain data: JSON values and Temporal values.'
        super('E_WORKFLOW_INPUT', `The input of the workflow "${workflow}" is not plain data: ${where} is ${problem.found}.${hint}`)
    }
}

/** What a step returned that is not plain data. */
export class StepResultError extends MimarError {
    constructor(workflow: string, step: string, problem: NotPlainDataError) {
        const where = problem.path === '' ? 'a value' : `a value whose \`${problem.path}\``
        const hint =
            problem.model !== null
                ? ' Return the model’s id, or the fields you need, and load the model again where it is used.'
                : ' A step’s result is stored and replayed, so it is plain data: JSON values and Temporal values.'
        super(
            'E_WORKFLOW_STEP_RESULT',
            `The step "${step}" of the workflow "${workflow}" returned ${where === 'a value' ? problem.found : `${where} is ${problem.found}`}.${hint}`,
        )
    }
}

/** A run's attributes that a store cannot keep. */
export class WorkflowAttributeError extends MimarError {
    constructor(message: string) {
        super('E_WORKFLOW_ATTRIBUTE', message)
    }
}

/**
 * A workflow that broke a rule of replay: a step name used twice, a run.* call left pending when it returned, an await
 * on something that is not a run.* call, or code that made different run.* calls when it was replayed.
 */
export class WorkflowReplayError extends MimarError {
    constructor(code: string, message: string) {
        super(code, message)
    }
}

/** A token that another unfinished run owns: a run that waits for it, or a start that claims it. */
export class TokenTakenError extends MimarError {
    /** The token. */
    readonly token: string
    /** The id of the run that owns it. */
    readonly owner: string

    constructor(workflow: string, did: string, token: string, owner: string) {
        super(
            'E_WORKFLOW_TOKEN_TAKEN',
            `The workflow "${workflow}" ${did} the token "${token}", which the unfinished run ${owner} owns. A token belongs to one run at a time: give each run its own, such as one made from a record's id.`,
        )
        this.token = token
        this.owner = owner
    }
}

/** No store of the name WORKFLOW_STORE gives. */
export class UnknownWorkflowStoreError extends MimarError {
    constructor(name: string, known: readonly string[]) {
        super(
            'E_UNKNOWN_DRIVER',
            `There is no workflow store named "${name}". The stores are: ${known.join(', ')}. Register another with app.workflow().extend().`,
        )
    }
}
