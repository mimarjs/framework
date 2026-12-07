import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { inspect } from 'node:util'
import {
    type BindStyle,
    bindValue,
    familyOf,
    formatInstant,
    isoInstantText,
    parseInstant,
    readColumn,
    readInstant,
    readValue,
    safeInteger,
    UnbindableValueError,
    UnreadableValueError,
} from '../../src/db/codec.ts'

const text: BindStyle = { booleans: 'integer', bigints: 'native', instants: 'text', binary: 'uint8array' }
const native: BindStyle = { booleans: 'native', bigints: 'text', instants: 'iso', binary: 'buffer' }

describe('value codecs', () => {
    test('writes instants as fixed-width UTC text that sorts', () => {
        assert.equal(formatInstant(Temporal.Instant.from('2026-12-04T10:00:00Z')), '2026-12-04 10:00:00.000000')
        assert.equal(formatInstant(Temporal.Instant.from('2026-12-04T10:00:00.123456789Z')), '2026-12-04 10:00:00.123456')
        assert.equal(formatInstant(Temporal.Instant.from('2026-12-04T12:00:00+02:00')), '2026-12-04 10:00:00.000000')
        const earlier = formatInstant(Temporal.Instant.from('2026-12-04T09:59:59.999999Z'))
        assert.ok(earlier < formatInstant(Temporal.Instant.from('2026-12-04T10:00:00Z')))
    })

    test('reads timestamps in the forms the databases return', () => {
        const expected = Temporal.Instant.from('2026-12-04T10:00:00.5Z')
        for (const form of [
            '2026-12-04 10:00:00.500000',
            '2026-12-04T10:00:00.5Z',
            '2026-12-04 10:00:00.5+00',
            '2026-12-04 12:00:00.5+02:00',
        ]) {
            assert.ok(parseInstant(form).equals(expected), form)
        }
    })

    test('binds values for each style', () => {
        assert.equal(bindValue(true, 0, text), 1)
        assert.equal(bindValue(false, 0, text), 0)
        assert.equal(bindValue(true, 0, native), true)
        assert.equal(bindValue(2n ** 64n, 0, native), '18446744073709551616')
        assert.equal(bindValue(2n ** 64n, 0, text), 2n ** 64n)
        const instant = Temporal.Instant.from('2026-12-04T10:00:00Z')
        assert.equal(bindValue(instant, 0, text), '2026-12-04 10:00:00.000000')
        assert.equal(bindValue(instant, 0, native), '2026-12-04T10:00:00Z')
        assert.equal(
            bindValue(Temporal.ZonedDateTime.from('2026-12-04T11:00:00+01:00[Europe/Paris]'), 0, text),
            '2026-12-04 10:00:00.000000',
        )
        assert.equal(bindValue(Temporal.PlainDate.from('2026-12-04'), 0, text), '2026-12-04')
        assert.equal(bindValue(Temporal.PlainTime.from('10:30'), 0, text), '10:30:00')
        assert.equal(bindValue({ a: 1 }, 0, text), '{"a":1}')
        assert.equal(bindValue([1, 2], 0, text), '[1,2]')
        assert.ok(Buffer.isBuffer(bindValue(new Uint8Array([1]), 0, native)))
        assert.equal(bindValue(null, 0, text), null)
    })

    test('refuses values a database cannot store, saying what to do', () => {
        assert.throws(
            () => bindValue(undefined, 2, text),
            (error: unknown) => {
                assert.ok(error instanceof UnbindableValueError)
                assert.match(error.message, /position 3 is undefined.*Pass null/)
                return true
            },
        )
        assert.throws(() => bindValue(new Date(), 0, text), /Temporal\.Instant/)
        assert.throws(() => bindValue(Number.NaN, 0, text), /finite numbers/)
        assert.throws(() => bindValue(Number.POSITIVE_INFINITY, 0, text), /finite numbers/)
        assert.throws(() => bindValue(() => 1, 0, text), /a function/)
    })

    test('knows the family of declared column types', () => {
        const cases: [string | null, string][] = [
            ['timestamp(6)', 'instant'],
            ['DATETIME', 'instant'],
            ['timestamp with time zone', 'instant'],
            ['date', 'date'],
            ['time(6)', 'time'],
            ['boolean', 'boolean'],
            ['TINYINT(1)', 'boolean'],
            ['jsonb', 'json'],
            ['BIGINT', 'integer'],
            ['integer', 'integer'],
            ['numeric(12, 2)', 'decimal'],
            ['blob', 'binary'],
            ['bytea', 'binary'],
            ['varbinary(16)', 'binary'],
            ['varchar(255)', 'text'],
            [null, 'unknown'],
        ]
        for (const [declared, family] of cases) assert.equal(familyOf(declared), family, String(declared))
    })

    test('reads values by family', () => {
        assert.equal(readValue(1n, 'boolean'), true)
        assert.equal(readValue(0, 'boolean'), false)
        assert.deepEqual(readValue('{"a":[1]}', 'json'), { a: [1] })
        assert.equal(readValue(12.5, 'decimal'), '12.5')
        assert.ok((readValue('2026-12-04', 'date') as Temporal.PlainDate).equals(Temporal.PlainDate.from('2026-12-04')))
        assert.ok((readValue('2026-12-04 00:00:00', 'date') as Temporal.PlainDate).equals(Temporal.PlainDate.from('2026-12-04')))
        assert.equal(readValue(null, 'instant'), null)
        assert.equal(readValue(5n, 'unknown'), 5)
    })

    test('names the column whose value cannot be read', () => {
        assert.throws(
            () => readColumn('preferences', 'dark mode', 'json'),
            (error: unknown) => {
                assert.ok(error instanceof UnreadableValueError)
                assert.match(error.message, /The column "preferences" holds "dark mode", which cannot be read as JSON/)
                return true
            },
        )
    })

    test('keeps big integers exact', () => {
        assert.equal(safeInteger(BigInt(Number.MAX_SAFE_INTEGER)), Number.MAX_SAFE_INTEGER)
        assert.equal(safeInteger(BigInt(Number.MIN_SAFE_INTEGER)), Number.MIN_SAFE_INTEGER)
        assert.equal(safeInteger(BigInt(Number.MAX_SAFE_INTEGER) + 1n), BigInt(Number.MAX_SAFE_INTEGER) + 1n)
        assert.equal(safeInteger(BigInt(Number.MIN_SAFE_INTEGER) - 1n), BigInt(Number.MIN_SAFE_INTEGER) - 1n)
        assert.equal(safeInteger('7'), '7')
    })
})

