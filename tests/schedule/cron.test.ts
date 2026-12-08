// The cron matcher: a table of expressions and minutes cross-checked against a reference implementation's published
// cases, the next minute an expression names, expressions that are refused, and the daylight-saving rules in two
// time zones: a task at set hours catches up after a skipped hour and runs once in a repeated one; a task that runs
// every hour follows the clock.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import vm from 'node:vm'
import { CronExpression } from 'mimarjs/schedule'

const wall = (text: string) => Temporal.PlainDateTime.from(text)
const instant = (text: string) => Temporal.Instant.from(text)

/** `work()`, stopped with ERR_SCRIPT_EXECUTION_TIMEOUT after `milliseconds`: a loop that does not end fails, not hangs. */
function within<T>(milliseconds: number, work: () => T): T {
    return vm.runInNewContext('work()', { work }, { timeout: milliseconds }) as T
}

describe('matching', () => {
    const cases: [string, string, boolean][] = [
        ['*/15 * * * *', '2026-10-05T13:45', true],
        ['*/15 * * * *', '2026-10-05T13:46', false],
        ['5-20/5 * * * *', '2026-10-05T13:20', true],
        ['5-20/5 * * * *', '2026-10-05T13:25', false],
        ['10/20 * * * *', '2026-10-05T13:50', true],
        ['10/20 * * * *', '2026-10-05T13:00', false],
        ['0 8-17 * * MON-FRI', '2026-10-09T17:00', true], // a Friday
        ['0 8-17 * * MON-FRI', '2026-10-10T12:00', false],
        ['0 0 * JAN,jul *', '2026-07-01T00:00', true],
        ['0 0 * * 7', '2026-10-04T00:00', true], // a Sunday
        ['0 0 * * 0', '2026-10-04T00:00', true],
        // Both day fields restricted: either one matches.
        ['0 0 1 * MON', '2026-10-05T00:00', true],
        ['0 0 1 * MON', '2026-10-01T00:00', true], // a Thursday
        ['0 0 1 * MON', '2026-10-06T00:00', false],
        // One day field restricted: both must match.
        ['0 0 * * MON', '2026-10-01T00:00', false],
        ['0 0 ? * MON', '2026-10-05T00:00', true],
        ['0 15 L * *', '2026-02-28T15:00', true],
        ['0 15 L * *', '2028-02-28T15:00', false], // a leap year
        ['0 15 L * *', '2028-02-29T15:00', true],
        ['0 15 1,L * *', '2026-03-01T15:00', true],
        ['0 0 1 1-12/3 *', '2026-07-01T00:00', true],
        ['0 0 1 1-12/3 *', '2026-08-01T00:00', false],
        ['@daily', '2026-10-05T00:00', true],
        ['@hourly', '2026-10-05T13:01', false],
    ]
    for (const [expression, at, expected] of cases) {
        test(`${expression} at ${at}: ${expected}`, () => {
            assert.equal(new CronExpression(expression).matches(wall(at)), expected)
        })
    }
})

describe('the next minute', () => {
    const cases: [string, string, string][] = [
        ['* * * * *', '2026-10-05T13:45Z', '2026-10-05T13:46:00+00:00[UTC]'],
        ['30 2 * * *', '2026-10-05T13:45Z', '2026-10-06T02:30:00+00:00[UTC]'],
        ['0 0 1 1 *', '2026-10-05T13:45Z', '2027-01-01T00:00:00+00:00[UTC]'],
        ['0 15 L * *', '2026-02-10T00:00Z', '2026-02-28T15:00:00+00:00[UTC]'],
        ['0 0 29 2 *', '2026-03-01T00:00Z', '2028-02-29T00:00:00+00:00[UTC]'],
        ['0 0 29 2 *', '2024-02-29T00:00Z', '2028-02-29T00:00:00+00:00[UTC]'],
        ['*/5 * * * *', '2026-10-05T13:45:30Z', '2026-10-05T13:50:00+00:00[UTC]'],
    ]
    for (const [expression, after, expected] of cases) {
        test(`${expression} after ${after}`, () => {
            assert.equal(new CronExpression(expression).next(instant(after), 'UTC')?.toString(), expected)
        })
    }

    test('is null for a day that never comes', () => {
        assert.equal(new CronExpression('0 0 30 2 *').next(instant('2026-01-01T00:00Z'), 'UTC'), null)
    })

    test('gives up on a day that never comes within five years, quickly', () => {
        for (const expression of ['* * 31 2 *', '0 0 30 2 *', '0 0 31 4,6,9,11 *']) {
            const cron = new CronExpression(expression)
            assert.equal(
                within(250, () => cron.next(instant('2026-01-01T00:00Z'), 'Europe/Paris')),
                null,
                expression,
            )
        }
    })

    test('is read in the time zone given', () => {
        assert.equal(
            new CronExpression('0 8 * * 1-5').next(instant('2026-12-06T12:00Z'), 'Asia/Tokyo')?.toString(),
            '2026-12-07T08:00:00+09:00[Asia/Tokyo]',
        )
    })
})

