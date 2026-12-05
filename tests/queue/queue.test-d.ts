// The queue's types: the payload a job's handle() declares is the payload dispatch() takes, in the fake's assertions
// and in its middleware; a job without a payload is dispatched with none; drivers register on the registrar.
import type { Registrar } from '../../src/foundation/provider.ts'
import {
    type Batch,
    defineJob,
    type JobCall,
    type JobPayload,
    type QueueDriverFactory,
    queue,
    withoutOverlapping,
} from '../../src/queue/index.ts'
import { assertTrue, type Equal } from '../../src/support/index.ts'

const ProcessPodcast = defineJob({
    name: 'podcasts.process',
    uniqueFor: '10 minutes',
    async handle(payload: { podcastId: number; force?: boolean }, job) {
        assertTrue<Equal<typeof job.attempt, number>>()
        assertTrue<Equal<typeof job.signal, AbortSignal>>()
        void payload
    },
    // After handle(), the options that read the payload get its type.
    uniqueBy: (payload) => payload.podcastId,
    middleware: [withoutOverlapping((payload) => payload.podcastId)],
    failed(payload, error) {
        assertTrue<Equal<typeof payload, { podcastId: number; force?: boolean }>>()
        assertTrue<Equal<typeof error, unknown>>()
    },
})

// Before it, they say the type themselves.
const Annotated = defineJob({
    name: 'annotated',
    uniqueBy: (payload: { id: number }) => payload.id,
    handle(payload: { id: number }, job) {
        void payload
        void job
    },
})

const Cleanup = defineJob({ name: 'cleanup', handle() {} })
const Nightly = defineJob({ name: 'nightly', handle(_payload: null) {} })

async function check(registrar: Registrar, factory: QueueDriverFactory) {
    assertTrue<Equal<JobPayload<typeof ProcessPodcast>, { podcastId: number; force?: boolean }>>()

    // dispatch() takes the payload handle() declares, and gives the job's id (null when a unique job is skipped).
    const id = await ProcessPodcast.dispatch({ podcastId: 1 }).onQueue('media').delay('5 minutes')
    assertTrue<Equal<typeof id, string | null>>()
    // @ts-expect-error: the payload is required
    ProcessPodcast.dispatch()
    // @ts-expect-error: podcastId is a number
    ProcessPodcast.dispatch({ podcastId: '1' })
    // @ts-expect-error: no such field
    ProcessPodcast.dispatch({ podcastId: 1, extra: true })
    await ProcessPodcast.dispatchSync({ podcastId: 1 })
    await Annotated.dispatch({ id: 1 })

    // A job that takes no payload, or null, is dispatched without one.
    await Cleanup.dispatch()
    await Nightly.dispatch()

    // The fake's checks see the payload's type.
    const queued = queue.fake()
    queued.assertDispatched(ProcessPodcast, (payload) => payload.podcastId === 1)
    // @ts-expect-error: the payload has no title
    queued.assertDispatched(ProcessPodcast, (payload) => payload.title === 'x')

    // Job.with() takes the payload dispatch() takes, for chains, batches and bulk dispatch.
    const call = ProcessPodcast.with({ podcastId: 1 })
    assertTrue<Equal<typeof call, JobCall<{ podcastId: number; force?: boolean }>>>()
    // @ts-expect-error: podcastId is a number
    ProcessPodcast.with({ podcastId: '1' })
    const first = await queue.chain([call, Cleanup.with(), Nightly.with()]).catch(Cleanup.with()).onQueue('media').dispatch()
    assertTrue<Equal<typeof first, string | null>>()
    const batch = await queue.batch([call]).name('podcasts').then(Cleanup.with()).allowFailures().dispatch()
    assertTrue<Equal<typeof batch, Batch>>()
    assertTrue<Equal<typeof batch.progress, number>>()
    assertTrue<Equal<Awaited<ReturnType<typeof queue.findBatch>>, Batch | null>>()
    assertTrue<Equal<Awaited<ReturnType<typeof queue.bulk>>, (string | null)[]>>()
    // @ts-expect-error: a batch is not a promise; dispatch() is.
    await queue.batch([call])
    queued.assertChained([ProcessPodcast, Cleanup])
    queued.assertBatched((pending) => pending.jobs.length === 1)

    registrar.queue().extend('custom', factory)
}

void check