describe('timestamps read from the database', () => {
    test('give the text Temporal writes for the UTC forms the databases return', () => {
        for (const form of [
            '2026-12-04 10:00:00',
            '2026-12-04T10:00:00Z',
            '2026-12-04 10:00:00.000000',
            '2026-12-04 10:00:00.500000',
            '2026-12-04 10:00:00.123456789+00',
            '2024-02-29 23:59:59.1+00:00',
            '0000-01-01 00:00:00',
        ]) {
            assert.equal(isoInstantText(form), parseInstant(form).toString(), form)
        }
    })

    test('leave any other text to Temporal', () => {
        for (const form of [
            '2026-12-04 12:00:00+02:00',
            '+002026-12-04T10:00:00Z',
            '2026-12-04 10:00:00.',
            '2026-12-04 10:00:00.1234567891',
            '2025-02-29 10:00:00',
            '2026-12-04 24:00:00',
            '2026-12-04',
            'yesterday',
        ]) {
            assert.equal(isoInstantText(form), null, form)
        }
        assert.ok(readInstant('2026-12-04 12:00:00+02:00').equals(Temporal.Instant.from('2026-12-04T10:00:00Z')))
        assert.throws(() => readInstant('2025-02-29 10:00:00'), RangeError)
        assert.throws(() => readInstant('yesterday'), RangeError)
    })

    test('are instants that work as the ones Temporal makes', () => {
        const stored = readInstant('2026-12-04 10:00:00.500000')
        const instant = Temporal.Instant.from('2026-12-04T10:00:00.5Z')
        assert.ok(stored instanceof Temporal.Instant)
        assert.equal(stored.constructor, Temporal.Instant)
        assert.equal(Object.prototype.toString.call(stored), '[object Temporal.Instant]')
        assert.ok(stored.equals(instant))
        assert.ok(instant.equals(stored))
        assert.equal(Temporal.Instant.compare(stored, instant), 0)
        assert.equal(stored.epochMilliseconds, 1796378400500)
        assert.equal(stored.epochNanoseconds, 1796378400500000000n)
        assert.equal(stored.add({ hours: 1 }).toString(), '2026-12-04T11:00:00.5Z')
        assert.equal(stored.round('second').toString(), '2026-12-04T10:00:01Z')
        assert.equal(stored.since(instant).toString(), 'PT0S')
        assert.equal(stored.toZonedDateTimeISO('Asia/Riyadh').toString(), '2026-12-04T13:00:00.5+03:00[Asia/Riyadh]')
        assert.equal(stored.toLocaleString('en-GB', { timeZone: 'UTC' }), instant.toLocaleString('en-GB', { timeZone: 'UTC' }))
        assert.ok(Temporal.Instant.from(stored).equals(instant))
        assert.equal(inspect(stored), inspect(instant))
    })

    test('are written as the text they were read from', () => {
        const stored = readInstant('2026-12-04 10:00:00.500000')
        assert.equal(stored.toString(), '2026-12-04T10:00:00.5Z')
        assert.equal(String(stored), '2026-12-04T10:00:00.5Z')
        assert.equal(JSON.stringify({ at: stored }), '{"at":"2026-12-04T10:00:00.5Z"}')
        assert.equal(stored.toString({ smallestUnit: 'second' }), '2026-12-04T10:00:00Z')
        assert.equal(stored.toString({ timeZone: 'Asia/Riyadh' }), '2026-12-04T13:00:00.5+03:00')
    })

    test('say how to compare and format them when used as numbers', () => {
        const stored = readInstant('2026-12-04 10:00:00')
        assert.throws(() => stored.valueOf(), /Temporal\.Instant\.compare\(\).*toLocaleString/)
        assert.throws(() => +stored, TypeError)
    })

    test('are what the instant codec reads', () => {
        const value = readValue('2026-12-04 10:00:00.250000', 'instant') as Temporal.Instant
        assert.ok(value instanceof Temporal.Instant)
        assert.equal(value.toString(), '2026-12-04T10:00:00.25Z')
    })
})
