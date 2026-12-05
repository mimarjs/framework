// A scheduled task: what runs (a command, a job, a function or a program) and when, built by chaining methods:
// `schedule.command(pruneSessions).daily()`. Frequencies set fields of a cron expression, as Laravel's do, so
// `weekdays().dailyAt('08:00')` is `0 8 * * 1-5`; `cron()` sets them all.
import type { AnyCommand } from '../console/index.ts'
import { MimarError } from '../errors/index.ts'
import type { AnyJob } from '../queue/index.ts'
import type { DurationInput } from '../support/index.ts'
import { milliseconds } from '../time/index.ts'
import { CronExpression } from './cron.ts'

/** Thrown when a schedule is defined with something it cannot run, or a frequency that does not exist. */
export class InvalidScheduleError extends MimarError {
    constructor(message: string) {
        super('E_INVALID_SCHEDULE', message)
    }
}

/** A day of the week: 0 (or 'sunday') to 6 (or 'saturday'). */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 'sunday' | 'monday' | 'tuesday' | 'wednesday' | 'thursday' | 'friday' | 'saturday'

const weekdayNames = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const

/** What a task runs. */
export type TaskAction =
    | { readonly kind: 'command'; readonly command: AnyCommand; readonly args: readonly string[] }
    | { readonly kind: 'job'; readonly job: AnyJob; readonly payload: unknown }
    | { readonly kind: 'call'; readonly run: () => unknown }
    | { readonly kind: 'exec'; readonly file: string; readonly args: readonly string[] }

export type TaskCheck = boolean | (() => boolean | Promise<boolean>)

/** A task as the scheduler runs it. Built by ScheduledTask; fixed once the application has booted. */
export interface TaskState {
    name: string
    readonly action: TaskAction
    readonly source: string
    fields: [string, string, string, string, string]
    cron: CronExpression | null
    repeatSeconds: number | null
    timeZone: string | null
    readonly checks: { readonly run: boolean; readonly check: TaskCheck }[]
    readonly windows: { readonly inside: boolean; readonly from: number; readonly to: number }[]
    environments: readonly string[] | null
    /** Milliseconds the overlap lock lasts, or null without `withoutOverlapping()`. */
    overlap: number | null
    oneServer: boolean
    readonly before: (() => unknown)[]
    readonly after: (() => unknown)[]
    readonly success: (() => unknown)[]
    readonly failure: ((error: unknown) => unknown)[]
    readonly pingBefore: string[]
    readonly pingAfter: string[]
    sealed: boolean
}

/** The name a task gets unless `.name()` gives another. */
function defaultName(action: TaskAction): string {
    switch (action.kind) {
        case 'command':
            return [action.command.name, ...action.args].join(' ')
        case 'job':
            return action.job.name
        case 'call':
            return ''
        case 'exec':
            return [action.file, ...action.args].join(' ')
    }
}

export function newTaskState(action: TaskAction, source: string, name?: string): TaskState {
    return {
        name: name ?? defaultName(action),
        action,
        source,
        fields: ['*', '*', '*', '*', '*'],
        cron: null,
        repeatSeconds: null,
        timeZone: null,
        checks: [],
        windows: [],
        environments: null,
        overlap: null,
        oneServer: false,
        before: [],
        after: [],
        success: [],
        failure: [],
        pingBefore: [],
        pingAfter: [],
        sealed: false,
    }
}

/** Compiles the task's expression; throws when it cannot be read. */
export function sealTask(state: TaskState): void {
    state.cron = new CronExpression(state.fields.join(' '))
    state.sealed = true
}

function wholeNumber(value: unknown, min: number, max: number): value is number {
    return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
}

/** Minutes after midnight of 'HH:MM', or null. */
export function timeOfDay(text: unknown): { hour: number; minute: number } | null {
    if (typeof text !== 'string') return null
    const match = /^(\d{1,2}):(\d{2})$/.exec(text)
    if (match === null) return null
    const hour = Number(match[1])
    const minute = Number(match[2])
    return hour <= 23 && minute <= 59 ? { hour, minute } : null
}

/**
 * A scheduled task. Each frequency sets fields of the task's cron expression and the rest stay as they were, so
 * frequencies combine: `weekdays().hourly()` is `0 * * * 1-5`. A task without one runs every minute.
 */
export class ScheduledTask {
    readonly #state: TaskState

    constructor(state: TaskState) {
        this.#state = state
    }

