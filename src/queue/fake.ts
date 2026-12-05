// What `queue.fake()` returns: every job the application dispatched while it was on, with its payload and where it
// would have gone, and assertions about them. Faked jobs are not queued and do not run.
import assert from 'node:assert/strict'
import type { Envelope } from './envelope.ts'
import type { AnyJob, JobDefinition } from './job.ts'

/** A dispatch the fake caught. */
export interface DispatchedJob<P = unknown> {
    readonly job: JobDefinition<P>
    readonly payload: P
    /** The id `dispatch` returned. */
    readonly id: string
    readonly connection: string
    readonly queue: string
    /** Milliseconds. */
    readonly delay: number
}

function times(count: number): string {
    return count === 1 ? 'once' : `${count} times`
}

/** Captures dispatched jobs instead of queueing them, for one application. */
export class QueueFake {
    readonly jobs: DispatchedJob[] = []

    /** Records a dispatch. Called by the queue manager. */
    record(job: AnyJob, envelope: Envelope, where: { connection: string; queue: string; delay: number }): void {
        this.jobs.push({ job, payload: envelope.payload, id: envelope.id, ...where })
    }

    /** The dispatches of `job` (that match `predicate`), in the order they were made. */
    dispatched<P>(job: JobDefinition<P>, predicate?: (payload: P, dispatch: DispatchedJob<P>) => boolean): DispatchedJob<P>[] {
        return (this.jobs as DispatchedJob<P>[]).filter(
            (dispatch) => dispatch.job === job && (predicate === undefined || predicate(dispatch.payload, dispatch)),
        )
    }

    #summary(): string {
        if (this.jobs.length === 0) return 'Nothing was dispatched.'
        return `Dispatched: ${this.jobs.map((dispatch) => `${dispatch.job.name} on ${dispatch.connection}/${dispatch.queue}`).join('; ')}.`
    }

    /** Fails unless `job` was dispatched (with a payload that matches `predicate`). */
    assertDispatched<P>(job: JobDefinition<P>, predicate?: (payload: P, dispatch: DispatchedJob<P>) => boolean): void {
        if (this.dispatched(job, predicate).length > 0) return
        const some = this.dispatched(job).length
        assert.fail(
            predicate !== undefined && some > 0
                ? `The job "${job.name}" was dispatched ${times(some)}, but no payload matched the check. ${this.#summary()}`
                : `Expected the job "${job.name}" to be dispatched, but it was not. ${this.#summary()}`,
        )
    }

    /** Fails unless `job` was dispatched exactly `count` times. */
    assertDispatchedTimes<P>(job: JobDefinition<P>, count: number): void {
        const dispatched = this.dispatched(job).length
        if (dispatched !== count) {
            assert.fail(`Expected the job "${job.name}" to be dispatched ${times(count)}, but it was dispatched ${times(dispatched)}.`)
        }
    }

    /** Fails when `job` was dispatched (with a payload that matches `predicate`). */
    assertNotDispatched<P>(job: JobDefinition<P>, predicate?: (payload: P, dispatch: DispatchedJob<P>) => boolean): void {
        const found = this.dispatched(job, predicate)
        if (found.length > 0) {
            assert.fail(`Expected the job "${job.name}" not to be dispatched, but it was dispatched ${times(found.length)}.`)
        }
    }

    /** Fails when any job was dispatched. */
    assertNothingDispatched(): void {
        if (this.jobs.length > 0) assert.fail(`Expected no job to be dispatched. ${this.#summary()}`)
    }
}
