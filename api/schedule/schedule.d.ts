import { type AnyCommand } from '../console/index.ts';
import { type JobDefinition, type PayloadArgs } from '../queue/index.ts';
import { ScheduledTask, type TaskState } from './task.ts';
declare const scheduleBrand: unique symbol;
/** What a schedule's callback adds tasks with. */
export interface Schedule {
    /** Runs a command made by defineCommand, with its arguments and flags: `command(sendReminders, { args: ['--force'] })`. */
    command(command: AnyCommand, options?: {
        readonly args?: readonly string[];
    }): ScheduledTask;
    /** Dispatches a job, with its payload, to its queue. */
    job<P>(job: JobDefinition<P>, ...payload: PayloadArgs<P>): ScheduledTask;
    /** Runs a function. The name keys its locks and shows in `schedule:list`. */
    call(name: string, run: () => unknown): ScheduledTask;
    /** Runs a program, without a shell: `exec('pg_dump', ['--file', path])`. It runs in the application's folder. */
    exec(file: string, args?: readonly string[]): ScheduledTask;
}
/** A schedule, made by defineSchedule: export it from app/console/schedule.ts, or add it with app.add() in a provider. */
export interface ScheduleDefinition {
    readonly [scheduleBrand]: true;
    readonly define: (schedule: Schedule) => void;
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
export declare function defineSchedule(define: (schedule: Schedule) => void): ScheduleDefinition;
export declare function isSchedule(value: unknown): value is ScheduleDefinition;
/** Runs a schedule's callback and gives the tasks it added. Throws what the callback throws. */
export declare function collectTasks(definition: ScheduleDefinition, source: string): TaskState[];
export {};
