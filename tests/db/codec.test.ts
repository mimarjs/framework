import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
    type BindStyle,
    bindValue,
    familyOf,
    formatInstant,
    parseInstant,
    readColumn,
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
