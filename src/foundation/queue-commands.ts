// The queue commands: queue:work, the worker; queue:restart; failed jobs (queue:failed, queue:retry, queue:forget,
// queue:flush, queue:prune-failed); batches (queue:prune-batches); and queues (queue:clear, queue:pause,
// queue:continue, queue:monitor).
import { CacheManager } from '../cache/index.ts'
import { arg, defineCommand, flag } from '../console/index.ts'
import { QueueManager } from '../queue/index.ts'
import { currentApplication } from '../scope/index.ts'
import type { Application } from './application.ts'

function application(command: string): Application {
    return currentApplication(command) as Application
}

function manager(command: string): QueueManager {
    return application(command).resolve(QueueManager)
}

/** A warning when the queue's cache is per process, so a signal from this command cannot reach the workers. */
function sharedCacheWarning(command: string): string | null {
    const store = application(command).resolve(CacheManager).config.store
    if (store !== 'memory' && store !== 'null') return null
    return `CACHE_STORE is "${store}", which each process keeps to itself, so workers in other processes will not see this. Use a shared store (database, file or redis).`
}

const connectionFlag = () => flag.string('The queue connection. Default: QUEUE_CONNECTION.').optional()

function names(list: string | undefined): string[] {
    return (list ?? '')
        .split(',')
        .map((name) => name.trim())
        .filter((name) => name !== '')
}

const work = defineCommand({
    name: 'queue:work',
    longRunning: true,
    description: 'Run queued jobs until stopped (Ctrl+C, SIGTERM or queue:restart).',
    args: { connection: arg.string('The queue connection. Default: QUEUE_CONNECTION.').optional() },
    flags: {
        queue: flag.string("The queues to work, first names first: --queue=high,default. Default: the connection's queue.").optional(),
        concurrency: flag.number('Jobs to run at once, as async tasks in this process.').default(1),
        sleep: flag.number('Seconds to wait when the queues are empty.').default(3),
        'max-jobs': flag.number('Stop after this many jobs.').optional(),
        'max-time': flag.number('Stop after this many seconds.').optional(),
        'stop-when-empty': flag.boolean('Stop when the queues are empty.'),
    },
    async run({ args, flags, io }) {
        const app = application('queue:work')
        const queues = app.resolve(QueueManager)
        const connection = args.connection ?? queues.config.default
        if (queues.isSync(connection)) {
            io.error(
                `The queue connection "${connection}" is sync: its jobs run when they are dispatched, so there is nothing to work. Set QUEUE_CONNECTION to database (or redis) to queue them.`,
            )
            return 1
        }
        const list = names(flags.queue)
        const shown = list.length > 0 ? list : [queues.defaultQueue(connection)]
        io.line(
            `Working ${shown.length === 1 ? `the queue "${shown[0]}"` : `the queues ${shown.map((name) => `"${name}"`).join(', ')}`} on the ${connection} connection (Ctrl+C to stop).`,
        )
        const result = await app.work({
            connection,
            queues: list,
            concurrency: flags.concurrency,
            sleep: flags.sleep * 1000,
            ...(flags['max-jobs'] !== undefined ? { maxJobs: flags['max-jobs'] } : {}),
            ...(flags['max-time'] !== undefined ? { maxTime: flags['max-time'] * 1000 } : {}),
            stopWhenEmpty: flags['stop-when-empty'],
            signal: io.signal,
            log: (line) => io.line(line),
        })
        const why = {
            signal: 'asked to stop',
            restart: 'queue:restart was called',
            'max-jobs': `it took ${result.processed} jobs (--max-jobs)`,
            'max-time': 'its time was up (--max-time)',
            empty: 'the queues are empty',
            hung: 'a job hung',
        }[result.stop]
        io.line(`The worker stopped: ${why}.`)
        return result.stop === 'hung' ? 1 : 0
    },
})

const restart = defineCommand({
    name: 'queue:restart',
    description: 'Ask every worker to stop after its current jobs, for its supervisor to start it on the new code.',
    async run({ io }) {
        await manager('queue:restart').restart()
        io.success('Workers will stop after their current jobs.')
        const warning = sharedCacheWarning('queue:restart')
        if (warning !== null) io.warn(warning)
    },
})

