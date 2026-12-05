import type { Envelope } from './envelope.ts';
import type { AnyJob, JobDefinition } from './job.ts';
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
/** Captures dispatched jobs instead of queueing them, for one application. */
export declare class QueueFake {
    #private;
    readonly jobs: DispatchedJob[];
    /** Records a dispatch. Called by the queue manager. */
    record(job: AnyJob, envelope: Envelope, where: {
        connection: string;
        queue: string;
        delay: number;
    }): void;
    /** The dispatches of `job` (that match `predicate`), in the order they were made. */
    dispatched<P>(job: JobDefinition<P>, predicate?: (payload: P, dispatch: DispatchedJob<P>) => boolean): DispatchedJob<P>[];
    /** Fails unless `job` was dispatched (with a payload that matches `predicate`). */
    assertDispatched<P>(job: JobDefinition<P>, predicate?: (payload: P, dispatch: DispatchedJob<P>) => boolean): void;
    /** Fails unless `job` was dispatched exactly `count` times. */
    assertDispatchedTimes<P>(job: JobDefinition<P>, count: number): void;
    /** Fails when `job` was dispatched (with a payload that matches `predicate`). */
    assertNotDispatched<P>(job: JobDefinition<P>, predicate?: (payload: P, dispatch: DispatchedJob<P>) => boolean): void;
    /** Fails when any job was dispatched. */
    assertNothingDispatched(): void;
}
