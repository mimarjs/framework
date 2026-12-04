// The clock interface. Every application owns one; `now()` reads the current application's clock, so a test can move
// time for its own application without touching any other.

export interface Clock {
    now(): Temporal.Instant
}

/** The real clock. The only place in the framework that reads the system time. */
export const systemClock: Clock = Object.freeze({
    now: () => Temporal.Now.instant(),
})
