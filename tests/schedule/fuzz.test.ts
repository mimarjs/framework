// Fuzz tests for cron expressions. Any text parses or is refused with E_CRON_EXPRESSION; a parsed expression holds only
// values its fields allow; and the next run it finds, in any time zone, is after the moment asked about and due then.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { CronExpression, CronExpressionError } from '../../src/schedule/index.ts'
import { ascii, forAll, type Random } from '../fixtures/fuzz.ts'

const tokens = ['*', '?', '/', '-', ',', 'L', 'l', '0', '1', '5', '7', '12', '15', '23', '24', '29', '31', '32', '59', '60', '99']
const words = ['MON', 'sun', 'Sat', 'JAN', 'dec', 'FOO', 'L', 'constructor', '__proto__', 'toString', '00', '007', '1e1', '0x1']
const nicknames = ['@daily', '@HOURLY', '@yearly', '@weekly', '@reboot', '@', '@constructor', '@__proto__', 'constructor', '__proto__']
const zones = ['UTC', 'Europe/London', 'America/New_York', 'Australia/Lord_Howe', 'Asia/Kathmandu', 'Pacific/Apia']

function field(random: Random): string {
    return random.chance(0.15) ? random.pick(words) : random.string(tokens, 5) || '*'
}

function expression(random: Random): string {
    const kind = random.int(10)
    if (kind === 0) return random.pick(nicknames)
    if (kind === 1) return random.string([...ascii, ...tokens, ' ', '\t'], 20)
    const count = random.chance(0.85) ? 5 : random.int(8)
    return Array.from({ length: count }, () => field(random)).join(random.pick([' ', ' ', '  ', '\t']))
}

function parse(text: string): CronExpression | null {
    try {
        return new CronExpression(text)
    } catch (error) {
        assert.ok(error instanceof CronExpressionError, `threw ${String(error)}`)
        assert.equal(error.code, 'E_CRON_EXPRESSION')
        return null
    }
}

function assertWithin(values: ReadonlySet<number>, min: number, max: number) {
    for (const value of values) assert.ok(Number.isInteger(value) && value >= min && value <= max, `${value} outside ${min}–${max}`)
}

describe('cron expressions', () => {
    test('any text parses within the fields’ ranges or is refused with E_CRON_EXPRESSION', async () => {
        let parsed = 0
        await forAll(expression, (text) => {
            const cron = parse(text)
            if (cron === null) return
            parsed++
            assertWithin(cron.minutes, 0, 59)
            assertWithin(cron.hours, 0, 23)
            assertWithin(cron.days, 1, 31)
            assertWithin(cron.months, 1, 12)
            assertWithin(cron.weekdays, 0, 6)
        })
        assert.ok(parsed > 0, 'no input parsed')
    })

    test('the next run is after the moment asked about, and due then, in any time zone', async () => {
        const start = Temporal.Instant.from('2026-01-01T00:00:00Z').epochMilliseconds
        const span = 4 * 365 * 24 * 60 * 60 * 1000
        await forAll(
            (random) => ({
                text: expression(random),
                zone: random.pick(zones),
                after: Temporal.Instant.fromEpochMilliseconds(start + random.int(span)),
            }),
            ({ text, zone, after }) => {
                const cron = parse(text)
                if (cron === null) return
                const began = performance.now()
                const next = cron.next(after, zone)
                assert.ok(performance.now() - began < 1000, `next() took ${Math.round(performance.now() - began)} ms`)
                if (next === null) return
                assert.ok(Temporal.Instant.compare(next.toInstant(), after) > 0, `${next} is not after ${after}`)
                assert.equal(next.second, 0)
                assert.ok(cron.isDue(next.toInstant(), zone), `${text} is not due at ${next}`)
            },
        )
    })
})
