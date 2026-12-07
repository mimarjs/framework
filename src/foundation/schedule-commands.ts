// The schedule commands: schedule:run, which cron calls every minute; schedule:work, the long-running loop for
// containers and development; schedule:list; and schedule:test, which runs one task now.
import { CacheManager } from '../cache/index.ts'
import { arg, defineCommand, type Io } from '../console/index.ts'
import { type ScheduledTaskInfo, Scheduler } from '../schedule/index.ts'
import { currentApplication } from '../scope/index.ts'
import { formatList } from '../support/index.ts'
import { humanize } from '../time/index.ts'
import type { Application } from './application.ts'

function application(command: string): Application {
    return currentApplication(command) as Application
}

const none = 'There are no scheduled tasks. Add them in app/console/schedule.ts with defineSchedule().'

/**
 * A warning when the locks of withoutOverlapping() and onOneServer() are kept where other runs cannot see them:
 * `memory` in each process (schedule:run is a new process every minute), `file` on each server.
 */
function lockWarning(app: Application, tasks: readonly ScheduledTaskInfo[], loop: boolean): string | null {
    const store = app.resolve(CacheManager).config.store
    const oneServer = tasks.some((task) => task.onOneServer)
    const overlap = tasks.some((task) => task.withoutOverlapping)
    if ((store === 'memory' || store === 'null') && (oneServer || (overlap && !loop))) {
        return `CACHE_STORE is "${store}", which each process keeps to itself, so ${oneServer ? 'onOneServer()' : 'withoutOverlapping()'} cannot see the locks other runs take. Use a shared store (database or redis).`
    }
    if (store === 'file' && oneServer) {
        return 'CACHE_STORE is "file", which each server keeps to itself, so onOneServer() cannot see the locks other servers take. Use a shared store (database or redis).'
    }
    return null
}

function warn(io: Io, app: Application, tasks: readonly ScheduledTaskInfo[], loop: boolean): void {
    const warning = lockWarning(app, tasks, loop)
    if (warning !== null) io.warn(warning)
}

const run = defineCommand({
    name: 'schedule:run',
    description: 'Run the scheduled tasks due this minute. Cron calls it every minute.',
    async run({ io }) {
        const app = application('schedule:run')
        const scheduler = app.resolve(Scheduler)
        const tasks = scheduler.tasks()
        if (tasks.length === 0) {
            io.line(none)
            return 0
        }
        warn(io, app, tasks, false)
        const outcomes = await scheduler.runMinute(app.clock.now(), { signal: io.signal, log: (line) => io.line(line) })
        if (outcomes.length === 0) io.line('No scheduled tasks are due.')
        return outcomes.some((outcome) => outcome.status === 'failed') ? 1 : 0
    },
})

const work = defineCommand({
    name: 'schedule:work',
    longRunning: true,
    description: 'Run the scheduled tasks every minute until stopped (Ctrl+C or SIGTERM), for containers and development.',
    async run({ io }) {
        const app = application('schedule:work')
        const scheduler = app.resolve(Scheduler)
        const tasks = scheduler.tasks()
        if (tasks.length === 0) {
            io.line(none)
            return 0
        }
        warn(io, app, tasks, true)
        io.line('Running the schedule every minute (Ctrl+C to stop).')
        const stamp = () => app.clock.now().toZonedDateTimeISO(app.timeZone).toPlainTime().toString({ smallestUnit: 'second' })
        await scheduler.work({ signal: io.signal, log: (line) => io.line(`${stamp()} ${line}`) })
        io.line('The schedule stopped.')
        return 0
    },
})

const list = defineCommand({
    name: 'schedule:list',
    description: 'List the scheduled tasks, with when each next runs.',
    async run({ io }) {
        const app = application('schedule:list')
        const scheduler = app.resolve(Scheduler)
        const tasks = scheduler.tasks()
        if (tasks.length === 0) {
            io.line(none)
            return 0
        }
        warn(io, app, tasks, false)
        const now = app.clock.now()
        io.table(
            ['Runs', 'Task', 'Next run'],
            tasks.map((task) => {
                const every =
                    task.repeatSeconds === null ? '' : ` every ${task.repeatSeconds === 1 ? 'second' : `${task.repeatSeconds} seconds`}`
                const zone = task.timeZone === app.timeZone ? '' : ` (${task.timeZone})`
                const notes = [task.withoutOverlapping ? 'without overlapping' : '', task.onOneServer ? 'on one server' : ''].filter(
                    Boolean,
                )
                const next = scheduler.next(task.name, now)
                const when =
                    next === null
                        ? 'never'
                        : `${next.toPlainDateTime().toString({ smallestUnit: 'minute' }).replace('T', ' ')} (in ${humanize(`${Math.max(next.epochMilliseconds - now.epochMilliseconds, 0)}ms`)})`
                return [`${task.expression}${every}${zone}`, `${task.name}${notes.length > 0 ? ` (${notes.join(', ')})` : ''}`, when]
            }),
        )
        return 0
    },
})

const test = defineCommand({
    name: 'schedule:test',
    description: 'Run one scheduled task now, whatever its frequency and constraints.',
    args: { name: arg.string('The task, as schedule:list names it.').optional() },
    async run({ args, io }) {
        const app = application('schedule:test')
        const scheduler = app.resolve(Scheduler)
        const names = scheduler.tasks().map((task) => task.name)
        if (names.length === 0) {
            io.line(none)
            return 0
        }
        if (args.name === undefined) {
            io.error(`Name the task to run: npx mimar schedule:test <name>. The tasks: ${formatList(names.map((name) => `"${name}"`))}.`)
            return 1
        }
        const outcome = await scheduler.test(args.name, { output: (text) => io.write(text) })
        if (outcome === null) {
            io.error(`There is no scheduled task named "${args.name}". The tasks: ${formatList(names.map((name) => `"${name}"`))}.`)
            return 1
        }
        if (outcome.status === 'ran') io.success(`Ran ${outcome.name} (${outcome.milliseconds} ms).`)
        else if (outcome.status === 'skipped') io.warn(`Skipped ${outcome.name}: ${outcome.reason}.`)
        else io.error(`${outcome.name} failed: ${outcome.reason}`)
        return outcome.status === 'failed' ? 1 : 0
    },
})

export const scheduleCommands = Object.freeze([run, work, list, test])
