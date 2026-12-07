import diagnostics from 'node:diagnostics_channel';
import type { Cache } from '../cache/index.ts';
import type { ConsoleKernel } from '../console/index.ts';
import { MimarError } from '../errors/index.ts';
import type { AnyJob } from '../queue/index.ts';
import { type ScopeApplication } from '../scope/index.ts';
import { type ScheduleDefinition } from './schedule.ts';
import { type TaskAction } from './task.ts';
/** A task failed: a command or a program exited with another code than 0. */
export declare class TaskFailedError extends MimarError {
    constructor(message: string);
}
/** A scheduled task, as `schedule:list` shows it. */
export interface ScheduledTaskInfo {
    readonly name: string;
    readonly kind: TaskAction['kind'];
    /** Its cron expression, five fields. */
    readonly expression: string;
    /** Seconds between runs for a task that repeats within the minute, otherwise null. */
    readonly repeatSeconds: number | null;
    readonly timeZone: string;
    readonly withoutOverlapping: boolean;
    readonly onOneServer: boolean;
    /** Where the schedule that added it came from. */
    readonly source: string;
}
/** What came of a task that was due. */
/** What the `mimar:schedule.task` channel publishes for each due task the scheduler runs or skips. */
export interface ScheduleTaskEvent {
    readonly task: string;
    /** How the run ended, set before the trace ends: ran, skipped or failed. */
    outcome?: TaskOutcome['status'];
    /** What the task failed with, when it did. */
    failure?: unknown;
}
/** Traces every scheduled task run: subscribe with `diagnostics.tracingChannel('mimar:schedule.task')`. */
export declare const scheduleTaskChannel: diagnostics.TracingChannel<ScheduleTaskEvent, ScheduleTaskEvent>;
export interface TaskOutcome {
    readonly name: string;
    readonly status: 'ran' | 'failed' | 'skipped';
    /** Why it was skipped, or its error's message; null when it ran. */
    readonly reason: string | null;
    readonly error?: unknown;
    readonly milliseconds: number;
}
export interface SchedulerOptions {
    readonly app: ScopeApplication;
    /** Runs command tasks. */
    readonly console: () => ConsoleKernel;
    /** The cache the locks are taken in. */
    readonly cache: () => Cache;
    /** Where programs run by exec() start. */
    readonly basePath: string;
    /** Whether the application registered the job, for the startup check. */
    readonly jobRegistered: (job: AnyJob) => boolean;
}
export interface ScheduleRunOptions {
    /** Stops a minute's repeating tasks, and the loop of work(). Running tasks are waited for. */
    readonly signal?: AbortSignal;
    /** Gets a line for each task that ran, failed or was skipped. */
    readonly log?: (line: string) => void;
}
export declare class Scheduler {
    #private;
    constructor(options: SchedulerOptions);
    /** Runs the schedules' callbacks and checks their tasks; gives the problems found. Called once, at boot. */
    load(definitions: readonly {
        readonly value: ScheduleDefinition;
        readonly source: string;
    }[]): {
        code: string;
        problem: string;
    }[];
    /** The tasks, in the order the schedule added them. */
    tasks(): readonly ScheduledTaskInfo[];
    /** When the task named `name` is next due after `after` (default now), in its time zone; null if never within five years. */
    next(name: string, after?: Temporal.Instant): Temporal.ZonedDateTime | null;
    /** The tasks due at `at`: those whose expression names its minute, and those repeating within it whose second it is. */
    due(at: Temporal.Instant): readonly ScheduledTaskInfo[];
    /** Runs the tasks due at `at`, together, and waits for them. Repeating tasks run once, if `at` is their second. */
    runDue(at: Temporal.Instant, options?: ScheduleRunOptions): Promise<TaskOutcome[]>;
    /**
     * Runs the minute that `minute` falls in: its tasks start together, and tasks that repeat within it run at their
     * seconds until it ends (or `signal` stops them). Waits for every run to finish.
     */
    runMinute(minute: Temporal.Instant, options?: ScheduleRunOptions): Promise<TaskOutcome[]>;
    /**
     * Runs each minute as it starts, until `signal` stops it, then waits for the runs still going. A minute runs once,
     * even when the clock is set back a little within it.
     */
    work(options?: ScheduleRunOptions): Promise<void>;
    /**
     * Runs the task named `name` now, whatever its frequency and constraints, with its hooks; `withoutOverlapping()`
     * still holds. Null when there is no such task. `output` gets a command's or a program's output as it comes.
     */
    test(name: string, options?: {
        output?: (text: string) => void;
    }): Promise<TaskOutcome | null>;
}
