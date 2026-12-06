// The schedule: `defineSchedule((schedule) => { … })` in app/console/schedule.ts, found at boot. The callback runs
// when the application boots, so it can read configuration; the tasks it adds are fixed from then on.
import { type AnyCommand, isCommand } from '../console/index.ts'
import { isJob, type JobDefinition, type PayloadArgs } from '../queue/index.ts'
import { InvalidScheduleError, newTaskState, ScheduledTask, type TaskState } from './task.ts'

const scheduleBrand = Symbol.for('mimar.schedule')

/** What a schedule's callback adds tasks with. */
export interface Schedule {
    /** Runs a command made by defineCommand, with its arguments and flags: `command(sendReminders, { args: ['--force'] })`. */
    command(command: AnyCommand, options?: { readonly args?: readonly string[] }): ScheduledTask
    /** Dispatches a job, with its payload, to its queue. */
    job<P>(job: JobDefinition<P>, ...payload: PayloadArgs<P>): ScheduledTask
    /** Runs a function. The name keys its locks and shows in `schedule:list`. */
    call(name: string, run: () => unknown): ScheduledTask
    /** Runs a program, without a shell: `exec('pg_dump', ['--file', path])`. It runs in the application's folder. */
    exec(file: string, args?: readonly string[]): ScheduledTask
}

/** A schedule, made by defineSchedule: export it from app/console/schedule.ts, or add it with app.add() in a provider. */
export interface ScheduleDefinition {
    readonly [scheduleBrand]: true
    readonly define: (schedule: Schedule) => void
}

/**
 * Defines the application's scheduled tasks:
 *
 * ```ts
 * export const schedule = defineSchedule((schedule) => {
 *     schedule.command(pruneSessions).daily()
 *     schedule.call('refresh-rates', refreshRates).everyFiveMinutes().withoutOverlapping()
 * })
 * ```
 */
export function defineSchedule(define: (schedule: Schedule) => void): ScheduleDefinition {
    if (typeof define !== 'function') {
        throw new InvalidScheduleError('defineSchedule() takes a function that adds the tasks: defineSchedule((schedule) => { … }).')
    }
    return Object.freeze({ [scheduleBrand]: true as const, define })
}

export function isSchedule(value: unknown): value is ScheduleDefinition {
    return typeof value === 'object' && value !== null && (value as Record<symbol, unknown>)[scheduleBrand] === true
}

/** Runs a schedule's callback and gives the tasks it added. Throws what the callback throws. */
export function collectTasks(definition: ScheduleDefinition, source: string): TaskState[] {
    const states: TaskState[] = []
    const add = (state: TaskState) => {
        states.push(state)
        return new ScheduledTask(state)
    }
    const schedule: Schedule = {
        command(command, options = {}) {
            if (!isCommand(command)) {
                throw new InvalidScheduleError(
                    'schedule.command() takes a command made by defineCommand, imported from its file: schedule.command(pruneSessions).',
                )
            }
            const args = options.args ?? []
            if (!Array.isArray(args) || args.some((arg) => typeof arg !== 'string')) {
                throw new InvalidScheduleError(`schedule.command(${command.name}) takes its arguments as strings: { args: ['--force'] }.`)
            }
            return add(newTaskState({ kind: 'command', command, args: [...args] }, source))
        },
        job(job, ...payload) {
            if (!isJob(job)) {
                throw new InvalidScheduleError(
                    'schedule.job() takes a job made by defineJob, then its payload: schedule.job(BuildSitemap, {}).',
                )
            }
            return add(newTaskState({ kind: 'job', job, payload: payload[0] }, source))
        },
        call(name, run) {
            if (typeof name !== 'string' || name.trim() === '' || typeof run !== 'function') {
                throw new InvalidScheduleError(
                    "schedule.call() takes a name and a function: schedule.call('refresh-rates', refreshRates). The name keys its locks and shows in schedule:list.",
                )
            }
            return add(newTaskState({ kind: 'call', run }, source, name))
        },
        exec(file, args = []) {
            if (typeof file !== 'string' || file === '' || !Array.isArray(args) || args.some((arg) => typeof arg !== 'string')) {
                throw new InvalidScheduleError(
                    "schedule.exec() takes a program and its arguments as strings: schedule.exec('pg_dump', ['--file', path]). No shell runs it.",
                )
            }
            return add(newTaskState({ kind: 'exec', file, args: [...args] }, source))
        },
    }
    const result = definition.define(schedule) as unknown
    if (result instanceof Promise) {
        result.catch(() => {})
        throw new InvalidScheduleError('The schedule callback returned a promise. It runs at boot and must add its tasks synchronously.')
    }
    return states
}
