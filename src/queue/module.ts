// The `queue` helper: the current application's queue, for code that runs in its scope. Jobs are dispatched from
// their definitions (`ProcessPodcast.dispatch(…)`); this is for the rest: tables, sizes, pausing, failed jobs and the
// fake.
import { currentApplication } from '../scope/index.ts'
import { createQueueTables } from './database.ts'
import type { QueueFake } from './fake.ts'
import type { FailedJobStore } from './failed.ts'
import type { AnyJob } from './job.ts'
import { QueueManager } from './manager.ts'

function manager(helper: string): QueueManager {
    return currentApplication(helper).resolve(QueueManager)
}

function where(queues: QueueManager, queue: string | undefined, connection: string | undefined): [string, string] {
    const name = connection ?? queues.config.default
    return [name, queue ?? queues.defaultQueue(name)]
}

export const queue = Object.freeze({
    /**
     * Catches dispatched jobs instead of queueing them, for the rest of the test: `const queued = queue.fake()`, or
     * `queue.fake([ProcessPodcast])` to catch only some.
     */
    fake: (jobs?: readonly AnyJob[]): QueueFake => manager('queue.fake()').fake(jobs),
    /** Makes the `jobs`, `failed_jobs` and `job_batches` tables. Call it in a migration. */
    createTables: (): Promise<void> => createQueueTables(),
    /** The jobs waiting or running on a queue (the connection's queue, on QUEUE_CONNECTION, when omitted). */
    async size(queue?: string, connection?: string): Promise<number> {
        const queues = manager('queue.size()')
        const [name, on] = where(queues, queue, connection)
        return queues.driver(name).size(on)
    },
    /** Removes the jobs waiting on a queue; returns how many. Jobs running are left to finish. */
    async clear(queue?: string, connection?: string): Promise<number> {
        const queues = manager('queue.clear()')
        const [name, on] = where(queues, queue, connection)
        return queues.driver(name).clear(on)
    },
    /** Stops workers from taking jobs from a queue until `resume`. Dispatching to it still works. */
    async pause(queue?: string, connection?: string): Promise<void> {
        const queues = manager('queue.pause()')
        await queues.pause(...where(queues, queue, connection))
    },
    async resume(queue?: string, connection?: string): Promise<void> {
        const queues = manager('queue.resume()')
        await queues.resume(...where(queues, queue, connection))
    },
    async isPaused(queue?: string, connection?: string): Promise<boolean> {
        const queues = manager('queue.isPaused()')
        return queues.isPaused(...where(queues, queue, connection))
    },
    /** Asks every worker to stop after its current jobs, for its supervisor to start it on the new code. */
    restart: (): Promise<void> => manager('queue.restart()').restart(),
    /** The jobs that failed for good (QUEUE_FAILED_TABLE). */
    failed: (): FailedJobStore => manager('queue.failed()').failed(),
    /** Queues a failed job again; whether there was one with that id. */
    retry: (id: string): Promise<boolean> => manager('queue.retry()').retry(id),
})
