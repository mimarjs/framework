// The cron matcher: five fields (minute, hour, day of month, month, day of week) with lists, ranges, steps, names and
// `L` (the last day of the month), evaluated on the wall clock of a time zone with Temporal. At daylight-saving changes
// a task that runs at set hours (its hour field is not `*`) runs at the first minute after a skipped hour, and once in
// a repeated hour; a task that runs every hour runs on the clock as it is.
import { MimarError } from '../errors/index.ts'

/** Thrown when a cron expression cannot be read, naming the field. */
export class CronExpressionError extends MimarError {
    constructor(expression: string, problem: string) {
        super('E_CRON_EXPRESSION', `The cron expression "${expression}" ${problem}`)
    }
}

interface Field {
    readonly name: string
    readonly min: number
    readonly max: number
    readonly names?: readonly string[]
}

const fields: readonly Field[] = [
    { name: 'minute', min: 0, max: 59 },
    { name: 'hour', min: 0, max: 23 },
    { name: 'day of month', min: 1, max: 31 },
    { name: 'month', min: 1, max: 12, names: ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'] },
    { name: 'day of week', min: 0, max: 7, names: ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'] },
]

const nicknames: Readonly<Record<string, string>> = {
    '@yearly': '0 0 1 1 *',
    '@annually': '0 0 1 1 *',
    '@monthly': '0 0 1 * *',
    '@weekly': '0 0 * * 0',
    '@daily': '0 0 * * *',
    '@midnight': '0 0 * * *',
    '@hourly': '0 * * * *',
}

export class CronExpression {
    readonly expression: string
    /** The five fields, a nickname such as `@daily` written out. */
    readonly fields: readonly [string, string, string, string, string]
    readonly minutes: ReadonlySet<number>
    readonly hours: ReadonlySet<number>
    readonly days: ReadonlySet<number>
    readonly months: ReadonlySet<number>
    /** 0 is Sunday; 7 is read as 0. */
    readonly weekdays: ReadonlySet<number>
    /** Whether the day of month is `L`, or lists it. */
    readonly lastDay: boolean
    /** Whether a field starts with `*` or `?`: cron then matches the other day field alone, else either one. */
    readonly anyDay: boolean
    readonly anyWeekday: boolean
    /** Whether the task runs at set hours, for the daylight-saving rules. */
    readonly setHours: boolean

    constructor(expression: string) {
        const given = expression.trim()
        const nickname = given.toLowerCase()
        const text = Object.hasOwn(nicknames, nickname) ? nicknames[nickname]! : given
        const parts = text.split(/\s+/)
        if (parts.length !== 5) {
            throw new CronExpressionError(
                expression,
                `has ${parts.length} field${parts.length === 1 ? '' : 's'}. Write five: minute, hour, day of month, month and day of week, as in "*/5 * * * *".`,
            )
        }
        this.expression = given
        this.fields = parts as [string, string, string, string, string]
        const [minute, hour, day, month, weekday] = this.fields
        this.minutes = parseField(expression, minute, fields[0]!)
        this.hours = parseField(expression, hour, fields[1]!)
        const lastDay = day.split(',').some((part) => part.toUpperCase() === 'L')
        const otherDays = day
            .split(',')
            .filter((part) => part.toUpperCase() !== 'L')
            .join(',')
        this.days = otherDays === '' ? new Set() : parseField(expression, otherDays, fields[2]!)
        this.lastDay = lastDay
        this.months = parseField(expression, month, fields[3]!)
        this.weekdays = new Set([...parseField(expression, weekday, fields[4]!)].map((value) => value % 7))
        this.anyDay = /^[*?]/.test(day)
        this.anyWeekday = /^[*?]/.test(weekday)
        this.setHours = !/^[*?]/.test(hour)
    }

    #dayMatches(date: Temporal.PlainDate | Temporal.PlainDateTime): boolean {
        const onDay = this.days.has(date.day) || (this.lastDay && date.day === date.daysInMonth)
        // Temporal's day of the week is 1 for Monday to 7 for Sunday.
        const onWeekday = this.weekdays.has(date.dayOfWeek % 7)
        if (this.anyDay && this.anyWeekday) return true
        if (this.anyDay) return onWeekday
        if (this.anyWeekday) return onDay
        return onDay || onWeekday
    }

    /** Whether the expression names this wall-clock minute. */
    matches(wall: Temporal.PlainDateTime): boolean {
        return this.minutes.has(wall.minute) && this.hours.has(wall.hour) && this.months.has(wall.month) && this.#dayMatches(wall)
    }

    /**
     * Whether a task with this expression is due at `instant`'s minute in `zone`. A minute after a skipped hour also
     * runs, once, what the skipped minutes named; a repeated hour runs a task at set hours only the first time.
     */
    isDue(instant: Temporal.Instant, zone: string): boolean {
        const local = floorToMinute(instant).toZonedDateTimeISO(zone)
        const wall = local.toPlainDateTime()
        const earliest = wall.toZonedDateTime(zone, { disambiguation: 'earlier' })
        if (Temporal.ZonedDateTime.compare(earliest, local) < 0) {
            // This wall time came once already, before the clock went back.
            return !this.setHours && this.matches(wall)
        }
        if (this.matches(wall)) return true
        if (!this.setHours) return false
        const before = local.subtract({ minutes: 1 }).toPlainDateTime()
        const skipped = before.until(wall, { largestUnit: 'minutes' }).minutes - 1
        for (let minute = 1; minute <= skipped; minute++) {
            if (this.matches(before.add({ minutes: minute }))) return true
        }
        return false
    }

    /** The first instant after `after` at which a task with this expression is due in `zone`, or null within five years. */
    next(after: Temporal.Instant, zone: string): Temporal.ZonedDateTime | null {
        // From three hours of wall time back, so that the second pass of a repeated hour is found.
        const from = after.toZonedDateTimeISO(zone).toPlainDateTime().subtract({ hours: 3 })
        const first = from.toPlainDate()
        const hours = [...this.hours].sort((a, b) => a - b)
        const minutes = [...this.minutes].sort((a, b) => a - b)
        let date = first
        for (let day = 0; day < 366 * 5; day++, date = date.add({ days: 1 })) {
            if (!this.months.has(date.month) || !this.#dayMatches(date)) continue
            const onFirst = day === 0
            for (const hour of hours) {
                if (onFirst && hour < from.hour) continue
                for (const minute of minutes) {
                    if (onFirst && hour === from.hour && minute < from.minute) continue
                    const found = this.#when(date.toPlainDateTime({ hour, minute }), zone, after)
                    if (found !== null) return found
                }
            }
        }
        return null
    }

    /** When a matching wall time runs, by the daylight-saving rules, if that is after `after`. */
    #when(wall: Temporal.PlainDateTime, zone: string, after: Temporal.Instant): Temporal.ZonedDateTime | null {
        const earlier = wall.toZonedDateTime(zone, { disambiguation: 'earlier' })
        const later = wall.toZonedDateTime(zone, { disambiguation: 'later' })
        const candidates: Temporal.ZonedDateTime[] = []
        if (Temporal.PlainDateTime.compare(earlier.toPlainDateTime(), wall) !== 0) {
            // Skipped: a task at set hours runs at the first minute after the gap.
            if (this.setHours) {
                const transition = earlier.getTimeZoneTransition('next')
                if (transition !== null) candidates.push(transition)
            }
        } else {
            candidates.push(earlier)
            if (!this.setHours && Temporal.ZonedDateTime.compare(earlier, later) !== 0) candidates.push(later)
        }
        return candidates.find((candidate) => Temporal.Instant.compare(candidate.toInstant(), after) > 0) ?? null
    }
}

function floorToMinute(instant: Temporal.Instant): Temporal.Instant {
    return instant.round({ smallestUnit: 'minute', roundingMode: 'floor' })
}

function parseValue(expression: string, raw: string, field: Field): number {
    const upper = raw.toUpperCase()
    const named = field.names?.indexOf(upper) ?? -1
    if (named !== -1) return named + (field.name === 'month' ? 1 : 0)
    if (!/^\d+$/.test(raw)) {
        throw new CronExpressionError(
            expression,
            `has "${raw}" in its ${field.name} field, which is not a number${field.names === undefined ? '' : ` or a name (${field.names[0]}…)`}.`,
        )
    }
    const value = Number(raw)
    if (value < field.min || value > field.max) {
        throw new CronExpressionError(expression, `has ${value} in its ${field.name} field, outside ${field.min}–${field.max}.`)
    }
    return value
}

function parseField(expression: string, text: string, field: Field): Set<number> {
    const values = new Set<number>()
    for (const part of text.split(',')) {
        if (part === '') throw new CronExpressionError(expression, `has an empty item in its ${field.name} field.`)
        const [range, stepText, extra] = part.split('/')
        if (extra !== undefined) throw new CronExpressionError(expression, `has "${part}" in its ${field.name} field, with two steps.`)
        let step = 1
        if (stepText !== undefined) {
            if (!/^\d+$/.test(stepText) || Number(stepText) === 0) {
                throw new CronExpressionError(
                    expression,
                    `has the step "${stepText}" in its ${field.name} field. A step is a whole number above 0.`,
                )
            }
            step = Number(stepText)
        }
        let from: number
        let to: number
        if (range === '*' || range === '?') {
            from = field.min
            to = field.name === 'day of week' ? 6 : field.max
        } else if (range!.includes('-')) {
            const [low, high, extra] = range!.split('-') as [string, string, string | undefined]
            if (extra !== undefined) {
                throw new CronExpressionError(
                    expression,
                    `has the range "${range}" in its ${field.name} field. A range is two values joined by -, such as 1-5.`,
                )
            }
            from = parseValue(expression, low, field)
            to = parseValue(expression, high, field)
            if (from > to) {
                throw new CronExpressionError(expression, `has the range "${range}" in its ${field.name} field, which runs backwards.`)
            }
        } else {
            from = parseValue(expression, range!, field)
            to = stepText === undefined ? from : field.name === 'day of week' ? 6 : field.max
        }
        for (let value = from; value <= to; value += step) values.add(value)
    }
    return values
}
