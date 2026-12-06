import type { Batch, PendingBatch, PendingChain } from './batches.ts';
import type { QueueFake } from './fake.ts';
import type { FailedJobStore } from './failed.ts';
import type { AnyJob, AnyJobCall } from './job.ts';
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
    /**
     * Jobs that run one after another, each when the one before is done:
     * `await queue.chain([Transcode.with({ id }), Publish.with({ id })]).catch(Cleanup.with({ id })).dispatch()`.
     */
    chain: (jobs: readonly AnyJobCall[]) => PendingChain;
    /**
     * Jobs that run side by side, with their progress kept, and jobs to dispatch when they are done:
     * `const batch = await queue.batch(rows.map((row) => ImportRow.with(row))).then(ImportDone.with({ id })).dispatch()`.
     */
    batch: (jobs: readonly AnyJobCall[]) => PendingBatch;
    /** A batch as it stands now, or null: `(await queue.findBatch(id))?.progress`. */
    findBatch: (id: string) => Promise<Batch | null>;
    /** Queues several jobs at once: `await queue.bulk([A.with(a), B.with(b)])` gives their ids. */
    bulk: (jobs: readonly AnyJobCall[]) => Promise<(string | null)[]>;
}>;
