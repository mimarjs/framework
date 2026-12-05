import type { AnyCommand } from '../console/index.ts';
import { MimarError } from '../errors/index.ts';
import type { AnyJob } from '../queue/index.ts';
import type { DurationInput } from '../support/index.ts';
import { CronExpression } from './cron.ts';
/** Thrown when a schedule is defined with something it cannot run, or a frequency that does not exist. */
export declare class InvalidScheduleError extends MimarError {
    constructor(message: string);
}
/** A day of the week: 0 (or 'sunday') to 6 (or 'saturday'). */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 'sunday' | 'monday' | 'tuesday' | 'wednesday' | 'thursday' | 'friday' | 'saturday';
/** What a task runs. */
export type TaskAction = {
    readonly kind: 'command';
    readonly command: AnyCommand;
    readonly args: readonly string[];
} | {
    readonly kind: 'job';
    readonly job: AnyJob;
    readonly payload: unknown;
} | {
    readonly kind: 'call';
    readonly run: () => unknown;
} | {
    readonly kind: 'exec';
    readonly file: string;
    readonly args: readonly string[];
};
export type TaskCheck = boolean | (() => boolean | Promise<boolean>);
/** A task as the scheduler runs it. Built by ScheduledTask; fixed once the application has booted. */
export interface TaskState {
    name: string;
    readonly action: TaskAction;
    readonly source: string;
    fields: [string, string, string, string, string];
    cron: CronExpression | null;
    repeatSeconds: number | null;
    timeZone: string | null;
    readonly checks: {
        readonly run: boolean;
        readonly check: TaskCheck;
    }[];
    readonly windows: {
        readonly inside: boolean;
        readonly from: number;
        readonly to: number;
    }[];
    environments: readonly string[] | null;
    /** Milliseconds the overlap lock lasts, or null without `withoutOverlapping()`. */
    overlap: number | null;
    oneServer: boolean;
    readonly before: (() => unknown)[];
    readonly after: (() => unknown)[];
    readonly success: (() => unknown)[];
    readonly failure: ((error: unknown) => unknown)[];
    readonly pingBefore: string[];
    readonly pingAfter: string[];
    sealed: boolean;
}
export declare function newTaskState(action: TaskAction, source: string, name?: string): TaskState;
/** Compiles the task's expression; throws when it cannot be read. */
export declare function sealTask(state: TaskState): void;
/** Minutes after midnight of 'HH:MM', or null. */
export declare function timeOfDay(text: unknown): {
    hour: number;
    minute: number;
} | null;
/**
 * A scheduled task. Each frequency sets fields of the task's cron expression and the rest stay as they were, so
 * frequencies combine: `weekdays().hourly()` is `0 * * * 1-5`. A task without one runs every minute.
 */
export declare class ScheduledTask {
    #private;
    constructor(state: TaskState);
    /** Names the task, for `schedule:list`, `schedule:test` and its locks. A command's is its name and arguments. */
    name(name: string): this;
    /** Sets the whole expression: `cron('*\/5 * * * *')`. Five fields: minute, hour, day of month, month, day of week. */
    cron(expression: string): this;
    everyMinute(): this;
    everyTwoMinutes(): this;
    everyFiveMinutes(): this;
    everyTenMinutes(): this;
    everyFifteenMinutes(): this;
    everyThirtyMinutes(): this;
    /** At minute 0 of every hour. */
    hourly(): this;
    /** At this minute of every hour. */
    hourlyAt(minute: number): this;
    /** At midnight. */
    daily(): this;
    /** At this time every day: `dailyAt('08:30')`. */
    dailyAt(time: string): this;
    /** At minute 0 of two hours every day. Default: 1 and 13. */
    twiceDaily(first?: number, second?: number): this;
    /** At midnight on Sundays. */
    weekly(): this;
    /** On this day of the week, at this time (default midnight): `weeklyOn('monday', '08:00')`. */
    weeklyOn(day: Weekday, time?: string): this;
    /** At midnight on the first of the month. */
    monthly(): this;
    /** On this day of the month (default the 1st), at this time (default midnight). A month without that day skips it. */
    monthlyOn(day?: number, time?: string): this;
    /** At midnight on the first day of January, April, July and October. */
    quarterly(): this;
    /** At midnight on January 1st. */
    yearly(): this;
    /** Every second, within the minutes the rest of the schedule allows. `schedule:run` stays for the minute to run it. */
    everySecond(): this;
    everyTenSeconds(): this;
    everyThirtySeconds(): this;
    /** Only Monday to Friday. */
    weekdays(): this;
    /** Only Saturday and Sunday. */
    weekends(): this;
    /** Only on these days of the week: `days('monday', 'thursday')` or `days(1, 4)`. */
    days(...days: Weekday[]): this;
    /** Only between two times of day, both included: `between('09:00', '17:00')`. Past midnight when `end` is earlier. */
    between(start: string, end: string): this;
    /** Not between two times of day. */
    unlessBetween(start: string, end: string): this;
    /** Runs only when `check` gives true, asked each time the task is due. */
    when(check: TaskCheck): this;
    /** Does not run when `check` gives true. */
    skip(check: TaskCheck): this;
    /** Runs only when APP_ENV is one of these. */
    environments(...names: string[]): this;
    /** The time zone the expression is read in. Default: APP_TIMEZONE. */
    timezone(zone: string): this;
    /**
     * Skips a run while the last one is still running, on any server sharing the cache. The lock frees itself after
     * `expiresAfter` (default 24 hours), should a run die without releasing it.
     */
    withoutOverlapping(options?: {
        expiresAfter?: DurationInput;
    }): this;
    /** Runs on one server only, when several run the schedule against a shared cache: the first to take the lock. */
    onOneServer(): this;
    /** Runs before the task. If it throws, the task does not run and counts as failed. */
    before(hook: () => unknown): this;
    /** Runs after the task, whether it succeeded or failed. */
    after(hook: () => unknown): this;
    onSuccess(hook: () => unknown): this;
    /** Runs when the task fails, with its error. */
    onFailure(hook: (error: unknown) => unknown): this;
    /** Sends a GET request to `url` before the task runs, for a monitoring service. */
    pingBefore(url: string): this;
    /** Sends a GET request to `url` after the task ran. */
    thenPing(url: string): this;
}
