// One attempt of a job: in a fresh scope of kind `job`, with the dispatching scope's context values restored and no
// user. JavaScript cannot stop running code, so a timeout has two layers: at the job's timeout its signal aborts, and
// framework I/O in its scope stops with it; if the handler has still not returned QUEUE_TIMEOUT_GRACE later, the
// attempt is given up as hung, and the worker stops (the caller decides how). Every attempt is traced on
// `mimar:queue.job`.
import diagnostics from 'node:diagnostics_channel'
import { MimarError } from '../errors/index.ts'
import { type ContextKey, openScope, type ScopeApplication } from '../scope/index.ts'
import type { DurationInput } from '../support/index.ts'
import { humanize, milliseconds } from '../time/index.ts'
import type { AnyJob, JobContext } from './job.ts'

/** What `mimar:queue.job` publishes for each attempt. */
export interface QueueJobEvent {
    readonly connection: string
    readonly queue: string
    readonly name: string
    readonly id: string
    readonly attempt: number
    /** The dispatching trace the job carries, as a W3C traceparent, or null. */
    readonly traceparent: string | null
    /** How the attempt ended, set before the trace ends: done, released, failed, fail, timed-out or hung. */
    outcome?: AttemptOutcome['kind']
    /** What the attempt failed with, when it did. */
    failure?: unknown
}

/** Traces every job attempt: subscribe with `diagnostics.tracingChannel('mimar:queue.job')`. */
export const queueJobChannel = diagnostics.tracingChannel<QueueJobEvent>('mimar:queue.job')

/** The error a job's signal aborts with at its timeout, and the error recorded for an attempt that timed out. */
export class JobTimeoutError extends MimarError {
    constructor(job: string, timeout: number, hung = false) {
        super(
            'E_JOB_TIMEOUT',
            hung
                ? `The job "${job}" was still running ${humanize(`${timeout}ms`, { exact: true })} after it started, past its timeout and QUEUE_TIMEOUT_GRACE, so its worker stops. A job that blocks the event loop or ignores job.signal belongs on a queue of its own with --concurrency=1, or in a worker_threads task.`
                : `The job "${job}" ran past its timeout of ${humanize(`${timeout}ms`, { exact: true })}.`,
        )
    }
}

/** The error of `job.fail()` when it is given none. */
export class JobFailedError extends MimarError {
    constructor(job: string) {
        super('E_JOB_FAILED', `The job "${job}" failed itself with job.fail().`)
    }
}

export type AttemptOutcome =
    | { readonly kind: 'done' }
    /** `job.release(delay)`: back on the queue, not counted as an error. */
    | { readonly kind: 'released'; readonly delay: number }
    /** The handler threw. */
    | { readonly kind: 'failed'; readonly error: unknown }
    /** `job.fail(error)`: failed for good, without retries. */
    | { readonly kind: 'fail'; readonly error: unknown }
    /** The handler ended after its timeout aborted its signal. */
    | { readonly kind: 'timed-out'; readonly error: JobTimeoutError }
    /** The handler had not ended a grace period after its timeout; it is still running. */
    | { readonly kind: 'hung'; readonly error: JobTimeoutError }

export interface Attempt {
    readonly app: ScopeApplication
    readonly job: AnyJob
    readonly id: string
    readonly payload: unknown
    readonly attempt: number
    readonly queue: string
    readonly connection: string
    /** The batch the job belongs to or is a callback of, or null. */
    readonly batchId?: string | null
    readonly values: Iterable<[ContextKey<unknown>, unknown]>
    readonly hidden: Iterable<[ContextKey<unknown>, unknown]>
    /** Milliseconds after the timeout before the attempt is given up as hung. */
    readonly grace: number
    /** Aborts the attempt's signal from outside: the worker is stopping. */
    readonly stop?: AbortSignal
    /** Called when the attempt starts and ends, with the real time by which it must end (timeout plus grace), or null. */
    readonly deadline?: (at: number | null) => void
    /** The dispatching trace, from the job's envelope. */
    readonly traceparent?: string | null
}

function composed(job: AnyJob, context: JobContext, payload: unknown): () => Promise<void> {
    let run = async () => {
        await job.handle(payload, context)
    }
    for (const middleware of [...job.middleware].reverse()) {
        const next = run
        run = async () => {
            await middleware(context, next, payload)
        }
    }
    return run
}

