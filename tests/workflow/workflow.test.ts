// Workflows: replay against the journal (a recorded step never runs twice), suspension that a try/catch cannot swallow,
// step results and errors, per-step retries with backoff, PermanentFailure and timeouts, parallel steps, the rules of
// replay (duplicate names, nested steps, Promise.race, awaiting something outside a step), recorded values, attributes,
// starting (unique, delay, queue, attributes, transactions, context), the failure hook, discovery, the store, the
// diagnostics channels, and a run advanced by a real worker on the database queue.
import assert from 'node:assert/strict'
import diagnostics from 'node:diagnostics_channel'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { Application, StartupError } from 'mimarjs'
import { db } from 'mimarjs/db'
import { queue } from 'mimarjs/queue'
import { context, contextKey } from 'mimarjs'
import { createTestApp, type TestApplication } from 'mimarjs/testing'
import { testWorkflowStore } from 'mimarjs/testing/conformance'
import {
    type AnyWorkflow,
    advanceJob,
    defineWorkflow,
    InvalidWorkflowError,
    MemoryWorkflowStore,
    PermanentFailure,
    StepFailedError,
    type WorkflowAdvanceEvent,
    WorkflowManager,
    type WorkflowStepEvent,
    workflow,
} from 'mimarjs/workflow'
import { OnboardUser } from '../fixtures/workflow-app/app/workflows/onboard-user.ts'

testWorkflowStore('memory', () => new MemoryWorkflowStore())

const basePath = join(import.meta.dirname, '..', 'fixtures', 'workflow-app')

async function boot(workflows: readonly AnyWorkflow[], env: Record<string, string> = {}): Promise<TestApplication> {
    return createTestApp(Application.configure({ basePath }).create(), {
        env: { LOG_CHANNEL: 'null', ...env },
        register: (app) => app.add(...workflows),
    })
}

/** Advances a run once, as the queued job does. */
function advance(instance: TestApplication, id: string): Promise<void> {
    return instance.app.scope(() => instance.resolve(WorkflowManager).advance(id, { signal: new AbortController().signal }))
}

function find(instance: TestApplication, id: string) {
    return instance.app.scope(async () => {
        const run = await workflow.find(id)
        assert.ok(run, `the run ${id} exists`)
        return run
    })
}

