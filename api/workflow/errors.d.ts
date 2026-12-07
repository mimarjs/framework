import { MimarError } from '../errors/index.ts';
import type { NotPlainDataError } from '../support/index.ts';
/**
 * Thrown by a step's function to fail the step at once, without its remaining tries:
 * `throw new PermanentFailure('The card was declined.')`.
 */
export declare class PermanentFailure extends MimarError {
    constructor(message: string, options?: {
        cause?: unknown;
    });
}
/**
 * What `run.step()` throws when its step failed for good: its tries ran out, or it threw PermanentFailure. On every
 * later advance the step throws it again, with the same message, without running. Catch it to compensate.
 */
export declare class StepFailedError extends MimarError {
    /** The step's name. */
    readonly step: string;
    /** How many times it was tried. */
    readonly tries: number;
    /** The message of its last attempt's error. */
    readonly reason: string;
    constructor(step: string, tries: number, reason: string);
}
/**
 * What `run.child()` throws when the child run failed or was cancelled. On every later advance it throws it again, with
 * the same message, without starting the child again. Catch it to compensate.
 */
export declare class ChildWorkflowError extends MimarError {
    /** The child run's id. */
    readonly run: string;
    /** The child's workflow. */
    readonly workflow: string;
    /** How the child ended. */
    readonly ended: 'failed' | 'cancelled';
    /** The child's error, or the reason it was cancelled (null when none was given). */
    readonly reason: string | null;
    constructor(workflow: string, run: string, status: 'failed' | 'cancelled', reason: string | null);
}
/** The error of a step attempt that ran past its timeout. */
export declare class StepTimeoutError extends MimarError {
    constructor(step: string, timeout: number);
}
/** A workflow or step definition that cannot work, found when it is defined. */
export declare class InvalidWorkflowError extends MimarError {
    constructor(message: string);
}
/**
 * A workflow started that the application does not register, or a run advanced whose workflow it does not register:
 * one that was renamed or removed while the run was in flight.
 */
export declare class UnregisteredWorkflowError extends MimarError {
    constructor(name: string, run?: string);
}
/** A workflow's input that is not plain data. */
export declare class WorkflowInputError extends MimarError {
    constructor(workflow: string, problem: NotPlainDataError);
}
/** What a step returned that is not plain data. */
export declare class StepResultError extends MimarError {
    constructor(workflow: string, step: string, problem: NotPlainDataError);
}
/** A run's attributes that a store cannot keep. */
export declare class WorkflowAttributeError extends MimarError {
    constructor(message: string);
}
/**
 * A workflow that broke a rule of replay: a step name used twice, a run.* call left pending when it returned, an await
 * on something that is not a run.* call, or code that made different run.* calls when it was replayed.
 */
export declare class WorkflowReplayError extends MimarError {
    constructor(code: string, message: string);
}
/** A token that another unfinished run owns: a run that waits for it, or a start that claims it. */
export declare class TokenTakenError extends MimarError {
    /** The token. */
    readonly token: string;
    /** The id of the run that owns it. */
    readonly owner: string;
    constructor(workflow: string, did: string, token: string, owner: string);
}
/** No store of the name WORKFLOW_STORE gives. */
export declare class UnknownWorkflowStoreError extends MimarError {
    constructor(name: string, known: readonly string[]);
}
