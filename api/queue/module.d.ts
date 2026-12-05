import type { QueueFake } from './fake.ts';
import type { FailedJobStore } from './failed.ts';
import type { AnyJob } from './job.ts';
export declare const queue: Readonly<{
    /**
     * Catches dispatched jobs instead of queueing them, for the rest of the test: `const queued = queue.fake()`, or
     * `queue.fake([ProcessPodcast])` to catch only some.
     */
    fake: (jobs?: readonly AnyJob[]) => QueueFake;
    /** Makes the `jobs`, `failed_jobs` and `job_batches` tables. Call it in a migration. */
    createTables: () => Promise<void>;
    /** The jobs waiting or running on a queue (the connection's queue, on QUEUE_CONNECTION, when omitted). */
    size(queue?: string, connection?: string): Promise<number>;
    /** Removes the jobs waiting on a queue; returns how many. Jobs running are left to finish. */
    clear(queue?: string, connection?: string): Promise<number>;
    /** Stops workers from taking jobs from a queue until `resume`. Dispatching to it still works. */
    pause(queue?: string, connection?: string): Promise<void>;
    resume(queue?: string, connection?: string): Promise<void>;
    isPaused(queue?: string, connection?: string): Promise<boolean>;
    /** Asks every worker to stop after its current jobs, for its supervisor to start it on the new code. */
    restart: () => Promise<void>;
    /** The jobs that failed for good (QUEUE_FAILED_TABLE). */
    failed: () => FailedJobStore;
    /** Queues a failed job again; whether there was one with that id. */
    retry: (id: string) => Promise<boolean>;
}>;
