export type DurationUnit = 'ms' | 's' | 'm' | 'h' | 'd' | 'w';
export type DurationWord = 'millisecond' | 'second' | 'minute' | 'hour' | 'day' | 'week';
/** A span of time: `'500ms'`, `'10s'`, `'5m'`, `'2h'`, `'1d'`, `'5 minutes'`, `'1 hour'`, or a `Temporal.Duration`. */
export type DurationInput = Temporal.Duration | `${number}${DurationUnit}` | `${number} ${DurationWord}` | `${number} ${DurationWord}s`;
export type SizeUnit = 'b' | 'kb' | 'mb' | 'gb';
/** A size in bytes: `'512kb'`, `'2mb'`, `'1gb'`, or a number of bytes. Units are powers of 1,024. */
export type SizeInput = number | `${number}${SizeUnit}`;
/**
 * Reads a duration string as milliseconds, or returns `null` when it is not one. Days and weeks are exact multiples
 * of 24 hours, never calendar days.
 */
export declare function parseDurationMilliseconds(text: string): number | null;
/** Reads a size string as a number of bytes, or returns `null` when it is not one. */
export declare function parseSizeBytes(text: string): number | null;
/** Converts milliseconds to a `Temporal.Duration` balanced up to hours (no days, so no calendar is involved). */
export declare function millisecondsToDuration(milliseconds: number): Temporal.Duration;
