import type { Envelope } from './envelope.ts';
import type { AnyJob, AnyJobCall, JobDefinition } from './job.ts';
/** A dispatch the fake caught. */
export interface DispatchedJob<P = unknown> {
    readonly job: JobDefinition<P>;
    readonly payload: P;
    /** The id `dispatch` returned. */
    readonly id: string;
    readonly connection: string;
    readonly queue: string;
    /** Milliseconds. */
    readonly delay: number;
}
/** A chain the fake caught. */
export interface DispatchedChain {
    readonly jobs: readonly AnyJobCall[];
    readonly catchJob: AnyJobCall | null;
    /** Where its first job would have gone. */
    readonly connection: string;
    readonly queue: string;
    /** Milliseconds before its first job. */
    readonly delay: number;
}
/** A batch the fake caught. */
export interface DispatchedBatch {
    readonly id: string;
    readonly name: string;
    readonly jobs: readonly AnyJobCall[];
    readonly thenJob: AnyJobCall | null;
    readonly catchJob: AnyJobCall | null;
    readonly finallyJob: AnyJobCall | null;
    readonly allowFailures: boolean;
}
/** Captures dispatched jobs instead of queueing them, for one application. */
export declare class QueueFake {
    #private;
    readonly jobs: DispatchedJob[];
    readonly chains: DispatchedChain[];
    readonly batches: DispatchedBatch[];
    /** Records a dispatch. Called by the queue manager. */
    record(job: AnyJob, envelope: Envelope, where: {
        connection: string;
        queue: string;
        delay: number;
    }): void;
    /** Records a chain. Called by the queue manager. */
    recordChain(chain: DispatchedChain): void;
    /** Records a batch. Called by the queue manager. */
    recordBatch(batch: DispatchedBatch): void;
    /** The dispatches of `job` (that match `predicate`), in the order they were made. */
    dispatched<P>(job: JobDefinition<P>, predicate?: (payload: P, dispatch: DispatchedJob<P>) => boolean): DispatchedJob<P>[];
    /** Fails unless `job` was dispatched (with a payload that matches `predicate`). */
    assertDispatched<P>(job: JobDefinition<P>, predicate?: (payload: P, dispatch: DispatchedJob<P>) => boolean): void;
    /** Fails unless `job` was dispatched exactly `count` times. */
    assertDispatchedTimes<P>(job: JobDefinition<P>, count: number): void;
    /** Fails when `job` was dispatched (with a payload that matches `predicate`). */
    assertNotDispatched<P>(job: JobDefinition<P>, predicate?: (payload: P, dispatch: DispatchedJob<P>) => boolean): void;
    /** Fails when any job, chain or batch was dispatched. */
    assertNothingDispatched(): void;
    /**
     * Fails unless a chain of these jobs, in this order, was dispatched: `assertChained([Transcode, Publish])`. Give
     * `Job.with(payload)` to check a payload too.
     */
    assertChained(jobs: readonly (AnyJob | AnyJobCall)[]): void;
    /** Fails unless a batch (that matches `predicate`) was dispatched: `assertBatched((batch) => batch.jobs.length === 3)`. */
    assertBatched(predicate?: (batch: DispatchedBatch) => boolean): void;
}
