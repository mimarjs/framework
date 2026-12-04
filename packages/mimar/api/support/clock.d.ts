export interface Clock {
    now(): Temporal.Instant;
}
/** The real clock. The only place in the framework that reads the system time. */
export declare const systemClock: Clock;
