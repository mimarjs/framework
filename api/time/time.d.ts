import { type Clock, type DurationInput } from '../support/index.ts';
/** The current instant, from the application's clock. */
export declare function now(): Temporal.Instant;
/** Today's date in `timeZone`, or in the application's zone (APP_TIMEZONE). */
export declare function today(timeZone?: string): Temporal.PlainDate;
/** Turns `'10s'`, `'5 minutes'` or a `Temporal.Duration` into a `Temporal.Duration`. Days and weeks are 24-hour multiples. */
export declare function duration(input: DurationInput): Temporal.Duration;
/** The length of a duration in milliseconds. Calendar units (months, years) are not allowed. */
export declare function milliseconds(input: DurationInput): number;
/**
 * `'2 hours'`, `'1 minute'`, `'45 seconds'`: the largest whole unit, rounded down. Under a second: `'less than a second'`.
 * With `{ exact: true }`, every unit, down to milliseconds: `'1 minute 30 seconds'`, `'200 milliseconds'`.
 */
export declare function humanize(input: DurationInput, options?: {
    exact?: boolean;
}): string;
/** `'5 minutes ago'`, `'in 2 days'`, or `'just now'` within a second, measured from `now()`. */
export declare function ago(instant: Temporal.Instant, from?: Temporal.Instant): string;
/** For libraries that need a `Date`. */
export declare function toDate(instant: Temporal.Instant): Date;
/** From a library that returns a `Date`. */
export declare function fromDate(date: Date): Temporal.Instant;
/** A clock a test can move: `travel('25 hours')`, `travelTo(instant)`, `freeze()`, `travelBack()`. */
export declare class TestClock implements Clock {
    #private;
    now(): Temporal.Instant;
    /** Moves time forward (or back, for a negative duration). A frozen clock stays frozen at the new instant. */
    travel(input: DurationInput): void;
    /** Sets the clock to `instant`. Time keeps running from there unless the clock is frozen. */
    travelTo(instant: Temporal.Instant): void;
    /** Stops the clock at the current instant (or at `instant`). */
    freeze(instant?: Temporal.Instant): void;
    get frozen(): boolean;
    /** Back to real time. */
    travelBack(): void;
}
/** Whether the current application's clock is a frozen test clock (task.sleep returns at once under one). */
export declare function clockIsFrozen(): boolean;
