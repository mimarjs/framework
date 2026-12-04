import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { setImmediate as nextTick, setTimeout as sleep } from 'node:timers/promises'
import { describe, test } from 'node:test'
import { systemClock } from '../../src/support/index.ts'
import { context, contextKey, defer, OnceCycleError, once } from '../../src/scope/context.ts'
import { currentScope, openScope, report, type ScopeApplication, scope, scopeBind, scopeSlot } from '../../src/scope/scope.ts'

function application(name = 'app'): ScopeApplication & { name: string; reported: unknown[] } {
    const reported: unknown[] = []
    return {
        name,
        reported,
        clock: systemClock,
        environment: 'testing',
        timeZone: 'UTC',
        resolve: () => {
            throw new Error('not used')
        },
        report: (error) => void reported.push(error),
    }
}

describe('scope', () => {
    test('the scope survives await, timers, immediates, microtasks, streams and emitters created inside it', async () => {
        const app = application()
        await openScope(app, 'test').run(async () => {
            const seen: unknown[] = []
            await sleep(1)
            seen.push(scope().app)
            await nextTick()
            seen.push(scope().app)
            await new Promise<void>((resolve) => queueMicrotask(() => resolve(void seen.push(scope().app))))
            await new Promise<void>((resolve) => setTimeout(() => resolve(void seen.push(scope().app)), 1))
            const emitter = new EventEmitter()
            emitter.on('ping', () => seen.push(scope().app))
            emitter.emit('ping')
            for await (const _chunk of Readable.from(['a', 'b'])) seen.push(scope().app)
            assert.equal(seen.length, 7)
            assert.ok(seen.every((value) => value === app))
        })
    })

    test('two applications in one process see only themselves, even interleaved', async () => {
        const first = application('first')
        const second = application('second')
        const names: string[] = []
        const work = async (delay: number) => {
            await sleep(delay)
            names.push((scope().app as ReturnType<typeof application>).name)
        }
        await Promise.all([openScope(first, 'test').run(() => work(5)), openScope(second, 'test').run(() => work(1))])
        assert.deepEqual(names, ['second', 'first'])
    })

    test('a scope opened inside another application sees only its own application', () => {
        const outer = application('outer')
        const inner = application('inner')
        openScope(outer, 'request').run(() => {
            openScope(inner, 'command').run(() => assert.equal(scope().app, inner))
            assert.equal(scope().app, outer)
        })
    })

    test('scopeBind restores the scope in a callback registered outside it', async () => {
        const app = application()
        const emitter = new EventEmitter()
        let seen: unknown
        openScope(app, 'test').run(() =>
            emitter.once(
                'done',
                scopeBind(() => (seen = currentScope()?.app)),
            ),
        )
        await new Promise<void>((resolve) => setTimeout(() => resolve(void emitter.emit('done')), 1))
        assert.equal(seen, app)
    })

    test('outside a scope, helpers name themselves in the error', () => {
        assert.throws(() => scope('config()'), {
            code: 'E_OUTSIDE_SCOPE',
            message:
                'config() was called outside an application scope. Call it inside a request, command, job or test, or wrap the call in app.scope(() => ...).',
        })
        assert.throws(() => defer(() => {}), { message: /^defer\(\) was called outside/ })
        assert.throws(() => context.get(contextKey('x')), { message: /^context\.get\(\) was called outside/ })
    })

    test('slots are per scope and children override them', () => {
        const request = scopeSlot<{ path: string }>('request')
        const app = application()
        openScope(app, 'request', { slots: [request.entry({ path: '/a' })] }).run(() => {
            assert.equal(request.get()?.path, '/a')
            request.with({ path: '/b' }, () => assert.equal(request.get()?.path, '/b'))
            assert.equal(request.get()?.path, '/a')
        })
        assert.equal(request.get(), undefined)
        openScope(app, 'command').run(() =>
            assert.throws(() => request.require('request()', 'There is no request in a command.'), {
                code: 'E_SCOPE_SLOT_MISSING',
                message: 'There is no request in a command.',
            }),
        )
    })

    test('the signal is aborted when the unit of work finishes, or from outside', async () => {
        const handle = openScope(application(), 'request')
        assert.equal(handle.scope.signal.aborted, false)
        await handle.finish()
        assert.equal(handle.scope.signal.aborted, true)

        const outside = new AbortController()
        const linked = openScope(application(), 'request', { signal: outside.signal })
        outside.abort(new Error('client went away'))
        assert.equal(linked.scope.signal.aborted, true)
    })

    test('report() goes to the application inside a scope', () => {
        const app = application()
        const error = new Error('noted')
        openScope(app, 'test').run(() => report(error))
        assert.deepEqual(app.reported, [error])
    })
})

