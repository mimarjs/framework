// Plain data as text: what round-trips through encodePlainData and decodePlainData, and what is refused, with where.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { column, Model } from '../../src/model/index.ts'
import { decodePlainData, encodePlainData, NotPlainDataError } from '../../src/support/index.ts'

const roundTrip = (value: unknown) => decodePlainData(encodePlainData(value))

class Post extends Model('posts', { id: column.id(), title: column.string() }) {}

describe('plain data', () => {
    test('JSON values come back as they went in', () => {
        for (const value of [null, true, false, 0, -1.5, 1e21, '', 'héllo 👋', [], [1, [2, [3]]], {}, { a: { b: [null, 'c'] } }]) {
            assert.deepEqual(roundTrip(value), value)
        }
        assert.equal(encodePlainData({ text: 'x' }), '{"text":"x"}', 'plain JSON is stored as plain JSON')
    })

    test('Temporal values come back as the same kind of value', () => {
        const values = {
            instant: Temporal.Instant.from('2026-12-06T10:00:00.123456789Z'),
            zoned: Temporal.ZonedDateTime.from('2026-12-06T13:00:00+03:00[Asia/Riyadh]'),
            date: Temporal.PlainDate.from('2026-12-06'),
            time: Temporal.PlainTime.from('13:45:10'),
            dateTime: Temporal.PlainDateTime.from('2026-12-06T13:45'),
            yearMonth: Temporal.PlainYearMonth.from('2026-12'),
            monthDay: Temporal.PlainMonthDay.from('12-06'),
            duration: Temporal.Duration.from({ hours: 1, minutes: 30 }),
        }
        const back = roundTrip(values) as typeof values
        for (const [name, value] of Object.entries(values)) {
            const revived = back[name as keyof typeof values]
            assert.equal(Object.getPrototypeOf(revived), Object.getPrototypeOf(value), name)
            assert.equal(revived.toString(), value.toString(), name)
        }
        assert.ok(Temporal.Instant.compare(roundTrip(values.instant) as Temporal.Instant, values.instant) === 0)
    })

    test('an object with a key of its own named $mimar or __proto__ comes back as it was', () => {
        const tagged = { $mimar: 'Instant', value: '2026-12-06T10:00:00Z' }
        assert.deepEqual(roundTrip(tagged), tagged)
        assert.deepEqual(roundTrip({ nested: { $mimar: 'object', value: 1 } }), { nested: { $mimar: 'object', value: 1 } })
        const proto = JSON.parse('{"__proto__": {"admin": true}, "name": "x"}') as Record<string, unknown>
        const back = roundTrip(proto) as Record<string, unknown>
        assert.equal(Object.getPrototypeOf(back), Object.prototype)
        assert.deepEqual(Object.keys(back), ['__proto__', 'name'])
        assert.equal((back as { admin?: unknown }).admin, undefined)
    })

    test('undefined object keys are left out and undefined array items become null, as in JSON', () => {
        assert.deepEqual(roundTrip({ a: undefined, b: 1 }), { b: 1 })
        assert.deepEqual(roundTrip([undefined, 1]), [null, 1])
        assert.deepEqual(roundTrip(Object.assign(Object.create(null), { a: 1 })), { a: 1 })
    })

    test('anything else is refused with where it is and what it is', () => {
        const refused = (value: unknown, path: string, found: string) => {
            assert.throws(
                () => encodePlainData(value),
                (error: unknown) => {
                    assert.ok(error instanceof NotPlainDataError)
                    assert.equal(error.path, path)
                    assert.equal(error.found, found)
                    return true
                },
            )
        }
        refused(undefined, '', 'undefined')
        refused(Number.NaN, '', 'NaN')
        refused({ n: Number.POSITIVE_INFINITY }, 'n', 'Infinity')
        refused({ big: 1n }, 'big', 'a bigint')
        refused({ list: [1, () => {}] }, 'list[1]', 'a function')
        refused({ 'odd key': Symbol('s') }, '["odd key"]', 'a symbol')
        refused({ when: new Date(0) }, 'when', 'a Date')
        refused({ tags: new Set(['a']) }, 'tags', 'a Set')
        refused(new Map(), '', 'a Map')
        refused({ items: [{ at: new (class Point {})() }] }, 'items[0].at', 'a Point')
        refused(new Uint8Array(1), '', 'a Uint8Array')
        const cycle: Record<string, unknown> = {}
        cycle.self = cycle
        refused(cycle, 'self', 'a reference back to a value that contains it')
    })

    test('the same object twice is not a cycle', () => {
        const shared = { n: 1 }
        assert.deepEqual(roundTrip({ a: shared, b: shared }), { a: { n: 1 }, b: { n: 1 } })
    })

    test('a model is refused by name, so the message can say what to cache instead', () => {
        const post = Object.assign(Object.create(Post.prototype) as Post, { id: 1, title: 'Hello' })
        assert.throws(
            () => encodePlainData({ posts: [post] }),
            (error: unknown) => {
                assert.ok(error instanceof NotPlainDataError)
                assert.equal(error.path, 'posts[0]')
                assert.equal(error.found, 'a Post model')
                assert.equal(error.model, 'Post')
                return true
            },
        )
    })
})