function firstLine(text: string): string {
    const line = text.split('\n')[0] ?? ''
    return line.length > 100 ? `${line.slice(0, 99)}…` : line
}

const failed = defineCommand({
    name: 'queue:failed',
    description: 'List the jobs that failed for good, the most recent first.',
    flags: { json: flag.boolean('Write JSON, for tools and agents.') },
    async run({ flags, io }) {
        const jobs = await manager('queue:failed').failed().all()
        if (flags.json) {
            io.json(jobs.map((job) => ({ ...job, failedAt: job.failedAt.toString() })))
            return
        }
        if (jobs.length === 0) {
            io.info('No job has failed.')
            return
        }
        io.table(
            ['ID', 'Job', 'Connection', 'Queue', 'Failed at', 'Error'],
            jobs.map((job) => [
                job.id,
                job.name,
                job.connection,
                job.queue,
                job.failedAt.toString({ smallestUnit: 'second' }),
                firstLine(job.exception),
            ]),
        )
        io.line(`Run "npx mimar queue:retry <id>" (or "all") to queue a job again.`)
    },
})

const retry = defineCommand({
    name: 'queue:retry',
    description: 'Queue failed jobs again: one by id, several, or all.',
    args: { ids: arg.string('The failed job ids, separated by commas, or "all".') },
    async run({ args, io }) {
        const queues = manager('queue:retry')
        const ids = args.ids === 'all' ? (await queues.failed().all()).map((job) => job.id).reverse() : names(args.ids)
        let missing = 0
        for (const id of ids) {
            if (await queues.retry(id)) io.success(`Queued the failed job ${id} again.`)
            else {
                missing++
                io.error(`There is no failed job ${id}. Run "npx mimar queue:failed" to list them.`)
            }
        }
        if (ids.length === 0) io.info('No job has failed.')
        return missing > 0 ? 1 : 0
    },
})

const forget = defineCommand({
    name: 'queue:forget',
    description: 'Delete the record of a failed job.',
    args: { id: arg.string('The failed job id.') },
    async run({ args, io }) {
        if (await manager('queue:forget').failed().forget(args.id)) {
            io.success(`Forgot the failed job ${args.id}.`)
            return 0
        }
        io.error(`There is no failed job ${args.id}.`)
        return 1
    },
})

const flush = defineCommand({
    name: 'queue:flush',
    description: 'Delete the records of every failed job.',
    flags: { force: flag.boolean('Run in production without asking.') },
    async run({ io }) {
        if (!(await io.confirmInProduction('This deletes every failed job record.'))) return 1
        const removed = await manager('queue:flush').failed().flush()
        io.success(`Deleted ${removed} failed job ${removed === 1 ? 'record' : 'records'}.`)
        return 0
    },
})

const pruneFailed = defineCommand({
    name: 'queue:prune-failed',
    description: 'Delete the records of jobs that failed more than --hours ago.',
    flags: { hours: flag.number('How old a record must be to go, in hours.').default(24) },
    async run({ flags, io }) {
        const queues = manager('queue:prune-failed')
        const before = queues.clock.now().subtract({ hours: flags.hours })
        const removed = await queues.failed().prune(before)
        io.success(`Deleted ${removed} failed job ${removed === 1 ? 'record' : 'records'} older than ${flags.hours} hours.`)
    },
})

const pruneBatches = defineCommand({
    name: 'queue:prune-batches',
    description: 'Delete the records of batches that finished more than --hours ago, and, if asked, of old unfinished or cancelled ones.',
    flags: {
        hours: flag.number('How long ago a batch must have finished to go, in hours.').default(24),
        unfinished: flag.number('Also delete unfinished batches created more than this many hours ago.').optional(),
        cancelled: flag.number('Also delete cancelled batches created more than this many hours ago.').optional(),
    },
    async run({ flags, io }) {
        const queues = manager('queue:prune-batches')
        const now = queues.clock.now()
        const removed = await queues.batches().prune({
            finished: now.subtract({ hours: flags.hours }),
            ...(flags.unfinished === undefined ? {} : { unfinished: now.subtract({ hours: flags.unfinished }) }),
            ...(flags.cancelled === undefined ? {} : { cancelled: now.subtract({ hours: flags.cancelled }) }),
        })
        io.success(`Deleted ${removed} batch ${removed === 1 ? 'record' : 'records'}.`)
    },
})

