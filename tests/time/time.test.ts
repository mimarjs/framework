import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openScope, type ScopeApplication } from '../../src/scope/index.ts'
import { ago, duration, fromDate, humanize, milliseconds, now, TestClock, toDate, today } from '../../src/time/time.ts'

function application(clock = new TestClock(), timeZone = 'UTC'): ScopeApplication & { clock: TestClock } {
    return {
        environment: 'testing',
        clock,
        timeZone,
        resolve: () => {
            throw new Error('not used')
        },
        report: () => {},
    }
}

test('now() and today() read the application clock', () => {
    const app = application()
    app.clock.freeze(Temporal.Instant.from('2026-12-04T23:30:00Z'))
    openScope(app, 'test').run(() => {
        assert.equal(now().toString(), '2026-12-04T23:30:00Z')
        assert.equal(today().toString(), '2026-12-04')
        assert.equal(today('Asia/Riyadh').toString(), '2026-12-05')
    })
    const riyadh = application(new TestClock(), 'Asia/Riyadh')
    riyadh.clock.freeze(Temporal.Instant.from('2026-12-04T23:30:00Z'))
    openScope(riyadh, 'test').run(() => assert.equal(today().toString(), '2026-12-05'))
})

test('outside a scope, now() says how to open one', () => {
    assert.throws(() => now(), {
        code: 'E_OUTSIDE_SCOPE',
        message:
            'now() was called outside an application scope. Call it inside a request, command, job or test, or wrap the call in app.scope(() => ...).',
    })
})

test('two applications keep their own clocks', () => {
    const first = application()
    const second = application()
    first.clock.freeze(Temporal.Instant.from('2020-01-01T00:00:00Z'))
    second.clock.freeze(Temporal.Instant.from('2030-01-01T00:00:00Z'))
    openScope(first, 'test').run(() => assert.equal(now().toString(), '2020-01-01T00:00:00Z'))
    openScope(second, 'test').run(() => assert.equal(now().toString(), '2030-01-01T00:00:00Z'))
})

test('the test clock travels, freezes and comes back', () => {
    const clock = new TestClock()
    const start = Temporal.Instant.from('2026-01-01T00:00:00Z')
    clock.freeze(start)
    clock.travel('25 hours')
    assert.equal(clock.now().toString(), '2026-01-02T01:00:00Z')
    clock.travelTo(start)
    assert.equal(clock.now().toString(), '2026-01-01T00:00:00Z')
    clock.travelBack()
    assert.equal(clock.frozen, false)
    const real = Temporal.Now.instant()
    assert.ok(Math.abs(Number(clock.now().epochMilliseconds - real.epochMilliseconds)) < 1000)
    clock.travel('1d')
    assert.ok(Number(clock.now().epochMilliseconds - real.epochMilliseconds) >= 86_399_000)
})

test('duration accepts the literal grammar and says what is wrong', () => {
    assert.equal(duration('90m').toString(), 'PT1H30M')
    assert.equal(duration('1d').toString(), 'PT24H')
    const value = Temporal.Duration.from({ seconds: 5 })
    assert.equal(duration(value), value)
    assert.throws(() => duration('soon' as never), {
        code: 'E_INVALID_DURATION',
        message: `"soon" is not a duration. Write it like '500ms', '30s', '5m', '2h', '1d', '1w', or '5 minutes', or pass a Temporal.Duration.`,
    })
    assert.equal(milliseconds('2s'), 2000)
    for (const text of ['500ms', '1.5s', '0.0004s', '1.0005ms', '5m', '2 hours', '1d', '1w', '3 milliseconds'] as const) {
        assert.equal(milliseconds(text), duration(text).total('milliseconds'), text)
    }
    assert.throws(() => milliseconds('soon' as never), { code: 'E_INVALID_DURATION' })
    assert.throws(() => milliseconds(Temporal.Duration.from({ months: 1 })), { code: 'E_CALENDAR_DURATION' })
})

test('humanize and ago', () => {
    assert.equal(humanize('500ms'), 'less than a second')
    assert.equal(humanize('1s'), '1 second')
    assert.equal(humanize('150s'), '2 minutes')
    assert.equal(humanize('2h'), '2 hours')
    assert.equal(humanize('3d'), '3 days')
    assert.equal(humanize('15d'), '2 weeks')
    const at = Temporal.Instant.from('2026-12-04T12:00:00Z')
    assert.equal(ago(at, at.add({ minutes: 5 })), '5 minutes ago')
    assert.equal(ago(at.add({ hours: 49 }), at), 'in 2 days')
    assert.equal(ago(at, at.add({ milliseconds: 300 })), 'just now')
})

test('Date at the boundary', () => {
    const instant = Temporal.Instant.from('2026-12-04T10:15:30.123Z')
    assert.equal(toDate(instant).toISOString(), '2026-12-04T10:15:30.123Z')
    assert.equal(fromDate(new Date('2026-12-04T10:15:30.123Z')).toString(), '2026-12-04T10:15:30.123Z')
    assert.throws(() => fromDate(new Date('nonsense')), { code: 'E_INVALID_DATE' })
})
