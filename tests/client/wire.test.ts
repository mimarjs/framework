// One table for the wire rules: each row is checked twice, at run time (`toWire(value)` is the expected value) and when
// the file is compiled (`Wire<typeof value>` is exactly the type of the expected value). A rule that changes on one
// side and not the other fails one of the two.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Wire } from '../../src/client/index.ts'
import { Password } from '../../src/hash/index.ts'
import { toWire, toWireSymbol } from '../../src/http/index.ts'
import { column, Model, Paginator, type RuntimeModel } from '../../src/model/index.ts'
import { infoOf } from '../../src/model/model.ts'
import { hydrateRow } from '../../src/model/query.ts'
import { openScope } from '../../src/scope/index.ts'
import { type Equal, systemClock } from '../../src/support/index.ts'

/** The row's check: compiles only when `Wire<V>` is exactly `W`, and passes only when `toWire(value)` equals `wire`. */
function agree<V, W>(value: V, wire: W, ..._sameType: Equal<Wire<V>, W> extends true ? [] : ['Wire<V> is not the expected type']) {
    assert.deepStrictEqual(toWire(value), wire)
}

class Member extends Model('client_members', {
    id: column.id(),
    name: column.string(),
    password: column.password(),
    token: column.string().nullable().hidden(),
    joinedAt: column.timestamp(),
    birthday: column.date().nullable(),
    score: column.bigint().asBigInt(),
    avatar: column.binary().nullable(),
    embedding: column.vector(2),
}) {
    greeting(): string {
        return `Hello, ${this.name}`
    }
}

function member(): Member {
    return openScope(
        { environment: 'production', clock: systemClock, timeZone: 'UTC', resolve: () => assert.fail('not used'), report: () => {} },
        'test',
    ).run(
        () =>
            hydrateRow(
                infoOf(Member as unknown as RuntimeModel),
                {
                    id: 1,
                    name: 'Ada',
                    password: '$argon2id$v=19$m=65536,t=3,p=4$c2FsdA$aGFzaA',
                    token: 'secret',
                    joined_at: '2026-12-05 10:00:00',
                    birthday: null,
                    score: 9007199254740993n,
                    avatar: new Uint8Array([1, 2]),
                    embedding: '[0.5,0.25]',
                },
                true,
                undefined,
            ) as Member,
    )
}

test('toWire and Wire<T> agree on every rule', () => {
    // values that stay
    agree('text', 'text')
    agree(42, 42)
    agree(true, true)
    agree(null, null)
    // values that become strings
    agree(12n, '12')
    agree(Temporal.Instant.from('2026-12-05T10:00:00Z'), '2026-12-05T10:00:00Z')
    agree(Temporal.PlainDate.from('2026-12-05'), '2026-12-05')
    agree(Temporal.PlainTime.from('10:30'), '10:30:00')
    agree(Temporal.PlainDateTime.from('2026-12-05T10:30'), '2026-12-05T10:30:00')
    agree(Temporal.ZonedDateTime.from('2026-12-05T10:30[UTC]'), '2026-12-05T10:30:00+00:00[UTC]')
    agree(Temporal.Duration.from({ hours: 2 }), 'PT2H')
    agree(new Uint8Array([1, 2, 3]), 'AQID')
    // collections
    agree(new Float32Array([0.5, 0.25]), [0.5, 0.25])
    agree(new Map([['a', 1n]]), { a: '1' } as { [key: string]: string })
    agree(new Set(['a', 'b']), ['a', 'b'])
    agree([1n, 2n], ['1', '2'])
    agree([1, undefined] as (number | undefined)[], [1, null] as (number | null)[])
    // objects
    agree({ name: 'a', at: Temporal.PlainDate.from('2026-12-05') }, { name: 'a', at: '2026-12-05' })
    agree({ kept: 1, method: () => 1 }, { kept: 1 })
    agree({ kept: 1 as number | undefined, gone: undefined }, { kept: 1 } as { kept?: number })
    agree({ readonly: [1] as readonly number[] } as const, { readonly: [1] } as { readonly: number[] })
    agree({ toJSON: () => ({ total: 2n }) }, { total: '2' })
    agree({ [toWireSymbol]: () => ({ id: 7 }), ignored: 'x' }, { id: 7 })
    agree(new Date('2026-12-05T10:00:00Z'), '2026-12-05T10:00:00.000Z')
    // a paginator, as its toJSON gives it
    const page = new Paginator({ data: [{ id: 1n }], total: 1, perPage: 15, currentPage: 1, path: '/posts' })
    agree(page, {
        data: [{ id: '1' }],
        currentPage: 1,
        perPage: 15,
        total: 1,
        lastPage: 1,
        from: 1,
        to: 1,
        path: '/posts',
        firstPageUrl: '/posts?page=1',
        lastPageUrl: '/posts?page=1',
        nextPageUrl: null,
        prevPageUrl: null,
        links: [
            { url: null, label: '« Previous', page: null, active: false },
            { url: '/posts?page=1', label: '1', page: 1, active: true },
            { url: null, label: 'Next »', page: null, active: false },
        ],
    } as {
        data: { id: string }[]
        currentPage: number
        perPage: number
        total: number
        lastPage: number
        from: number | null
        to: number | null
        path: string
        firstPageUrl: string
        lastPageUrl: string
        nextPageUrl: string | null
        prevPageUrl: string | null
        links: { url: string | null; label: string; page: number | null; active: boolean }[]
    })
    // a model row: its columns without hidden ones and methods, each as its own wire value
    agree(member(), {
        id: 1,
        name: 'Ada',
        joinedAt: '2026-12-05T10:00:00Z',
        birthday: null,
        score: '9007199254740993',
        avatar: 'AQI=',
        embedding: [0.5, 0.25],
    } as { id: number; name: string; joinedAt: string; birthday: string | null; score: string; avatar: string | null; embedding: number[] })
})

test('a row sends the relationships loaded on it, each by the same rules', () => {
    const row = member()
    const friend = member()
    // As eager loading sets them: an own property named for the relationship.
    ;(row as unknown as Record<string, unknown>).friends = [friend]
    const wire = toWire(row) as Record<string, unknown>
    assert.deepStrictEqual(wire.friends, [toWire(friend)])
    assert.deepStrictEqual(Object.keys(wire), ['id', 'name', 'joinedAt', 'birthday', 'score', 'avatar', 'embedding', 'friends'])
})

test('a Password is refused at run time and is never in the type', () => {
    assert.throws(() => toWire({ user: { password: new Password('secret-words') } }), { code: 'E_PASSWORD_ON_WIRE' })
    const typed: Equal<Wire<{ password: Password }>, { password: never }> = true
    assert.ok(typed)
})