/** Runs one attempt and says how it ended. Never throws for the job's own errors. */
export function runAttempt(attempt: Attempt): Promise<AttemptOutcome> {
    const event: QueueJobEvent = {
        connection: attempt.connection,
        queue: attempt.queue,
        name: attempt.job.name,
        id: attempt.id,
        attempt: attempt.attempt,
        traceparent: attempt.traceparent ?? null,
    }
    const run = async () => {
        const outcome = await attemptOnce(attempt)
        event.outcome = outcome.kind
        if ('error' in outcome) event.failure = outcome.error
        return outcome
    }
    return queueJobChannel.hasSubscribers ? queueJobChannel.tracePromise(run, event) : run()
}

async function attemptOnce(attempt: Attempt): Promise<AttemptOutcome> {
    const { job } = attempt
    const controller = new AbortController()
    const timeoutError = new JobTimeoutError(job.name, job.timeout)
    const onStop = () => controller.abort(attempt.stop?.reason)
    if (attempt.stop?.aborted) controller.abort(attempt.stop.reason)
    else attempt.stop?.addEventListener('abort', onStop, { once: true })
    const timer = setTimeout(() => controller.abort(timeoutError), job.timeout)
    attempt.deadline?.(Temporal.Now.instant().epochMilliseconds + job.timeout + attempt.grace)

    const scope = openScope(attempt.app, 'job', { signal: controller.signal, values: attempt.values, hidden: attempt.hidden })
    let released: number | null = null
    let failure: { error: unknown } | null = null
    const context: JobContext = Object.freeze({
        id: attempt.id,
        name: job.name,
        attempt: attempt.attempt,
        maxTries: job.tries,
        queue: attempt.queue,
        connection: attempt.connection,
        batchId: attempt.batchId ?? null,
        signal: scope.scope.signal,
        release(delay: DurationInput = '0s') {
            released = milliseconds(delay)
        },
        fail(error?: unknown) {
            failure = { error: error ?? new JobFailedError(job.name) }
        },
    })

    let hungTimer: ReturnType<typeof setTimeout> | undefined
    const hung = new Promise<'hung'>((resolve) => {
        hungTimer = setTimeout(() => resolve('hung'), job.timeout + attempt.grace)
    })
    const handled = scope
        .run(() => composed(job, context, attempt.payload)())
        .then(
            () => ({ error: null as unknown, threw: false }),
            (error: unknown) => ({ error, threw: true }),
        )
    const ended = await Promise.race([handled, hung])
    clearTimeout(timer)
    clearTimeout(hungTimer)
    attempt.stop?.removeEventListener('abort', onStop)
    attempt.deadline?.(null)
    if (ended === 'hung') {
        // The handler is still running and cannot be stopped; its scope's deferred work is not run.
        if (!controller.signal.aborted) controller.abort(timeoutError)
        return { kind: 'hung', error: new JobTimeoutError(job.name, job.timeout + attempt.grace, true) }
    }
    await scope.finish()
    const timedOut = controller.signal.reason === timeoutError
    if (failure !== null) return { kind: 'fail', error: (failure as { error: unknown }).error }
    if (ended.threw) return timedOut ? { kind: 'timed-out', error: timeoutError } : { kind: 'failed', error: ended.error }
    if (released !== null) return { kind: 'released', delay: released }
    if (timedOut) return { kind: 'timed-out', error: timeoutError }
    return { kind: 'done' }
}

/** Runs a job's `failed` hook in a scope of its own. Its error is reported, never thrown. */
export async function runFailedHook(
    app: ScopeApplication,
    job: AnyJob,
    payload: unknown,
    error: unknown,
    restore: { values: Iterable<[ContextKey<unknown>, unknown]>; hidden: Iterable<[ContextKey<unknown>, unknown]> },
): Promise<void> {
    if (job.failed === null) return
    const scope = openScope(app, 'job', restore)
    try {
        await scope.run(() => job.failed!(payload, error))
    } catch (hookError) {
        app.report(hookError, { during: `the failed() hook of the job "${job.name}"` })
    } finally {
        await scope.finish()
    }
}