const clear = defineCommand({
    name: 'queue:clear',
    description: 'Delete the jobs waiting on a queue. Jobs running are left to finish.',
    args: { queue: arg.string("The queue. Default: the connection's queue.").optional() },
    flags: { connection: connectionFlag(), force: flag.boolean('Run in production without asking.') },
    async run({ args, flags, io }) {
        const queues = manager('queue:clear')
        const connection = flags.connection ?? queues.config.default
        const queue = args.queue ?? queues.defaultQueue(connection)
        if (!(await io.confirmInProduction(`This deletes every job waiting on the queue "${queue}".`))) return 1
        const removed = await queues.driver(connection).clear(queue)
        io.success(`Deleted ${removed} ${removed === 1 ? 'job' : 'jobs'} from the queue "${queue}" on the ${connection} connection.`)
        return 0
    },
})

const pause = defineCommand({
    name: 'queue:pause',
    description: 'Stop workers from taking jobs from a queue, until queue:continue. Jobs can still be dispatched to it.',
    args: { queue: arg.string("The queue. Default: the connection's queue.").optional() },
    flags: { connection: connectionFlag() },
    async run({ args, flags, io }) {
        const queues = manager('queue:pause')
        const connection = flags.connection ?? queues.config.default
        const queue = args.queue ?? queues.defaultQueue(connection)
        await queues.pause(connection, queue)
        io.success(`Paused the queue "${queue}" on the ${connection} connection.`)
        const warning = sharedCacheWarning('queue:pause')
        if (warning !== null) io.warn(warning)
    },
})

const resume = defineCommand({
    name: 'queue:continue',
    description: 'Let workers take jobs from a paused queue again.',
    args: { queue: arg.string("The queue. Default: the connection's queue.").optional() },
    flags: { connection: connectionFlag() },
    async run({ args, flags, io }) {
        const queues = manager('queue:continue')
        const connection = flags.connection ?? queues.config.default
        const queue = args.queue ?? queues.defaultQueue(connection)
        await queues.resume(connection, queue)
        io.success(`Workers take jobs from the queue "${queue}" on the ${connection} connection again.`)
    },
})

const monitor = defineCommand({
    name: 'queue:monitor',
    description: 'Show how many jobs each queue holds, and whether it is paused.',
    args: {
        queues: arg
            .string("The queues, separated by commas; connection:queue names another connection. Default: the connection's queue.")
            .optional(),
    },
    flags: { json: flag.boolean('Write JSON, for tools and agents.') },
    async run({ args, flags, io }) {
        const queues = manager('queue:monitor')
        const wanted = names(args.queues)
        const pairs = (wanted.length > 0 ? wanted : [queues.defaultQueue(queues.config.default)]).map((name) => {
            const at = name.indexOf(':')
            return at === -1
                ? { connection: queues.config.default, queue: name }
                : { connection: name.slice(0, at), queue: name.slice(at + 1) }
        })
        const rows = []
        for (const { connection, queue } of pairs) {
            const size = queues.isSync(connection) ? 0 : await queues.driver(connection).size(queue)
            rows.push({ connection, queue, size, paused: await queues.isPaused(connection, queue) })
        }
        if (flags.json) {
            io.json(rows)
            return
        }
        io.table(
            ['Connection', 'Queue', 'Jobs', 'Status'],
            rows.map((row) => [row.connection, row.queue, row.size, row.paused ? 'paused' : 'running']),
        )
    },
})

export const queueCommands = Object.freeze([
    work,
    restart,
    failed,
    retry,
    forget,
    flush,
    pruneFailed,
    pruneBatches,
    clear,
    pause,
    resume,
    monitor,
])
