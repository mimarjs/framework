// Time. "Now" is read only through `now()`, which asks the current application's clock, so a test moves time for its
// own application without touching any other. This module is the only place in the framework that touches `Date`.
import { MimarError } from '../errors/index.ts'
import { currentScope, refuseOutsideStep, scope } from '../scope/index.ts'
import { type Clock, type DurationInput, millisecondsToDuration, parseDurationMilliseconds } from '../support/index.ts'

/** The current instant, from the application's clock. */
export function now(): Temporal.Instant {
    const app = scope('now()').app
    refuseOutsideStep('read the clock with now()', 'clock')
    return app.clock.now()
}

/** Today's date in `timeZone`, or in the application's zone (APP_TIMEZONE). */
export function today(timeZone?: string): Temporal.PlainDate {
    const app = scope('today()').app
    refuseOutsideStep('read the clock with today()', 'clock')
    return app.clock
        .now()
        .toZonedDateTimeISO(timeZone ?? app.timeZone)
        .toPlainDate()
}

/** Turns `'10s'`, `'5 minutes'` or a `Temporal.Duration` into a `Temporal.Duration`. Days and weeks are 24-hour multiples. */
export function duration(input: DurationInput): Temporal.Duration {
    if (typeof input !== 'string') return input
    const milliseconds = parseDurationMilliseconds(input)
    if (milliseconds === null) {
        throw new MimarError(
            'E_INVALID_DURATION',
            `"${input}" is not a duration. Write it like '500ms', '30s', '5m', '2h', '1d', '1w', or '5 minutes', or pass a Temporal.Duration.`,
        )
    }
    return millisecondsToDuration(milliseconds)
}

/** The length of a duration in milliseconds. Calendar units (months, years) are not allowed. */
export function milliseconds(input: DurationInput): number {
    if (typeof input === 'string') {
        const parsed = parseDurationMilliseconds(input)
        // The same microsecond precision as the Temporal.Duration that duration() makes.
        if (parsed !== null) return Math.round(parsed * 1000) / 1000
    }
    const value = duration(input)
    if (value.years !== 0 || value.months !== 0) {
        throw new MimarError(
            'E_CALENDAR_DURATION',
            `${value.toString()} has months or years, which have no fixed length. Use days or weeks.`,
        )
    }
    return value.total({ unit: 'millisecond', relativeTo: Temporal.PlainDateTime.from('2000-01-01T00:00') })
}

const units: [name: string, milliseconds: number][] = [
    ['week', 604_800_000],
    ['day', 86_400_000],
    ['hour', 3_600_000],
    ['minute', 60_000],
    ['second', 1_000],
]

/**
 * `'2 hours'`, `'1 minute'`, `'45 seconds'`: the largest whole unit, rounded down. Under a second: `'less than a second'`.
 * With `{ exact: true }`, every unit, down to milliseconds: `'1 minute 30 seconds'`, `'200 milliseconds'`.
 */
export function humanize(input: DurationInput, options: { exact?: boolean } = {}): string {
    const total = Math.abs(milliseconds(input))
    if (options.exact) {
        const parts: string[] = []
        let left = Math.round(total)
        for (const [name, size] of [...units, ['millisecond', 1] as [string, number]]) {
            const count = Math.floor(left / size)
            left -= count * size
            if (count > 0) parts.push(`${count} ${name}${count === 1 ? '' : 's'}`)
        }
        return parts.length === 0 ? '0 seconds' : parts.join(' ')
    }
    for (const [name, size] of units) {
        if (total >= size) {
            const count = Math.floor(total / size)
            return `${count} ${name}${count === 1 ? '' : 's'}`
        }
    }
    return 'less than a second'
}

/** `'5 minutes ago'`, `'in 2 days'`, or `'just now'` within a second, measured from `now()`. */
export function ago(instant: Temporal.Instant, from: Temporal.Instant = now()): string {
    const difference = Number(from.epochMilliseconds - instant.epochMilliseconds)
    if (Math.abs(difference) < 1000) return 'just now'
    const text = humanize(millisecondsToDuration(Math.abs(difference)))
    return difference > 0 ? `${text} ago` : `in ${text}`
}

/** For libraries that need a `Date`. */
export function toDate(instant: Temporal.Instant): Date {
    return new Date(Number(instant.epochMilliseconds))
}

/** From a library that returns a `Date`. */
export function fromDate(date: Date): Temporal.Instant {
    const time = date.getTime()
    if (Number.isNaN(time)) throw new MimarError('E_INVALID_DATE', 'fromDate() was given an invalid Date.')
    return Temporal.Instant.fromEpochMilliseconds(time)
}

/** A clock a test can move: `travel('25 hours')`, `travelTo(instant)`, `freeze()`, `travelBack()`. */
export class TestClock implements Clock {
    #offset = 0n
    #frozen: Temporal.Instant | null = null

    now(): Temporal.Instant {
        if (this.#frozen !== null) return this.#frozen
        const real = Temporal.Now.instant()
        return this.#offset === 0n ? real : Temporal.Instant.fromEpochNanoseconds(real.epochNanoseconds + this.#offset)
    }

    /** Moves time forward (or back, for a negative duration). A frozen clock stays frozen at the new instant. */
    travel(input: DurationInput): void {
        const nanoseconds = BigInt(Math.round(milliseconds(input) * 1_000_000))
        if (this.#frozen !== null) this.#frozen = Temporal.Instant.fromEpochNanoseconds(this.#frozen.epochNanoseconds + nanoseconds)
        else this.#offset += nanoseconds
    }

    /** Sets the clock to `instant`. Time keeps running from there unless the clock is frozen. */
    travelTo(instant: Temporal.Instant): void {
        if (this.#frozen !== null) this.#frozen = instant
        else this.#offset = instant.epochNanoseconds - Temporal.Now.instant().epochNanoseconds
    }

    /** Stops the clock at the current instant (or at `instant`). */
    freeze(instant: Temporal.Instant = this.now()): void {
        this.#frozen = instant
    }

    get frozen(): boolean {
        return this.#frozen !== null
    }

    /** Back to real time. */
    travelBack(): void {
        this.#frozen = null
        this.#offset = 0n
    }
}

/** Whether the current application's clock is a frozen test clock (task.sleep returns at once under one). */
export function clockIsFrozen(): boolean {
    const clock = currentScope()?.app.clock
    return clock instanceof TestClock && clock.frozen
}
