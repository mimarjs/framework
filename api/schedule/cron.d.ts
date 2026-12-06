import { MimarError } from '../errors/index.ts';
/** Thrown when a cron expression cannot be read, naming the field. */
export declare class CronExpressionError extends MimarError {
    constructor(expression: string, problem: string);
}
export declare class CronExpression {
    #private;
    readonly expression: string;
    /** The five fields, a nickname such as `@daily` written out. */
    readonly fields: readonly [string, string, string, string, string];
    readonly minutes: ReadonlySet<number>;
    readonly hours: ReadonlySet<number>;
    readonly days: ReadonlySet<number>;
    readonly months: ReadonlySet<number>;
    /** 0 is Sunday; 7 is read as 0. */
    readonly weekdays: ReadonlySet<number>;
    /** Whether the day of month is `L`, or lists it. */
    readonly lastDay: boolean;
    /** Whether a field starts with `*` or `?`: cron then matches the other day field alone, else either one. */
    readonly anyDay: boolean;
    readonly anyWeekday: boolean;
    /** Whether the task runs at set hours, for the daylight-saving rules. */
    readonly setHours: boolean;
    constructor(expression: string);
    /** Whether the expression names this wall-clock minute. */
    matches(wall: Temporal.PlainDateTime): boolean;
    /**
     * Whether a task with this expression is due at `instant`'s minute in `zone`. A minute after a skipped hour also
     * runs, once, what the skipped minutes named; a repeated hour runs a task at set hours only the first time.
     */
    isDue(instant: Temporal.Instant, zone: string): boolean;
    /** The first instant after `after` at which a task with this expression is due in `zone`, or null within five years. */
    next(after: Temporal.Instant, zone: string): Temporal.ZonedDateTime | null;
}