describe('replay', () => {
    test('a three-step workflow advanced three times runs each step function once; a recorded step never runs again', async () => {
        const attempts = { first: 0, second: 0, third: 0 }
        const ThreeSteps = defineWorkflow('three-steps', async (run, input: { n: number }) => {
            const first = await run.step('first', () => {
                attempts.first += 1
                return input.n + 1
            })
            const second = await run.step('second', () => {
                attempts.second += 1
                if (attempts.second === 1) throw new Error('not yet')
                return first * 2
            })
            const third = await run.step('third', () => {
                attempts.third += 1
                if (attempts.third === 1) throw new Error('not yet')
                return second + 1
            })
            return { first, second, third }
        })
        const instance = await boot([ThreeSteps])
        const { id } = await instance.app.scope(() => ThreeSteps.start({ n: 1 }))
        assert.equal((await find(instance, id)).status, 'waiting')
        instance.travel('10 seconds')
        await advance(instance, id)
        assert.equal((await find(instance, id)).status, 'waiting')
        instance.travel('10 seconds')
        await advance(instance, id)
        const run = await find(instance, id)
        assert.equal(run.status, 'completed')
        assert.deepEqual(run.output, { first: 2, second: 4, third: 5 })
        // Each function ran once to its result; second and third also failed once before.
        assert.deepEqual(attempts, { first: 1, second: 2, third: 2 })
        assert.deepEqual(
            run.steps.map((step) => [step.name, step.status, step.tries]),
            [
                ['first', 'completed', 1],
                ['second', 'completed', 2],
                ['third', 'completed', 2],
            ],
        )
        // A run that has ended is not advanced again.
        await advance(instance, id)
        assert.deepEqual(attempts, { first: 1, second: 2, third: 2 })
    })

    test('an advance before a failed step is due runs nothing and waits again', async () => {
        let calls = 0
        const Early = defineWorkflow('early', async (run) => {
            await run.step('flaky', () => {
                calls += 1
                if (calls === 1) throw new Error('down')
            })
        })
        const instance = await boot([Early])
        const { id } = await instance.app.scope(() => Early.start())
        await advance(instance, id)
        assert.equal(calls, 1)
        const run = await find(instance, id)
        assert.equal(run.status, 'waiting')
        assert.equal(run.wakeAt?.equals(run.steps[0]!.wakeAt!), true)
    })

    test('a step gives the same plain data on its first run and on every replay', async () => {
        const seen: unknown[] = []
        let fail = true
        const Values = defineWorkflow('values', async (run) => {
            const value = await run.step('value', () => ({
                at: Temporal.Instant.from('2026-12-07T10:00:00Z'),
                list: [1, 'two'],
                none: null,
            }))
            const nothing = await run.step('nothing', () => {})
            seen.push(value, nothing)
            await run.step('fails once', () => {
                if (fail) {
                    fail = false
                    throw new Error('again')
                }
            })
            return value
        })
        const instance = await boot([Values])
        const { id } = await instance.app.scope(() => Values.start())
        instance.travel('10 seconds')
        await advance(instance, id)
        // The advance and the check replay in each of the two advances.
        assert.equal(seen.length, 8)
        for (let index = 0; index < seen.length; index += 2) {
            const value = seen[index] as { at: Temporal.Instant; list: unknown[]; none: null }
            assert.ok(value.at instanceof Temporal.Instant)
            assert.equal(value.at.toString(), '2026-12-07T10:00:00Z')
            assert.deepEqual(value.list, [1, 'two'])
            assert.equal(value.none, null)
            assert.equal(seen[index + 1], undefined)
        }
        assert.equal((await find(instance, id)).status, 'completed')
    })

    test('a try/catch around a suspended step does not catch the suspension', async () => {
        let caught = 0
        const Catching = defineWorkflow('catching', async (run) => {
            try {
                await run.step('flaky', () => {
                    throw new Error('down')
                })
            } catch {
                caught += 1
            }
            return 'past the step'
        })
        const instance = await boot([Catching])
        const { id } = await instance.app.scope(() => Catching.start())
        assert.equal(caught, 0)
        assert.equal((await find(instance, id)).status, 'waiting')
    })

    test('run.now(), run.random() and run.uuid() are made once and given back on every replay', async () => {
        const values: unknown[][] = []
        let fail = true
        const Recorded = defineWorkflow('recorded', async (run) => {
            values.push([await run.now(), await run.random(), await run.uuid()])
            await run.step('fails once', () => {
                if (fail) {
                    fail = false
                    throw new Error('again')
                }
            })
        })
        const instance = await boot([Recorded])
        const started = instance.freezeTime()
        const { id } = await instance.app.scope(() => Recorded.start())
        instance.travel('1 hour')
        await advance(instance, id)
        assert.equal(values.length, 4)
        const [now, random, uuid] = values[0] as [Temporal.Instant, number, string]
        assert.ok(now.equals(started))
        assert.ok(random >= 0 && random < 1)
        assert.match(uuid, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
        for (const [later, laterRandom, laterUuid] of values as [Temporal.Instant, number, string][]) {
            assert.ok(later.equals(now))
            assert.equal(laterRandom, random)
            assert.equal(laterUuid, uuid)
        }
    })
})

describe('step failures', () => {
    test('a step that runs out of tries throws StepFailedError, now and on every replay, without running again', async () => {
        let calls = 0
        let message = ''
        const Compensating = defineWorkflow('compensating', async (run) => {
            try {
                await run.step(
                    'charge card',
                    () => {
                        calls += 1
                        throw new Error('The card was declined.')
                    },
                    { tries: 2, backoff: '5s' },
                )
            } catch (error) {
                assert.ok(error instanceof StepFailedError)
                message = error.message
                assert.equal(error.step, 'charge card')
                assert.equal(error.tries, 2)
                assert.equal(error.reason, 'The card was declined.')
                return await run.step('release stock', () => 'released')
            }
            return 'charged'
        })
        const instance = await boot([Compensating])
        const { id } = await instance.app.scope(() => Compensating.start())
        instance.travel('5 seconds')
        await advance(instance, id)
        assert.equal(calls, 2)
        assert.equal(message, 'The step "charge card" failed 2 times. The last time: The card was declined.')
        const run = await find(instance, id)
        assert.equal(run.status, 'completed')
        assert.equal(run.output, 'released')
        assert.deepEqual(
            run.steps.map((step) => [step.name, step.status, step.tries, step.error]),
            [
                ['charge card', 'failed', 2, 'The card was declined.'],
                ['release stock', 'completed', 1, null],
            ],
        )
    })

    test('a step failure that is not caught fails the run, and the failure hook runs once with the input and the error', async () => {
        const hooked: [unknown, unknown][] = []
        const Failing = defineWorkflow(
            'failing',
            async (run, input: { orderId: number }) => {
                await run.step(`charge order ${input.orderId}`, () => {
                    throw new PermanentFailure('The card was declined.')
                })
            },
            {
                failed: (input, error) => {
                    hooked.push([input, error])
                },
            },
        )
        const instance = await boot([Failing])
        const { id } = await instance.app.scope(() => Failing.start({ orderId: 7 }))
        const run = await find(instance, id)
        assert.equal(run.status, 'failed')
        assert.equal(run.error, 'The step "charge order 7" failed: The card was declined.')
        assert.equal(run.steps[0]?.tries, 1)
        assert.ok(run.finishedAt)
        assert.equal(hooked.length, 1)
        assert.deepEqual(hooked[0]![0], { orderId: 7 })
        assert.ok(hooked[0]![1] instanceof StepFailedError)
    })

    test('PermanentFailure skips the remaining tries', async () => {
        let calls = 0
        const Permanent = defineWorkflow('permanent', async (run) => {
            await run.step(
                'call',
                () => {
                    calls += 1
                    throw new PermanentFailure('No such account.')
                },
                { tries: 5 },
            )
        })
        const instance = await boot([Permanent])
        const { id } = await instance.app.scope(() => Permanent.start())
        assert.equal(calls, 1)
        assert.equal((await find(instance, id)).error, 'The step "call" failed: No such account.')
    })

    test('retries wait for the backoff: 10 seconds, then a minute, the last one repeating', async () => {
        const Backoff = defineWorkflow('backoff', async (run) => {
            await run.step(
                'down',
                () => {
                    throw new Error('down')
                },
                { tries: 4 },
            )
        })
        const instance = await boot([Backoff])
        const started = instance.freezeTime()
        const { id } = await instance.app.scope(() => Backoff.start())
        const waits: number[] = []
        for (let advance_ = 0; advance_ < 3; advance_++) {
            const run = await find(instance, id)
            assert.equal(run.status, 'waiting')
            waits.push(run.wakeAt!.since(instance.clock.now()).total('seconds'))
            instance.travelTo(run.wakeAt!)
            await advance(instance, id)
        }
        assert.deepEqual(waits, [10, 60, 60])
        const run = await find(instance, id)
        assert.equal(run.status, 'failed')
        assert.equal(run.steps[0]?.tries, 4)
        assert.ok(run.steps[0]?.startedAt.equals(started))
    })

    test('an attempt that runs past its timeout fails, and its signal aborts', async () => {
        let signal: AbortSignal | undefined
        const Slow = defineWorkflow('slow', async (run) => {
            await run.step(
                'slow call',
                (step) => {
                    signal = step.signal
                    return new Promise<void>((resolve) => setTimeout(resolve, 2_000).unref())
                },
                { timeout: '50ms', tries: 1 },
            )
        })
        const instance = await boot([Slow])
        const { id } = await instance.app.scope(() => Slow.start())
        assert.equal(
            (await find(instance, id)).error,
            'The step "slow call" failed: The step "slow call" ran past its timeout of 50 milliseconds.',
        )
        assert.equal(signal?.aborted, true)
    })

    test('a worker that is stopping starts no new step: the run waits, due now, for the next advance', async () => {
        let calls = 0
        const Stopping = defineWorkflow('stopping', async (run) => {
            await run.step('work', () => {
                calls += 1
            })
        })
        const instance = await boot([Stopping])
        const id = await instance.app.scope(async () => {
            const fake = queue.fake()
            const started = await Stopping.start()
            await instance.resolve(WorkflowManager).advance(started.id, { signal: AbortSignal.abort() })
            assert.equal(fake.dispatched(advanceJob).length, 2)
            return started.id
        })
        const waiting = await find(instance, id)
        assert.equal(calls, 0)
        assert.equal(waiting.status, 'waiting')
        assert.equal(waiting.steps.length, 0)
        await advance(instance, id)
        assert.equal(calls, 1)
        assert.equal((await find(instance, id)).status, 'completed')
    })

    test('a step that returns something that is not plain data fails at once', async () => {
        const Unstorable = defineWorkflow('unstorable', async (run) => {
            // @ts-expect-error a Map is not plain data
            await run.step('map', () => new Map([[1, 2]]))
        })
        const instance = await boot([Unstorable])
        const { id } = await instance.app.scope(() => Unstorable.start())
        const run = await find(instance, id)
        assert.equal(
            run.error,
            'The step "map" failed: The step "map" of the workflow "unstorable" returned a Map. A step’s result is stored and replayed, so it is plain data: JSON values and Temporal values.',
        )
    })

    test('the step receives its name, attempt, run id and an idempotency key', async () => {
        const infos: unknown[] = []
        const Info = defineWorkflow('info', async (run) => {
            await run.step('charge', (step) => {
                infos.push({ name: step.name, attempt: step.attempt, key: step.key, runId: step.runId })
                if (step.attempt === 1) throw new Error('again')
            })
        })
        const instance = await boot([Info])
        const { id } = await instance.app.scope(() => Info.start())
        instance.travel('10 seconds')
        await advance(instance, id)
        assert.deepEqual(infos, [
            { name: 'charge', attempt: 1, key: `${id}:charge`, runId: id },
            { name: 'charge', attempt: 2, key: `${id}:charge`, runId: id },
        ])
    })
})

describe('parallel steps and the rules of replay', () => {
    test('two advances of one run at once: one takes the lease and runs the step, the other stops', async () => {
        let calls = 0
        const Raced = defineWorkflow('raced', async (run) => {
            await run.step('once', async () => {
                calls += 1
                await new Promise((resolve) => setTimeout(resolve, 20))
            })
        })
        const instance = await boot([Raced])
        const id = await instance.app.scope(async () => {
            queue.fake()
            return (await Raced.start()).id
        })
        await Promise.all([advance(instance, id), advance(instance, id)])
        assert.equal(calls, 1)
        assert.equal((await find(instance, id)).status, 'completed')
    })

    test('unrecorded steps under Promise.all run side by side', async () => {
        const events: string[] = []
        const Parallel = defineWorkflow('parallel', async (run) => {
            const [a, b] = await Promise.all([
                run.step('a', async () => {
                    events.push('a starts')
                    await new Promise((resolve) => setTimeout(resolve, 20))
                    events.push('a ends')
                    return 'A'
                }),
                run.step('b', async () => {
                    events.push('b starts')
                    await new Promise((resolve) => setTimeout(resolve, 20))
                    events.push('b ends')
                    return 'B'
                }),
            ])
            return a + b
        })
        const instance = await boot([Parallel])
        const { id } = await instance.app.scope(() => Parallel.start())
        assert.deepEqual(events.slice(0, 2), ['a starts', 'b starts'])
        assert.equal((await find(instance, id)).output, 'AB')
    })

    test('a parallel step that fails waits, and its sibling’s result is kept', async () => {
        let bCalls = 0
        let aCalls = 0
        const Half = defineWorkflow('half', async (run) => {
            await Promise.all([
                run.step('a', () => {
                    aCalls += 1
                    return 1
                }),
                run.step('b', () => {
                    bCalls += 1
                    if (bCalls === 1) throw new Error('down')
                    return 2
                }),
            ])
        })
        const instance = await boot([Half])
        const { id } = await instance.app.scope(() => Half.start())
        assert.equal((await find(instance, id)).status, 'waiting')
        instance.travel('10 seconds')
        await advance(instance, id)
        assert.equal((await find(instance, id)).status, 'completed')
        assert.equal(aCalls, 1)
        assert.equal(bCalls, 2)
    })

    test('Promise.race over run.* calls fails the run', async () => {
        const Racing = defineWorkflow('racing', async (run) => {
            return Promise.race([
                run.step('fast', () => 'fast'),
                run.step('slow', () => new Promise<string>((resolve) => setTimeout(() => resolve('slow'), 30))),
            ])
        })
        const instance = await boot([Racing])
        const { id } = await instance.app.scope(() => Racing.start())
        assert.equal(
            (await find(instance, id)).error,
            `The workflow "racing" returned while run.step('slow') had not finished. Await every run.* call; to run steps side by side, await Promise.all([...]), not Promise.race().`,
        )
    })

    test('a step name used twice fails the run', async () => {
        const Twice = defineWorkflow('twice', async (run) => {
            await run.step('send', () => 1)
            await run.step('send', () => 2)
        })
        const instance = await boot([Twice])
        const { id } = await instance.app.scope(() => Twice.start())
        assert.equal(
            (await find(instance, id)).error,
            `The workflow "twice" reached the step "send" twice. A step's name is the identity of its stored result, so each step needs its own name.`,
        )
    })

    test('a step inside a step fails the run', async () => {
        const Nested = defineWorkflow('nested', async (run) => {
            await run.step('outer', () => run.step('inner', () => 1))
        })
        const instance = await boot([Nested])
        const { id } = await instance.app.scope(() => Nested.start())
        assert.equal(
            (await find(instance, id)).error,
            `The workflow "nested" called run.step('inner') inside the step "outer". Steps cannot be nested: make every run.* call from the workflow's own code.`,
        )
    })

    test('awaiting a timer outside a step fails the run, naming the last call it passed', async () => {
        const Timer = defineWorkflow('timer', async (run) => {
            await run.step('first', () => 1)
            await new Promise((resolve) => setTimeout(resolve, 10))
            await run.step('second', () => 2)
        })
        const instance = await boot([Timer])
        const { id } = await instance.app.scope(() => Timer.start())
        assert.equal(
            (await find(instance, id)).error,
            `The workflow "timer" awaited something that is not a run.* call, after run.step('first'). Code outside steps runs again on every advance and cannot wait for timers or I/O: move the work into run.step('name', () => ...).`,
        )
    })

    test('awaits that settle at once outside steps are fine', async () => {
        const Microtasks = defineWorkflow('microtasks', async (run) => {
            await Promise.resolve()
            const value = await run.step('value', () => 2)
            await Promise.all([Promise.resolve(1), (async () => value)()])
            return value
        })
        const instance = await boot([Microtasks])
        const { id } = await instance.app.scope(() => Microtasks.start())
        assert.equal((await find(instance, id)).output, 2)
    })

    test('step definitions are checked when the step is reached', async () => {
        const BadOptions = defineWorkflow('bad-options', async (run) => {
            await run.step('call', () => 1, { tries: 0 })
        })
        const instance = await boot([BadOptions])
        const { id } = await instance.app.scope(() => BadOptions.start())
        assert.equal(
            (await find(instance, id)).error,
            'The step "call" of the workflow "bad-options" has tries: 0. Use a whole number of at least 1.',
        )
    })
})

describe('attributes', () => {
    test('start attributes and run.setAttributes() are kept, merged, on the run', async () => {
        const Labelled = defineWorkflow('labelled', async (run, input: { plan: string }) => {
            await run.setAttributes({ plan: input.plan, seats: 5 })
            await run.setAttributes({ seats: 6, trial: true })
        })
        const instance = await boot([Labelled])
        const { id } = await instance.app.scope(() => Labelled.start({ plan: 'pro' }, { attributes: { region: 'eu' } }))
        assert.deepEqual((await find(instance, id)).attributes, { region: 'eu', plan: 'pro', seats: 6, trial: true })
    })

    test('attributes are strings, finite numbers or booleans with short names', async () => {
        const Plain = defineWorkflow('plain', async () => {})
        const instance = await boot([Plain])
        await instance.app.scope(async () => {
            await assert.rejects(
                // @ts-expect-error an object is not an attribute
                Plain.start(undefined, { attributes: { nested: { a: 1 } } }),
                {
                    code: 'E_WORKFLOW_ATTRIBUTE',
                    message: 'The attribute "nested" is object. Attributes are strings, finite numbers or booleans.',
                },
            )
            await assert.rejects(Plain.start(undefined, { attributes: { ['x'.repeat(65)]: 1 } }), {
                message: `The attribute ${JSON.stringify('x'.repeat(65))} needs a name of 1 to 64 characters.`,
            })
        })
    })
})

describe('starting', () => {
    test('a unique start gives the unfinished run that holds the key, and a finished run gives it up', async () => {
        const Unique = defineWorkflow('unique', async (run) => {
            await run.step('flaky', (step) => {
                if (step.attempt === 1) throw new Error('again')
            })
        })
        const instance = await boot([Unique])
        const first = await instance.app.scope(() => Unique.start(undefined, { unique: 'orders.42' }))
        assert.deepEqual({ existing: first.existing, pending: first.pending }, { existing: false, pending: false })
        const second = await instance.app.scope(() => Unique.start(undefined, { unique: 'orders.42' }))
        assert.deepEqual(second, { id: first.id, existing: true, pending: false })
        instance.travel('10 seconds')
        await advance(instance, first.id)
        assert.equal((await find(instance, first.id)).status, 'completed')
        const third = await instance.app.scope(() => Unique.start(undefined, { unique: 'orders.42' }))
        assert.equal(third.existing, false)
        assert.notEqual(third.id, first.id)
    })

    test('the first advance is queued on the run’s connection and queue, after its delay', async () => {
        const Queued = defineWorkflow('queued', async () => 'done', { queue: 'workflows' })
        const instance = await boot([Queued], { QUEUE_CONNECTION: 'database' })
        await instance.app.scope(async () => {
            const fake = queue.fake()
            const { id } = await Queued.start(undefined, { delay: '5 minutes' })
            fake.assertDispatched(advanceJob, (payload) => payload.run === id)
            const [pushed] = fake.dispatched(advanceJob)
            assert.equal(pushed?.queue, 'workflows')
            assert.equal(pushed?.connection, 'database')
            assert.equal(pushed?.delay, 300_000)
            const run = await workflow.find(id)
            assert.equal(run?.status, 'pending')
            assert.equal(run?.wakeAt?.since(run.startedAt).total('minutes'), 5)
        })
    })

    test('on a connection that runs jobs at once, a delayed start waits until something advances it', async () => {
        let ran = 0
        const Later = defineWorkflow('later', async (run) => {
            await run.step('work', () => {
                ran += 1
            })
        })
        const instance = await boot([Later])
        const { id } = await instance.app.scope(() => Later.start(undefined, { delay: '1 hour' }))
        assert.equal(ran, 0)
        assert.equal((await find(instance, id)).status, 'pending')
        instance.travel('1 hour')
        await advance(instance, id)
        assert.equal(ran, 1)
    })

    test('a start inside a transaction waits for the commit, and never runs after a rollback', async () => {
        let ran = 0
        const Transactional = defineWorkflow('transactional', async (run) => {
            await run.step('work', () => {
                ran += 1
            })
        })
        const instance = await boot([Transactional], { DB_CONNECTION: 'sqlite', DB_DATABASE: ':memory:' })
        await instance.app.scope(async () => {
            let pending: { id: string; pending: boolean } | undefined
            await db.transaction(async () => {
                pending = await Transactional.start()
                assert.equal(ran, 0)
                assert.equal(await workflow.find(pending.id), null)
            })
            assert.equal(pending?.pending, true)
            assert.equal(ran, 1)
            assert.equal((await workflow.find(pending!.id))?.status, 'completed')

            let rolledBack: { id: string } | undefined
            await assert.rejects(
                db.transaction(async () => {
                    rolledBack = await Transactional.start()
                    throw new Error('roll back')
                }),
                /roll back/,
            )
            assert.equal(ran, 1)
            assert.equal(await workflow.find(rolledBack!.id), null)
        })
    })

    test('context values of the starting scope are restored on every advance', async () => {
        const tenant = contextKey<string>('tenant')
        const seen: unknown[] = []
        const Tenanted = defineWorkflow('tenanted', async (run) => {
            await run.step('read tenant', (step) => {
                seen.push(context.get(tenant))
                if (step.attempt === 1) throw new Error('again')
            })
        })
        const instance = await boot([Tenanted])
        const { id } = await instance.app.scope(async () => {
            context.set(tenant, 'acme')
            return Tenanted.start()
        })
        instance.travel('10 seconds')
        await advance(instance, id)
        assert.deepEqual(seen, ['acme', 'acme'])
    })

    test('an input that is not plain data is refused at the start', async () => {
        const Inputs = defineWorkflow('inputs', async (_run, _input: { when: unknown }) => {})
        const instance = await boot([Inputs])
        await instance.app.scope(async () => {
            await assert.rejects(Inputs.start({ when: new Date(0) }), {
                code: 'E_WORKFLOW_INPUT',
                message:
                    'The input of the workflow "inputs" is not plain data: `when` is a Date. A run keeps its input for as long as it lives, so it is plain data: JSON values and Temporal values.',
            })
        })
    })

    test('a workflow the application does not register cannot start', async () => {
        const Stray = defineWorkflow('stray', async () => {})
        const instance = await boot([])
        await instance.app.scope(async () => {
            await assert.rejects(Stray.start(), {
                code: 'E_UNREGISTERED_WORKFLOW',
                message:
                    'The workflow "stray" is not registered. Workflows are found in app/workflows/; one defined elsewhere is added with app.add() in a provider.',
            })
        })
    })

    test('with() holds the input for a later start', async () => {
        const Held = defineWorkflow('held', async (_run, input: { n: number }) => input.n * 2)
        const instance = await boot([Held])
        const pending = Held.with({ n: 21 })
        assert.equal(pending.workflow, Held)
        assert.deepEqual(pending.input, { n: 21 })
        const { id } = await instance.app.scope(() => pending.start())
        assert.equal((await find(instance, id)).output, 42)
    })
})

describe('definitions and discovery', () => {
    test('workflows in app/workflows/ are discovered', async () => {
        const instance = await boot([])
        const { id } = await instance.app.scope(() => OnboardUser.start({ userId: 4 }))
        const run = await find(instance, id)
        assert.deepEqual(run.output, { welcomed: 'welcomed 4', projects: 0 })
        assert.deepEqual(
            run.steps.map((step) => step.name),
            ['send welcome email', 'count projects', 'send tips'],
        )
    })

    test('two workflows with one name fail the boot', async () => {
        const Copy = defineWorkflow('users.onboard', async () => {})
        await assert.rejects(boot([Copy]), (error: unknown) => {
            assert.ok(error instanceof StartupError)
            assert.match(
                error.message,
                /Two workflows are named "users\.onboard":\n\s+app\.add\(\)\n\s+app\/workflows\/onboard-user\.ts OnboardUser/,
            )
            return true
        })
    })

    test('defineWorkflow checks its name and handler', () => {
        assert.throws(() => defineWorkflow(' padded ', async () => {}), {
            code: 'E_INVALID_WORKFLOW',
            message: `A workflow needs a name of at most 255 characters: defineWorkflow('users.onboard', async (run, input) => …), not " padded ".`,
        })
        // @ts-expect-error a handler is required
        assert.throws(() => defineWorkflow('no-handler'), InvalidWorkflowError)
    })

    test('WORKFLOW_STORE names a store', async () => {
        await assert.rejects(
            boot([], { WORKFLOW_STORE: 'dynamo' }),
            /WORKFLOW_STORE is "dynamo", which is not a workflow store\. Use database or memory, or register one with app\.workflow\(\)\.extend\(\)\./,
        )
    })

    test('app.workflow().extend() registers a store', async () => {
        const store = new MemoryWorkflowStore()
        const Plain = defineWorkflow('plain-store', async () => 'kept')
        const instance = await createTestApp(Application.configure({ basePath }).create(), {
            env: { LOG_CHANNEL: 'null', WORKFLOW_STORE: 'custom' },
            register: (app) => {
                app.add(Plain)
                app.workflow().extend('custom', () => store)
            },
        })
        const { id } = await instance.app.scope(() => Plain.start())
        assert.equal((await store.find(id))?.output, '"kept"')
    })
})

describe('diagnostics', () => {
    test('each advance is traced on mimar:workflow.advance and each step attempt on mimar:workflow.step', async () => {
        const Traced = defineWorkflow('traced', async (run) => {
            await run.step('flaky', (step) => {
                if (step.attempt === 1) throw new Error('again')
            })
        })
        const instance = await boot([Traced])
        const advances: unknown[] = []
        const steps: unknown[] = []
        const advanceChannel = diagnostics.tracingChannel<WorkflowAdvanceEvent>('mimar:workflow.advance')
        const stepChannel = diagnostics.tracingChannel<WorkflowStepEvent>('mimar:workflow.step')
        const onAdvance = { asyncEnd: ({ run, workflow, outcome }: WorkflowAdvanceEvent) => void advances.push({ run, workflow, outcome }) }
        const onStep = {
            asyncEnd: ({ run, workflow, step, attempt, outcome }: WorkflowStepEvent) =>
                void steps.push({ run, workflow, step, attempt, outcome }),
        }
        advanceChannel.subscribe(onAdvance)
        stepChannel.subscribe(onStep)
        try {
            const { id } = await instance.app.scope(() => Traced.start())
            instance.travel('10 seconds')
            await advance(instance, id)
            assert.deepEqual(advances, [
                { run: id, workflow: 'traced', outcome: 'waiting' },
                { run: id, workflow: 'traced', outcome: 'completed' },
            ])
            assert.deepEqual(steps, [
                { run: id, workflow: 'traced', step: 'flaky', attempt: 1, outcome: 'retrying' },
                { run: id, workflow: 'traced', step: 'flaky', attempt: 2, outcome: 'completed' },
            ])
        } finally {
            advanceChannel.unsubscribe(onAdvance)
            stepChannel.unsubscribe(onStep)
        }
    })
})

describe('on the database queue', () => {
    test('a worker runs the first advance and, after the backoff, the delayed one that tries the step again', async () => {
        let calls = 0
        const Worked = defineWorkflow('worked', async (run) => {
            await run.step('flaky', () => {
                calls += 1
                if (calls === 1) throw new Error('down')
            })
            return 'done'
        })
        const instance = await boot([Worked], {
            DB_CONNECTION: 'sqlite',
            DB_DATABASE: ':memory:',
            QUEUE_CONNECTION: 'database',
            WORKFLOW_STORE: 'database',
        })
        const { id } = await instance.app.scope(async () => {
            await queue.createTables()
            await workflow.createTables()
            return Worked.start()
        })
        await instance.work({ stopWhenEmpty: true, sleep: 1 })
        assert.equal(calls, 1)
        assert.equal((await find(instance, id)).status, 'waiting')
        instance.travel('10 seconds')
        await instance.work({ stopWhenEmpty: true, sleep: 1 })
        assert.equal(calls, 2)
        const run = await find(instance, id)
        assert.equal(run.status, 'completed')
        assert.equal(run.output, 'done')
    })
})