    #change(method: string): TaskState {
        if (this.#state.sealed) {
            throw new InvalidScheduleError(
                `The task "${this.#state.name}" cannot change with .${method}(): the schedule is fixed once the application has booted. Define it in app/console/schedule.ts.`,
            )
        }
        return this.#state
    }

    #fail(method: string, problem: string): never {
        throw new InvalidScheduleError(`The task "${this.#state.name}" ${problem} (.${method}()).`)
    }

    #set(method: string, values: Partial<Record<0 | 1 | 2 | 3 | 4, string | number>>): this {
        const state = this.#change(method)
        for (const [position, value] of Object.entries(values)) state.fields[Number(position)] = String(value)
        return this
    }

    #time(method: string, text: string): { hour: number; minute: number } {
        const time = timeOfDay(text)
        if (time === null) this.#fail(method, `was given the time "${String(text)}". Write it as HH:MM, from 00:00 to 23:59`)
        return time
    }

    #weekday(method: string, day: Weekday): number {
        const index = typeof day === 'number' ? day : weekdayNames.indexOf(day)
        if (!wholeNumber(index, 0, 6)) {
            this.#fail(method, `was given the day ${JSON.stringify(day)}. Use 0 (Sunday) to 6 (Saturday), or a name such as 'monday'`)
        }
        return index
    }

    /** Names the task, for `schedule:list`, `schedule:test` and its locks. A command's is its name and arguments. */
    name(name: string): this {
        const state = this.#change('name')
        if (typeof name !== 'string' || name.trim() === '') this.#fail('name', 'was given an empty name')
        state.name = name
        return this
    }

    // Frequencies

    /** Sets the whole expression: `cron('*\/5 * * * *')`. Five fields: minute, hour, day of month, month, day of week. */
    cron(expression: string): this {
        const state = this.#change('cron')
        state.fields = [...new CronExpression(expression).fields]
        return this
    }

    everyMinute(): this {
        return this.#set('everyMinute', { 0: '*' })
    }
    everyTwoMinutes(): this {
        return this.#set('everyTwoMinutes', { 0: '*/2' })
    }
    everyFiveMinutes(): this {
        return this.#set('everyFiveMinutes', { 0: '*/5' })
    }
    everyTenMinutes(): this {
        return this.#set('everyTenMinutes', { 0: '*/10' })
    }
    everyFifteenMinutes(): this {
        return this.#set('everyFifteenMinutes', { 0: '*/15' })
    }
    everyThirtyMinutes(): this {
        return this.#set('everyThirtyMinutes', { 0: '*/30' })
    }
    /** At minute 0 of every hour. */
    hourly(): this {
        return this.#set('hourly', { 0: 0 })
    }
    /** At this minute of every hour. */
    hourlyAt(minute: number): this {
        if (!wholeNumber(minute, 0, 59)) this.#fail('hourlyAt', `was given the minute ${String(minute)}. Use 0 to 59`)
        return this.#set('hourlyAt', { 0: minute })
    }
    /** At midnight. */
    daily(): this {
        return this.#set('daily', { 0: 0, 1: 0 })
    }
    /** At this time every day: `dailyAt('08:30')`. */
    dailyAt(time: string): this {
        const { hour, minute } = this.#time('dailyAt', time)
        return this.#set('dailyAt', { 0: minute, 1: hour })
    }
    /** At minute 0 of two hours every day. Default: 1 and 13. */
    twiceDaily(first = 1, second = 13): this {
        for (const hour of [first, second]) {
            if (!wholeNumber(hour, 0, 23)) this.#fail('twiceDaily', `was given the hour ${String(hour)}. Use 0 to 23`)
        }
        return this.#set('twiceDaily', { 0: 0, 1: `${first},${second}` })
    }
    /** At midnight on Sundays. */
    weekly(): this {
        return this.#set('weekly', { 0: 0, 1: 0, 4: 0 })
    }
    /** On this day of the week, at this time (default midnight): `weeklyOn('monday', '08:00')`. */
    weeklyOn(day: Weekday, time = '00:00'): this {
        const { hour, minute } = this.#time('weeklyOn', time)
        return this.#set('weeklyOn', { 0: minute, 1: hour, 4: this.#weekday('weeklyOn', day) })
    }
    /** At midnight on the first of the month. */
    monthly(): this {
        return this.#set('monthly', { 0: 0, 1: 0, 2: 1 })
    }
    /** On this day of the month (default the 1st), at this time (default midnight). A month without that day skips it. */
    monthlyOn(day = 1, time = '00:00'): this {
        if (!wholeNumber(day, 1, 31)) this.#fail('monthlyOn', `was given the day ${String(day)}. Use 1 to 31`)
        const { hour, minute } = this.#time('monthlyOn', time)
        return this.#set('monthlyOn', { 0: minute, 1: hour, 2: day })
    }
    /** At midnight on the first day of January, April, July and October. */
    quarterly(): this {
        return this.#set('quarterly', { 0: 0, 1: 0, 2: 1, 3: '1-12/3' })
    }
    /** At midnight on January 1st. */
    yearly(): this {
        return this.#set('yearly', { 0: 0, 1: 0, 2: 1, 3: 1 })
    }

    #repeat(method: string, seconds: number): this {
        const state = this.#change(method)
        state.repeatSeconds = seconds
        return this.#set(method, { 0: '*' })
    }
    /** Every second, within the minutes the rest of the schedule allows. `schedule:run` stays for the minute to run it. */
    everySecond(): this {
        return this.#repeat('everySecond', 1)
    }
    everyTenSeconds(): this {
        return this.#repeat('everyTenSeconds', 10)
    }
    everyThirtySeconds(): this {
        return this.#repeat('everyThirtySeconds', 30)
    }

    // Constraints

    /** Only Monday to Friday. */
    weekdays(): this {
        return this.#set('weekdays', { 4: '1-5' })
    }
    /** Only Saturday and Sunday. */
    weekends(): this {
        return this.#set('weekends', { 4: '6,0' })
    }
    /** Only on these days of the week: `days('monday', 'thursday')` or `days(1, 4)`. */
    days(...days: Weekday[]): this {
        if (days.length === 0) this.#fail('days', 'was given no days')
        return this.#set('days', { 4: days.map((day) => this.#weekday('days', day)).join(',') })
    }
    /** Only between two times of day, both included: `between('09:00', '17:00')`. Past midnight when `end` is earlier. */
    between(start: string, end: string): this {
        return this.#window('between', true, start, end)
    }
    /** Not between two times of day. */
    unlessBetween(start: string, end: string): this {
        return this.#window('unlessBetween', false, start, end)
    }
    #window(method: string, inside: boolean, start: string, end: string): this {
        const from = this.#time(method, start)
        const to = this.#time(method, end)
        this.#change(method).windows.push({ inside, from: from.hour * 60 + from.minute, to: to.hour * 60 + to.minute })
        return this
    }
    /** Runs only when `check` gives true, asked each time the task is due. */
    when(check: TaskCheck): this {
        this.#change('when').checks.push({ run: true, check })
        return this
    }
    /** Does not run when `check` gives true. */
    skip(check: TaskCheck): this {
        this.#change('skip').checks.push({ run: false, check })
        return this
    }
    /** Runs only when APP_ENV is one of these. */
    environments(...names: string[]): this {
        const state = this.#change('environments')
        if (names.length === 0) this.#fail('environments', 'was given no environments')
        state.environments = names
        return this
    }
    /** The time zone the expression is read in. Default: APP_TIMEZONE. */
    timezone(zone: string): this {
        const state = this.#change('timezone')
        try {
            Temporal.Now.zonedDateTimeISO(zone)
        } catch {
            this.#fail(
                'timezone',
                `was given the time zone "${String(zone)}", which is not one. Use an IANA name such as UTC or Europe/Paris`,
            )
        }
        state.timeZone = zone
        return this
    }

    // Protection

    /**
     * Skips a run while the last one is still running, on any server sharing the cache. The lock frees itself after
     * `expiresAfter` (default 24 hours), should a run die without releasing it.
     */
    withoutOverlapping(options: { expiresAfter?: DurationInput } = {}): this {
        const state = this.#change('withoutOverlapping')
        const lasts = milliseconds(options.expiresAfter ?? '24 hours')
        if (!(lasts > 0)) this.#fail('withoutOverlapping', 'was given an expiresAfter that is not more than zero')
        state.overlap = lasts
        return this
    }
    /** Runs on one server only, when several run the schedule against a shared cache: the first to take the lock. */
    onOneServer(): this {
        this.#change('onOneServer').oneServer = true
        return this
    }

    // Hooks

    /** Runs before the task. If it throws, the task does not run and counts as failed. */
    before(hook: () => unknown): this {
        this.#change('before').before.push(hook)
        return this
    }
    /** Runs after the task, whether it succeeded or failed. */
    after(hook: () => unknown): this {
        this.#change('after').after.push(hook)
        return this
    }
    onSuccess(hook: () => unknown): this {
        this.#change('onSuccess').success.push(hook)
        return this
    }
    /** Runs when the task fails, with its error. */
    onFailure(hook: (error: unknown) => unknown): this {
        this.#change('onFailure').failure.push(hook)
        return this
    }
    /** Sends a GET request to `url` before the task runs, for a monitoring service. */
    pingBefore(url: string): this {
        this.#change('pingBefore').pingBefore.push(checkUrl(this.#state.name, 'pingBefore', url))
        return this
    }
    /** Sends a GET request to `url` after the task ran. */
    thenPing(url: string): this {
        this.#change('thenPing').pingAfter.push(checkUrl(this.#state.name, 'thenPing', url))
        return this
    }
}

function checkUrl(task: string, method: string, url: string): string {
    try {
        const parsed = new URL(url)
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return url
    } catch {}
    throw new InvalidScheduleError(`The task "${task}" was given "${String(url)}", which is not an http or https URL (.${method}()).`)
}
