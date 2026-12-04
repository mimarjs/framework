import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { formatList, truncate } from '../../src/support/text.ts'
import { deepFreeze, isJsonValue } from '../../src/support/types.ts'
import { millisecondsToDuration, parseDurationMilliseconds, parseSizeBytes } from '../../src/support/units.ts'

describe('durations', () => {
    test('compact and word forms parse to milliseconds', () => {
        assert.equal(parseDurationMilliseconds('500ms'), 500)
        assert.equal(parseDurationMilliseconds('10s'), 10_000)
        assert.equal(parseDurationMilliseconds('5m'), 300_000)
        assert.equal(parseDurationMilliseconds('2h'), 7_200_000)
        assert.equal(parseDurationMilliseconds('1d'), 86_400_000)
        assert.equal(parseDurationMilliseconds('1w'), 604_800_000)
        assert.equal(parseDurationMilliseconds('1.5h'), 5_400_000)
        assert.equal(parseDurationMilliseconds('5 minutes'), 300_000)
        assert.equal(parseDurationMilliseconds('1 minute'), 60_000)
        assert.equal(parseDurationMilliseconds('3 days'), 259_200_000)
        assert.equal(parseDurationMilliseconds('250 milliseconds'), 250)
        // spaces around the number are accepted, as TypeScript's `${number}` accepts them
        assert.equal(parseDurationMilliseconds('10 s'), 10_000)
        assert.equal(parseDurationMilliseconds(' 5m'), 300_000)
    })

    test('anything else is rejected', () => {
        for (const text of ['', '10', 's', '10sec', '-5s', 'ten seconds', '5mins', 'NaNs', 'Infinitys', '5 fortnights']) {
            assert.equal(parseDurationMilliseconds(text), null, text)
        }
    })

    test('days are exact multiples of 24 hours, balanced up to hours', () => {
        assert.equal(millisecondsToDuration(86_400_000).toString(), 'PT24H')
        assert.equal(millisecondsToDuration(90_061_001).toString(), 'PT25H1M1.001S')
    })
})

describe('sizes', () => {
    test('units are powers of 1024, bare numbers are bytes', () => {
        assert.equal(parseSizeBytes('512b'), 512)
        assert.equal(parseSizeBytes('1kb'), 1024)
        assert.equal(parseSizeBytes('2mb'), 2 * 1024 ** 2)
        assert.equal(parseSizeBytes('1gb'), 1024 ** 3)
        assert.equal(parseSizeBytes('1.5kb'), 1536)
        assert.equal(parseSizeBytes('2MB'), 2 * 1024 ** 2)
        assert.equal(parseSizeBytes('4096'), 4096)
    })

    test('anything else is rejected', () => {
        for (const text of ['', 'mb', '-1kb', '1.5', '2tb', 'big']) assert.equal(parseSizeBytes(text), null, text)
        assert.equal(parseSizeBytes('2 mb'), 2 * 1024 ** 2)
    })
})

describe('text', () => {
    test('formatList joins and counts the rest', () => {
        assert.equal(formatList([]), 'none')
        assert.equal(formatList(['a']), 'a')
        assert.equal(formatList(['a', 'b', 'c']), 'a, b and c')
        assert.equal(formatList(['a', 'b', 'c', 'd'], 2), 'a, b and 2 more')
    })

    test('truncate keeps short text and marks cut text', () => {
        assert.equal(truncate('short'), 'short')
        assert.equal(truncate('x'.repeat(10), 5), 'xxxx…')
    })
})

describe('types', () => {
    test('isJsonValue accepts JSON data only', () => {
        const shared = { a: 1 }
        assert.equal(isJsonValue({ a: [1, 'two', true, null, { b: shared, c: shared }] }), true)
        for (const value of [undefined, () => 1, 1n, Number.NaN, Infinity, new Date(), new Map(), Symbol('x')]) {
            assert.equal(isJsonValue(value), false, String(value))
        }
        const cyclic: Record<string, unknown> = {}
        cyclic.self = cyclic
        assert.equal(isJsonValue(cyclic), false)
    })

    test('deepFreeze freezes nested objects and arrays', () => {
        const value = deepFreeze({ a: { b: [1, { c: 2 }] } })
        assert.ok(Object.isFrozen(value.a))
        assert.ok(Object.isFrozen(value.a.b))
        assert.ok(Object.isFrozen(value.a.b[1]))
    })
})
