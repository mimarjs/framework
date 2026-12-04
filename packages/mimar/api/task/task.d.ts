import { MimarError } from '../errors/index.ts';
import { type ScopeApplication } from '../scope/index.ts';
import type { DurationInput } from '../support/index.ts';
export declare class TaskTimeoutError extends MimarError {
    constructor(limit: DurationInput);
}
/**
 * Waits for `time`. Stops early, with the scope's abort reason, when the unit of work ends. Under a frozen test clock
 * it returns at once and moves that clock forward instead.
 */
export declare function sleep(time: DurationInput): Promise<void>;
/**
 * Runs `work` for every item, at most `concurrency` at a time, and returns the results in the items' order. The first
 * failure stops new work from starting, aborts the signal given to the work already running, and is thrown.
 */
export declare function map<T, R>(items: Iterable<T>, options: {
    concurrency: number;
}, work: (item: T, signal: AbortSignal) => Promise<R>): Promise<R[]>;
export interface RetryOptions {
    /** How many attempts in all, the first included. */
    times: number;
    /** Wait between attempts: one duration, or one per retry (the last repeats). */
    backoff?: DurationInput | readonly DurationInput[];
    /** Retry only errors for which this returns true. */
    when?: (error: unknown) => boolean;
}
/** Runs `work` until it succeeds or `times` attempts have failed; the last error is thrown. */
export declare function retry<T>(options: RetryOptions, work: (attempt: number) => Promise<T>): Promise<T>;
/** Runs `work` with a signal that aborts after `limit`; rejects with TaskTimeoutError if the work has not finished. */
export declare function timeout<T>(limit: DurationInput, work: (signal: AbortSignal) => Promise<T>): Promise<T>;
/** The task helpers as one object: `task.map`, `task.retry`, `task.timeout`, `task.sleep`. */
export declare const task: Readonly<{
    map: typeof map;
    retry: typeof retry;
    timeout: typeof timeout;
    sleep: typeof sleep;
}>;
declare const tickBrand: unique symbol;
export interface TickOptions {
    /** Which processes run it. Default: both the server and workers. */
    on?: 'server' | 'worker' | 'all';
    /** Run once more during graceful shutdown (to flush buffered data). */
    runOnShutdown?: boolean;
}
export interface TickDefinition {
    readonly [tickBrand]: true;
    readonly name: string;
    readonly interval: DurationInput;
    readonly run: () => void | Promise<void>;
    readonly on: 'server' | 'worker' | 'all';
    readonly runOnShutdown: boolean;
}
/** A small repeating task, added in a provider: `app.add(tick('flush-metrics', '10s', flushMetrics))`. */
export declare function tick(name: string, interval: DurationInput, run: () => void | Promise<void>, options?: TickOptions): TickDefinition;
export declare function isTick(value: unknown): value is TickDefinition;
/**
 * Runs ticks for one application in one role. A tick never overlaps itself, runs in its own scope (kind `schedule`), and
 * a failure is reported without stopping the loop.
 */
export declare class TickRunner {
    #private;
    constructor(app: ScopeApplication, ticks: readonly TickDefinition[], role: 'server' | 'worker');
    start(): void;
    /** Stops the loops, waits for running ticks, then runs the shutdown ticks once. */
    stop(): Promise<void>;
}
export {};
