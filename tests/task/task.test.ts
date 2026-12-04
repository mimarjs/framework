import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { describe, test } from 'node:test'
import { openScope, type ScopeApplication } from '../../src/scope/index.ts'
import { systemClock } from '../../src/support/index.ts'
import { now, TestClock } from '../../src/time/index.ts'
import { map, retry, sleep, TaskTimeoutError, TickRunner, tick, timeout } from '../../src/task/task.ts'

function application(clock = systemClock as ScopeApplication['clock']): ScopeApplication & { reported: unknown[] } {
    const reported: unknown[] = []
    return {
        reported,
        clock,
        environment: 'testing',
        timeZone: 'UTC',
        resolve: () => {
            throw new Error('not used')
        },
        report: (error) => void reported.push(error),
    }
}

describe('map', () => {
    test('keeps order and respects the concurrency limit', async () => {
        let running = 0
        let peak = 0
        const results = await map([30, 10, 20, 5], { concurrency: 2 }, async (delay) => {
            running++
            peak = Math.max(peak, running)
            await wait(delay)
            running--
            return delay * 2
        })
        assert.deepEqual(results, [60, 20, 40, 10])
        assert.equal(peak, 2)
    })

    test('the first failure stops new work and aborts the running work', async () => {
        const started: number[] = []
        let abortedSignal = false
        await assert.rejects(
            map([1, 2, 3, 4, 5], { concurrency: 2 }, async (item, signal) => {
                started.push(item)
                if (item === 1) {
                    await wait(5)
                    throw new Error('item 1 failed')
                }
                await wait(20)
                abortedSignal ||= signal.aborted
                return item
            }),
            /item 1 failed/,
        )
        assert.deepEqual(started, [1, 2])
        assert.equal(abortedSignal, true)
        await assert.rejects(
            map([1], { concurrency: 0 }, async () => 1),
            { code: 'E_INVALID_CONCURRENCY' },
        )
    })
})

describe('retry', () => {
    test('retries until success, with backoff per attempt', async () => {
        const clock = new TestClock()
        clock.freeze(Temporal.Instant.from('2026-01-01T00:00:00Z'))
        const attempts: number[] = []
        const result = await openScope(application(clock), 'test').run(() =>
            retry({ times: 3, backoff: ['1s', '5s'] }, async (attempt) => {
                attempts.push(attempt)
                if (attempt < 3) throw new Error(`attempt ${attempt}`)
                return now().toString()
            }),
        )
        assert.deepEqual(attempts, [1, 2, 3])
        assert.equal(result, '2026-01-01T00:00:06Z')
    })

    test('gives up after the last attempt, or at once when `when` says so', async () => {
        await assert.rejects(
            retry({ times: 2 }, async (attempt) => {
                throw new Error(`failed ${attempt}`)
            }),
            /failed 2/,
        )
        let calls = 0
        await assert.rejects(
            retry({ times: 5, when: (error) => (error as Error).message !== 'permanent' }, async () => {
                calls++
                throw new Error('permanent')
            }),
            /permanent/,
        )
        assert.equal(calls, 1)
    })
})

describe('timeout and sleep', () => {
    test('timeout rejects and aborts the work when the limit passes', async () => {
        let aborted = false
        await assert.rejects(
            timeout('20ms', async (signal) => {
                signal.addEventListener('abort', () => (aborted = true))
                await wait(200)
            }),
            (error: unknown) => error instanceof TaskTimeoutError && error.message === 'The work did not finish within 20ms.',
        )
        assert.equal(aborted, true)
        assert.equal(await timeout('1s', async () => 'fast'), 'fast')
    })

    test('sleep is instant under a frozen clock, which moves forward', async () => {
        const clock = new TestClock()
        clock.freeze(Temporal.Instant.from('2026-01-01T00:00:00Z'))
        const started = performance.now()
        await openScope(application(clock), 'test').run(() => sleep('1 hour'))
        assert.ok(performance.now() - started < 50)
        assert.equal(clock.now().toString(), '2026-01-01T01:00:00Z')
    })

    test('sleep stops when the unit of work ends', async () => {
        const handle = openScope(application(), 'request')
        const sleeping = handle.run(() => sleep('10s'))
        await handle.finish()
        await assert.rejects(sleeping, (error: unknown) => {
            assert.equal((error as Error).name, 'AbortError')
            assert.equal(((error as Error).cause as { code: string }).code, 'E_SCOPE_FINISHED')
            return true
        })
    })
})

describe('ticks', () => {
    test('a tick runs repeatedly in its own scope, never overlaps, survives failures, and runs once on shutdown', async () => {
        const app = application()
        let runs = 0
        let concurrent = 0
        let overlapped = false
        const kinds = new Set<string>()
        const definition = tick(
            'flush',
            '5ms',
            async () => {
                runs++
                concurrent++
                overlapped ||= concurrent > 1
                const { currentScope } = await import('../../src/scope/index.ts')
                kinds.add(currentScope()!.kind)
                await wait(8)
                concurrent--
                if (runs === 2) throw new Error('second run fails')
            },
            { runOnShutdown: true },
        )
        const runner = new TickRunner(
            app,
            [definition, tick('workers-only', '1ms', () => assert.fail('must not run'), { on: 'worker' })],
            'server',
        )
        runner.start()
        // Windows timers fire about every 15 ms, so wait for the runs rather than for a fixed time.
        for (let waited = 0; runs < 3 && waited < 2000; waited += 10) await wait(10)
        const before = runs
        await runner.stop()
        assert.ok(before >= 3, `ran ${before} times`)
        assert.equal(runs, before + 1)
        assert.equal(overlapped, false)
        assert.deepEqual([...kinds], ['schedule'])
        assert.equal((app.reported[0] as Error).message, 'second run fails')
    })

    test('an invalid interval is refused where the tick is defined', () => {
        assert.throws(() => tick('bad', 'often' as never, () => {}), { code: 'E_INVALID_DURATION' })
    })
})
