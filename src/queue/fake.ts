// What `queue.fake()` returns: every job, chain and batch the application dispatched while it was on, with payloads
// and where they would have gone, and assertions about them. Faked jobs are not queued and do not run.
import assert from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'
import type { Envelope } from './envelope.ts'
import type { AnyJob, AnyJobCall, JobDefinition } from './job.ts'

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

/** A chain the fake caught. */
export interface DispatchedChain {
    readonly jobs: readonly AnyJobCall[]
    readonly catchJob: AnyJobCall | null
    /** Where its first job would have gone. */
    readonly connection: string
    readonly queue: string
    /** Milliseconds before its first job. */
    readonly delay: number
}

/** A batch the fake caught. */
export interface DispatchedBatch {
    readonly id: string
    readonly name: string
    readonly jobs: readonly AnyJobCall[]
    readonly thenJob: AnyJobCall | null
    readonly catchJob: AnyJobCall | null
    readonly finallyJob: AnyJobCall | null
    readonly allowFailures: boolean
}

function times(count: number): string {
    return count === 1 ? 'once' : `${count} times`
}

/** Captures dispatched jobs instead of queueing them, for one application. */
export class QueueFake {
    readonly jobs: DispatchedJob[] = []
    readonly chains: DispatchedChain[] = []
    readonly batches: DispatchedBatch[] = []

    /** Records a dispatch. Called by the queue manager. */
    record(job: AnyJob, envelope: Envelope, where: { connection: string; queue: string; delay: number }): void {
        this.jobs.push({ job, payload: envelope.payload, id: envelope.id, ...where })
    }

    /** Records a chain. Called by the queue manager. */
    recordChain(chain: DispatchedChain): void {
        this.chains.push(chain)
    }

    /** Records a batch. Called by the queue manager. */
    recordBatch(batch: DispatchedBatch): void {
        this.batches.push(batch)
    }

    /** The dispatches of `job` (that match `predicate`), in the order they were made. */
    dispatched<P>(job: JobDefinition<P>, predicate?: (payload: P, dispatch: DispatchedJob<P>) => boolean): DispatchedJob<P>[] {
        return (this.jobs as DispatchedJob<P>[]).filter(
            (dispatch) => dispatch.job === job && (predicate === undefined || predicate(dispatch.payload, dispatch)),
        )
    }

    #summary(): string {
        const parts = [
            ...this.jobs.map((dispatch) => `${dispatch.job.name} on ${dispatch.connection}/${dispatch.queue}`),
            ...this.chains.map((chain) => `the chain ${chain.jobs.map((call) => call.job.name).join(' → ')}`),
            ...this.batches.map((batch) => `a batch${batch.name === '' ? '' : ` "${batch.name}"`} of ${batch.jobs.length} jobs`),
        ]
        return parts.length === 0 ? 'Nothing was dispatched.' : `Dispatched: ${parts.join('; ')}.`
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

    /** Fails when any job, chain or batch was dispatched. */
    assertNothingDispatched(): void {
        if (this.jobs.length + this.chains.length + this.batches.length > 0) {
            assert.fail(`Expected no job to be dispatched. ${this.#summary()}`)
        }
    }

    /**
     * Fails unless a chain of these jobs, in this order, was dispatched: `assertChained([Transcode, Publish])`. Give
     * `Job.with(payload)` to check a payload too.
     */
    assertChained(jobs: readonly (AnyJob | AnyJobCall)[]): void {
        const matches = (chain: DispatchedChain) =>
            chain.jobs.length === jobs.length &&
            jobs.every((expected, index) => {
                const call = chain.jobs[index]!
                if ('job' in expected && 'payload' in expected) {
                    return call.job === expected.job && isDeepStrictEqual(call.payload, expected.payload)
                }
                return call.job === expected
            })
        if (this.chains.some(matches)) return
        const names = jobs.map((expected) => ('job' in expected && 'payload' in expected ? expected.job.name : expected.name))
        assert.fail(`Expected the chain ${names.join(' → ')} to be dispatched, but it was not. ${this.#summary()}`)
    }

    /** Fails unless a batch (that matches `predicate`) was dispatched: `assertBatched((batch) => batch.jobs.length === 3)`. */
    assertBatched(predicate?: (batch: DispatchedBatch) => boolean): void {
        if (this.batches.some((batch) => predicate === undefined || predicate(batch))) return
        assert.fail(
            this.batches.length > 0 && predicate !== undefined
                ? `${times(this.batches.length) === 'once' ? 'A batch was' : `${this.batches.length} batches were`} dispatched, but none matched the check. ${this.#summary()}`
                : `Expected a batch to be dispatched, but none was. ${this.#summary()}`,
        )
    }
}