describe('context', () => {
    const team = contextKey<{ id: number }>('team')
    const secret = contextKey<string>('token')

    test('values are set, read, hidden and forgotten', () => {
        openScope(application(), 'request').run(() => {
            assert.equal(context.get(team), undefined)
            context.set(team, { id: 7 })
            context.setHidden(secret, 'abc')
            assert.deepEqual(context.getOrFail(team), { id: 7 })
            assert.equal(context.get(secret), 'abc')
            assert.deepEqual(context.all(), { team: { id: 7 } })
            assert.equal(context.has(secret), true)
            context.forget(secret)
            assert.equal(context.has(secret), false)
            assert.equal(context.kind, 'request')
        })
    })

    test('with() sets a value only for the work it wraps', () => {
        openScope(application(), 'request').run(() => {
            context.set(team, { id: 1 })
            context.with(team, { id: 2 }, () => assert.deepEqual(context.get(team), { id: 2 }))
            assert.deepEqual(context.get(team), { id: 1 })
        })
    })

    test('values must be JSON data, because they travel with jobs', () => {
        openScope(application(), 'request').run(() => {
            assert.throws(() => context.set(team, new Map() as never), {
                code: 'E_CONTEXT_NOT_SERIALIZABLE',
                message:
                    'The context value for `team` is not JSON data. Context values travel with queued jobs, so they must be plain objects, arrays, strings, numbers, booleans or null. Store an id instead of an object.',
            })
            assert.throws(() => context.getOrFail(secret), {
                code: 'E_CONTEXT_MISSING',
                message: 'The context value `token` is not set in this request. Set it first with context.set().',
            })
        })
    })

    test("values carried into a new scope (a job restoring its dispatcher's context)", () => {
        openScope(application(), 'job', { values: [[team, { id: 3 }]] }).run(() => assert.deepEqual(context.get(team), { id: 3 }))
    })
})

describe('once', () => {
    test('one computation per argument list, shared by concurrent callers', async () => {
        let calls = 0
        const load = once(async (id: number) => {
            calls++
            await sleep(2)
            return { id }
        })
        await openScope(application(), 'request').run(async () => {
            const [a, b, c] = await Promise.all([load(1), load(1), load(2)])
            assert.equal(a, b)
            assert.notEqual(a, c)
            assert.equal(calls, 2)
            await load(1)
            assert.equal(calls, 2)
        })
        await openScope(application(), 'request').run(() => load(1))
        assert.equal(calls, 3)
    })

    test('two once() functions never share results', async () => {
        const first = once(() => 'first')
        const second = once(() => 'second')
        await openScope(application(), 'request').run(async () => {
            assert.equal(await first(), 'first')
            assert.equal(await second(), 'second')
        })
    })

    test('a failed computation is forgotten, so the next call retries', async () => {
        let attempts = 0
        const flaky = once(async () => {
            attempts++
            if (attempts === 1) throw new Error('first attempt fails')
            return 'ok'
        })
        await openScope(application(), 'request').run(async () => {
            await assert.rejects(flaky(), /first attempt fails/)
            assert.equal(await flaky(), 'ok')
        })
    })

    test('a computation that waits for itself is a cycle, not a deadlock', async () => {
        const recursive: (id: number) => Promise<number> = once(async function loadTree(id: number): Promise<number> {
            return recursive(id)
        })
        await openScope(application(), 'request').run(async () => {
            await assert.rejects(recursive(1), (error: unknown) => {
                assert.ok(error instanceof OnceCycleError)
                assert.equal(
                    error.message,
                    'once(loadTree) called itself with the same arguments while computing its result, which would wait forever. Break the cycle.',
                )
                return true
            })
        })
    })
})

describe('defer', () => {
    test('deferred work runs in order after the unit of work, in its scope; failures are reported and do not stop the rest', async () => {
        const app = application()
        const handle = openScope(app, 'request')
        const ran: string[] = []
        handle.run(() => {
            defer(() => void ran.push('first'))
            defer(async () => {
                throw new Error('second fails')
            })
            defer(async () => {
                await sleep(1)
                ran.push(scope().kind)
            })
        })
        assert.deepEqual(ran, [])
        await handle.finish()
        assert.deepEqual(ran, ['first', 'request'])
        assert.equal((app.reported[0] as Error).message, 'second fails')
        await handle.finish()
        assert.deepEqual(ran, ['first', 'request'])
    })
})