describe('refused expressions', () => {
    const cases: [string, RegExp][] = [
        ['* * * *', /has 4 fields\. Write five: minute, hour, day of month, month and day of week/],
        ['60 * * * *', /has 60 in its minute field, outside 0–59/],
        ['* 24 * * *', /has 24 in its hour field, outside 0–23/],
        ['* * 0 * *', /has 0 in its day of month field, outside 1–31/],
        ['* * * 13 *', /has 13 in its month field, outside 1–12/],
        ['* * * * 8', /has 8 in its day of week field, outside 0–7/],
        ['*/0 * * * *', /has the step "0" in its minute field\. A step is a whole number above 0/],
        ['20-10 * * * *', /has the range "20-10" in its minute field, which runs backwards/],
        ['1-2-3 * * * *', /has the range "1-2-3" in its minute field\. A range is two values joined by -, such as 1-5/],
        ['* * * * MON-TUE-WED', /has the range "MON-TUE-WED" in its day of week field\. A range is two values joined by -/],
        ['* * * FOO *', /has "FOO" in its month field, which is not a number or a name \(JAN…\)/],
        ['1,,2 * * * *', /has an empty item in its minute field/],
        // Not nicknames: names of Object.prototype.
        ['__proto__', /has 1 field\./],
        ['constructor', /has 1 field\./],
    ]
    for (const [expression, message] of cases) {
        test(expression, () => {
            // Within a time limit: a step of 0 that got through would loop for ever.
            assert.throws(() => within(1000, () => new CronExpression(expression)), { code: 'E_CRON_EXPRESSION', message })
        })
    }
})

// Paris: the clock goes from 02:00 to 03:00 on 2026-03-29 (at 01:00 UTC), and from 03:00 back to 02:00 on 2026-10-25
// (at 01:00 UTC). New York: from 02:00 to 03:00 on 2026-03-08 (07:00 UTC), and from 02:00 back to 01:00 on 2026-11-01
// (06:00 UTC).
describe('daylight-saving changes', () => {
    const due = (expression: string, at: string, zone: string) => new CronExpression(expression).isDue(instant(at), zone)

    const cases: [string, string, string, string, boolean][] = [
        ['a task at a skipped time runs at the first minute after the gap', '30 2 * * *', '2026-03-29T01:00Z', 'Europe/Paris', true],
        ['and only then', '30 2 * * *', '2026-03-29T01:01Z', 'Europe/Paris', false],
        ['a task at 03:00 runs once at 03:00', '0 3 * * *', '2026-03-29T01:00Z', 'Europe/Paris', true],
        ['a task every hour skips the hour that is not there', '30 * * * *', '2026-03-29T01:00Z', 'Europe/Paris', false],
        ['and runs on the clock after it', '30 * * * *', '2026-03-29T01:30Z', 'Europe/Paris', true],
        ['a task at a repeated time runs the first time', '30 2 * * *', '2026-10-25T00:30Z', 'Europe/Paris', true],
        ['and not the second', '30 2 * * *', '2026-10-25T01:30Z', 'Europe/Paris', false],
        ['a task every hour runs in both passes', '30 * * * *', '2026-10-25T01:30Z', 'Europe/Paris', true],
        ['New York: a skipped 02:15 runs at 03:00', '15 2 * * *', '2026-03-08T07:00Z', 'America/New_York', true],
        ['New York: a repeated 01:30 runs the first time', '30 1 * * *', '2026-11-01T05:30Z', 'America/New_York', true],
        ['New York: not the second', '30 1 * * *', '2026-11-01T06:30Z', 'America/New_York', false],
        ['New York: every 30 minutes runs in the second pass', '*/30 * * * *', '2026-11-01T06:30Z', 'America/New_York', true],
    ]
    for (const [name, expression, at, zone, expected] of cases) {
        test(name, () => {
            assert.equal(due(expression, at, zone), expected)
        })
    }

    test('the next run follows the same rules', () => {
        const next = (expression: string, after: string, zone: string) =>
            new CronExpression(expression).next(instant(after), zone)?.toString()
        assert.equal(next('30 2 * * *', '2026-03-28T23:00Z', 'Europe/Paris'), '2026-03-29T03:00:00+02:00[Europe/Paris]')
        assert.equal(next('30 * * * *', '2026-10-25T00:30Z', 'Europe/Paris'), '2026-10-25T02:30:00+01:00[Europe/Paris]')
        assert.equal(next('30 2 * * *', '2026-10-25T00:30Z', 'Europe/Paris'), '2026-10-26T02:30:00+01:00[Europe/Paris]')
        assert.equal(next('15 2 * * *', '2026-03-08T06:00Z', 'America/New_York'), '2026-03-08T03:00:00-04:00[America/New_York]')
    })
})
