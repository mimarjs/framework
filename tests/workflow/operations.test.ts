// Operating workflows: workflow.retry() and workflow.list(), the events a run dispatches when it ends, leases that run
// out and workflow:recover, the rules for changing a workflow with runs in flight (one test per row of the guide's
// table), and the workflow commands.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { describe, test } from 'node:test'
import { Application, context, contextKey } from 'mimarjs'
import { events, listen } from 'mimarjs/events'
import { queue } from 'mimarjs/queue'
import { defineSchedule } from 'mimarjs/schedule'
import { createTestApp, type TestApplication } from 'mimarjs/testing'
import { now } from 'mimarjs/time'
import {
    type AnyWorkflow,
    advanceJob,
    defineWorkflow,
    InvalidWorkflowError,
    MemoryWorkflowStore,
    PermanentFailure,
    type Run,
    RunCancelled,
    RunCompleted,
    RunFailed,
    UnregisteredWorkflowError,
    WorkflowManager,
    type WorkflowStore,
    workflow,
    workflowPrune,
    workflowRecover,
} from 'mimarjs/workflow'

const basePath = join(import.meta.dirname, '..', 'fixtures', 'workflow-app')

interface Boot {
    readonly store?: WorkflowStore
    readonly env?: Record<string, string>
    readonly add?: readonly unknown[]
    readonly logged?: string[]
}

async function boot(workflows: readonly AnyWorkflow[], options: Boot = {}): Promise<TestApplication> {
    const { store, logged } = options
    return createTestApp(Application.configure({ basePath }).create(), {
        env: {
            LOG_CHANNEL: logged === undefined ? 'null' : 'capture',
            ...(store === undefined ? {} : { WORKFLOW_STORE: 'shared' }),
            ...options.env,
        },
        register: (app) => {
            app.add(...workflows, ...((options.add ?? []) as Parameters<typeof app.add>))
            if (store !== undefined) app.workflow().extend('shared', () => store)
            if (logged !== undefined) {
                app.log().extend('capture', () => ({ write: (record) => void logged.push(`${record.level}: ${record.message}`) }))
            }
        },
    })
}

/** Advances a run once, as the queued job does: as its first try of ten unless told otherwise. */
function advance(instance: TestApplication, id: string, attempt?: { attempt: number; maxTries: number }): Promise<void> {
    return instance.app.scope(() =>
        instance.resolve(WorkflowManager).advance(id, { signal: new AbortController().signal, ...(attempt ?? {}) }),
    )
}

function find(instance: TestApplication, id: string) {
    return instance.app.scope(async () => {
        const run = await workflow.find(id)
        assert.ok(run, `the run ${id} exists`)
        return run
    })
}

const steps = (run: { steps: readonly { kind: string; name: string; status: string }[] }) =>
    run.steps.map((step) => [step.kind, step.name, step.status])

describe('retrying and listing runs', () => {
    test('workflow.retry() makes a failed run go on from the step that failed, keeping the steps it passed', async () => {
        const calls = { charge: 0, ship: 0 }
        const carrier = { down: true }
        const Order = defineWorkflow('ops.order', async (run) => {
            await run.step('charge', () => void (calls.charge += 1))
            await run.step('ship', () => {
                calls.ship += 1
                if (carrier.down) throw new PermanentFailure('The carrier is down.')
            })
            return 'shipped'
        })
        const instance = await boot([Order])
        const { id } = await instance.app.scope(() => Order.start())
        let run = await find(instance, id)
        assert.equal(run.status, 'failed')
        assert.equal(run.error, 'The step "ship" failed: The carrier is down.')
        assert.equal(await instance.app.scope(() => workflow.retry('01ARZ3NDEKTSV4RRFFQ69G5FAV')), false)

        carrier.down = false
        assert.equal(await instance.app.scope(() => workflow.retry(id)), true)
        run = await find(instance, id)
        assert.equal(run.status, 'completed')
        assert.equal(run.output, 'shipped')
        assert.equal(run.attempt, 2)
        assert.equal(run.error, null)
        assert.deepEqual(calls, { charge: 1, ship: 2 })
        assert.equal(await instance.app.scope(() => workflow.retry(id)), false, 'a completed run is not retried')
    })

    test('workflow.list() gives runs newest first, selected by status, workflow name and attributes, up to a limit', async () => {
        const Tagged = defineWorkflow('ops.tagged', async (run, input: { n: number }) => {
            await run.sleep('1 day')
            return input.n
        })
        const Other = defineWorkflow('ops.other', async () => 'done')
        const instance = await boot([Tagged, Other])
        instance.freezeTime()
        const start = (work: () => Promise<{ id: string }>) => instance.app.scope(async () => (await work()).id)
        const a = await start(() => Tagged.start({ n: 1 }, { attributes: { tenant: 'acme', seats: 5 } }))
        instance.travel('1 second')
        const b = await start(() => Tagged.start({ n: 2 }, { attributes: { tenant: 'globex' } }))
        instance.travel('1 second')
        const c = await start(() => Other.start())
        const ids = async (filter?: Parameters<typeof workflow.list>[0]) =>
            (await instance.app.scope(() => workflow.list(filter))).map((run) => run.id)

        assert.deepEqual(await ids(), [c, b, a])
        assert.deepEqual(await ids({ status: 'waiting' }), [b, a])
        assert.deepEqual(await ids({ name: 'ops.other' }), [c])
        assert.deepEqual(await ids({ attributes: { tenant: 'acme', seats: 5 } }), [a])
        assert.deepEqual(await ids({ attributes: { seats: '5' } }), [], 'an attribute matches its value, of its type')
        assert.deepEqual(await ids({ limit: 1 }), [c])
        await assert.rejects(
            instance.app.scope(() => workflow.list({ limit: 0 })),
            (error: unknown) =>
                error instanceof InvalidWorkflowError && error.message === 'workflow.list() takes a limit of at least 1, not 0.',
        )
        const [listed] = await instance.app.scope(() => workflow.list({ name: 'ops.tagged', limit: 1 }))
        assert.deepEqual(Object.keys(listed!).sort(), [
            'attempt',
            'attributes',
            'error',
            'finishedAt',
            'id',
            'name',
            'startedAt',
            'status',
            'wakeAt',
        ])
        assert.deepEqual(listed!.attributes, { tenant: 'globex' })
    })
})

describe('the events of runs', () => {
    test('RunCompleted is dispatched when a run returns, with the context values the run started with', async () => {
        const tenant = contextKey<string>('tenant')
        const seen: unknown[] = []
        const Done = defineWorkflow('ops.done', async (run) => {
            await run.sleep('1 hour')
            return 'ok'
        })
        // now() refuses to run in a workflow's code outside steps: listeners run after the replay, so they may.
        const completed = listen(
            RunCompleted,
            (payload) => void seen.push({ ...payload, tenant: context.get(tenant), at: now().toString() }),
        )
        const instance = await boot([Done], { add: [completed] })
        instance.freezeTime()
        const { id } = await instance.app.scope(async () => {
            context.set(tenant, 'acme')
            return Done.start()
        })
        assert.deepEqual(seen, [])
        instance.travel('1 hour')
        await advance(instance, id)
        assert.deepEqual(seen, [{ runId: id, workflow: 'ops.done', tenant: 'acme', at: instance.app.clock.now().toString() }])
    })

    test('RunFailed is dispatched after the failed hook, with the error; a listener that throws is reported', async () => {
        const order: string[] = []
        const logged: string[] = []
        const Failing = defineWorkflow(
            'ops.failing',
            async (run) => {
                await run.step('reserve', () => {
                    throw new PermanentFailure('No stock.')
                })
            },
            { failed: async () => void order.push('hook') },
        )
        const failed = listen(RunFailed, (payload) => {
            order.push(`event: ${payload.workflow} ${payload.error}`)
            throw new Error('The pager is down.')
        })
        const instance = await boot([Failing], { add: [failed], logged })
        const { id } = await instance.app.scope(() => Failing.start())
        assert.equal((await find(instance, id)).status, 'failed')
        assert.deepEqual(order, ['hook', 'event: ops.failing The step "reserve" failed: No stock.'])
        assert.ok(
            logged.some((line) => line.startsWith('error: ') && line.includes('The pager is down.')),
            logged.join('\n'),
        )
    })

    test('RunCancelled is dispatched by workflow.cancel() with the reason, in the context of the code that cancelled', async () => {
        const tenant = contextKey<string>('tenant')
        const seen: unknown[] = []
        const Long = defineWorkflow('ops.long', async (run) => run.sleep('30 days'))
        const cancelled = listen(RunCancelled, (payload) => void seen.push({ ...payload, tenant: context.get(tenant) ?? null }))
        const instance = await boot([Long], { add: [cancelled] })
        const { id } = await instance.app.scope(() => Long.start())
        assert.equal(
            await instance.app.scope(async () => {
                context.set(tenant, 'support')
                return workflow.cancel(id, { reason: 'The customer closed their account.' })
            }),
            true,
        )
        assert.deepEqual(seen, [{ runId: id, workflow: 'ops.long', reason: 'The customer closed their account.', tenant: 'support' }])
        assert.equal(await instance.app.scope(() => workflow.cancel(id)), false)
        assert.equal(seen.length, 1, 'a run that has ended is not cancelled again')
        await assert.rejects(
            instance.app.scope(() => workflow.cancel(id, { reason: 5 as unknown as string })),
            (error: unknown) => error instanceof InvalidWorkflowError,
        )
    })
})

describe('leases and recovery', () => {
    test('workflow:recover queues the runs whose advance was lost or whose worker stopped; an advance takes over a lease that ran out', async () => {
        const store = new MemoryWorkflowStore()
        let calls = 0
        const Stranded = defineWorkflow('ops.stranded', async (run) => run.step('work', () => ++calls))
        const instance = await boot([Stranded], { store })
        instance.freezeTime()
        const queued = await instance.app.scope(async () => queue.fake([advanceJob]))
        const start = (options?: { delay: '1 hour' }) => instance.app.scope(async () => (await Stranded.start(undefined, options)).id)
        const lost = await start() // its advance never ran
        const dead = await start()
        assert.equal((await store.claim(dead, 1)).kind, 'claimed', 'a worker took it, and stopped')
        const live = await start()
        assert.equal((await store.claim(live, 60_000)).kind, 'claimed', 'a worker that is still at it')
        const later = await start({ delay: '1 hour' })
        await delay(5)

        const before = queued.dispatched(advanceJob).length
        ;(await instance.command('workflow:recover')).assertSuccessful().assertOutputContains('Queued 2 overdue runs.')
        const woken = queued
            .dispatched(advanceJob)
            .slice(before)
            .map((dispatch) => dispatch.payload.run)
        assert.deepEqual(woken.sort(), [lost, dead].sort())

        await advance(instance, lost)
        await advance(instance, dead)
        await advance(instance, live)
        assert.equal((await find(instance, lost)).status, 'completed')
        assert.equal((await find(instance, dead)).status, 'completed', 'the lease that ran out was taken over')
        assert.equal((await find(instance, live)).status, 'running', 'a lease that has not run out keeps other advances out')
        assert.equal((await find(instance, later)).status, 'pending')
        assert.equal(calls, 2)

        instance.travel('1 hour')
        ;(await instance.command('workflow:recover')).assertSuccessful().assertOutputContains(`Queued the overdue run ${later}.`)
        await advance(instance, later)
        ;(await instance.command('workflow:recover')).assertSuccessful().assertOutputContains('No overdue workflow runs found.')
    })
})

/** A workflow whose code a test replaces between advances, as a deploy does. */
function deployable(name: string, first: (run: Run) => Promise<unknown>) {
    const code = { handler: first }
    return {
        workflow: defineWorkflow(name, async (run) => code.handler(run)),
        deploy(handler: (run: Run) => Promise<unknown>) {
            code.handler = handler
        },
    }
}

describe('changing a workflow with runs in flight', () => {
    async function inFlight(subject: ReturnType<typeof deployable>) {
        const instance = await boot([subject.workflow])
        instance.freezeTime()
        const { id } = await instance.app.scope(() => subject.workflow.start())
        assert.equal((await find(instance, id)).status, 'waiting')
        /** Wakes the run after the deploy: a day later. */
        const wake = async () => {
            instance.travel('1 day')
            await advance(instance, id)
            return find(instance, id)
        }
        return { instance, id, wake }
    }

    test('adding a step: it runs when reached', async () => {
        const calls: string[] = []
        const step = (run: Run, name: string) => run.step(name, () => void calls.push(name))
        const subject = deployable('ops.added', async (run) => {
            await step(run, 'a')
            await run.sleep('1 day')
            await step(run, 'b')
        })
        const { wake } = await inFlight(subject)
        subject.deploy(async (run) => {
            await step(run, 'a')
            await run.sleep('1 day')
            await step(run, 'added')
            await step(run, 'b')
        })
        const run = await wake()
        assert.equal(run.status, 'completed')
        assert.deepEqual(calls, ['a', 'added', 'b'])
    })

    test('removing a step: its stored result is ignored', async () => {
        const calls: string[] = []
        const subject = deployable('ops.removed', async (run) => {
            await run.step('a', () => void calls.push('a'))
            await run.sleep('1 day')
            return run.step('b', () => 'b')
        })
        const { wake } = await inFlight(subject)
        subject.deploy(async (run) => {
            await run.sleep('1 day')
            return run.step('b', () => 'b')
        })
        const run = await wake()
        assert.equal(run.status, 'completed')
        assert.equal(run.output, 'b')
        assert.deepEqual(calls, ['a'])
        assert.deepEqual(steps(run), [
            ['step', 'a', 'completed'],
            ['sleep', '1', 'completed'],
            ['step', 'b', 'completed'],
        ])
    })

    test('renaming a step: it is a new step, so it runs again', async () => {
        let sent = 0
        const subject = deployable('ops.renamed', async (run) => {
            await run.step('send email', () => void (sent += 1))
            await run.sleep('1 day')
        })
        const { wake } = await inFlight(subject)
        subject.deploy(async (run) => {
            await run.step('send welcome email', () => void (sent += 1))
            await run.sleep('1 day')
        })
        assert.equal((await wake()).status, 'completed')
        assert.equal(sent, 2)
    })

    test("changing a step's return type: the stored value comes back as it was saved, so the new code must accept it", async () => {
        let loads = 0
        const subject = deployable('ops.retyped', async (run) => {
            await run.step('load', () => {
                loads += 1
                return { name: 'Ada' }
            })
            await run.sleep('1 day')
        })
        const { instance, id, wake } = await inFlight(subject)
        subject.deploy(async (run) => {
            const loaded = await run.step('load', () => ({ first: 'Ada', last: 'Lovelace' }))
            await run.sleep('1 day')
            return loaded.first.toUpperCase()
        })
        const failed = await wake()
        assert.equal(failed.status, 'failed', 'the new code read a field the stored value does not have')
        assert.match(failed.error ?? '', /toUpperCase/)

        subject.deploy(async (run) => {
            const loaded: { first?: string; name?: string } = await run.step('load', () => ({ first: 'Ada', last: 'Lovelace' }))
            await run.sleep('1 day')
            return (loaded.first ?? loaded.name ?? '').toUpperCase()
        })
        assert.equal(await instance.app.scope(() => workflow.retry(id)), true)
        const run = await find(instance, id)
        assert.equal(run.status, 'completed')
        assert.equal(run.output, 'ADA')
        assert.equal(loads, 1)
    })

    test('reordering steps and changing branches: each step is found by its name', async () => {
        const calls: string[] = []
        const step = (run: Run, name: string, value: string) => run.step(name, () => (calls.push(name), value))
        const subject = deployable('ops.reordered', async (run) => {
            await step(run, 'a', 'A')
            await step(run, 'b', 'B')
            await run.sleep('1 day')
        })
        const { wake } = await inFlight(subject)
        subject.deploy(async (run) => {
            await step(run, 'b', 'B')
            const a = await step(run, 'a', 'not run')
            await run.sleep('1 day')
            return a === 'A' ? step(run, 'when A', 'went the A way') : step(run, 'otherwise', 'went the other way')
        })
        const run = await wake()
        assert.equal(run.output, 'went the A way')
        assert.deepEqual(calls, ['a', 'b', 'when A'])
    })

    test('a different process: a new workflow under a new name; a run of a workflow no longer defined fails at its last try, and goes on once it is defined again', async () => {
        const store = new MemoryWorkflowStore()
        const Old = defineWorkflow('ops.old', async (run) => {
            await run.step('one', () => 1)
            await run.sleep('1 hour')
            return 'old done'
        })
        const New = defineWorkflow('ops.new', async (run) => run.step('one', () => 'new done'))
        const before = await boot([Old], { store })
        const { id } = await before.app.scope(() => Old.start())
        assert.equal((await find(before, id)).status, 'waiting')

        const after = await boot([New], { store })
        const caught = await after.app.scope(async () => events.fake([RunFailed]))
        await assert.rejects(
            advance(after, id, { attempt: 1, maxTries: 10 }),
            (error: unknown) => error instanceof UnregisteredWorkflowError,
        )
        assert.equal((await find(after, id)).status, 'waiting', 'it waits while the advance has tries left: a deploy may be on its way')
        await advance(after, id, { attempt: 10, maxTries: 10 })
        const failed = await find(after, id)
        const message = `The run ${id} is of the workflow "ops.old", which this application does not register: was it renamed or removed while the run was in flight? Define it again under that name and retry the run (npx mimar workflow:retry ${id}), or cancel it.`
        assert.equal(failed.status, 'failed')
        assert.equal(failed.error, message)
        caught.assertDispatched(RunFailed, (payload) => payload.runId === id && payload.error === message)
        const fresh = await after.app.scope(() => New.start())
        assert.equal((await find(after, fresh.id)).output, 'new done')

        const again = await boot([Old], { store })
        again.freezeTime()
        again.travel('1 hour')
        ;(await again.command(`workflow:retry ${id}`)).assertSuccessful()
        const run = await find(again, id)
        assert.equal(run.status, 'completed')
        assert.equal(run.output, 'old done')
    })
})

describe('the workflow commands', () => {
    const Signup = defineWorkflow('ops.signup', async (run, input: { email: string }) => {
        await run.step('send welcome', () => input.email)
        await run.sleep('3 days')
        return 'welcomed'
    })
    const Broken = defineWorkflow('ops.broken', async (run) => {
        await run.step('charge', () => {
            throw new PermanentFailure('The card was declined.')
        })
    })

    test('workflow:list lists runs as a table or as JSON, selected by --status, --name and --attribute', async () => {
        const instance = await boot([Signup, Broken])
        instance.freezeTime()
        const a = (await instance.app.scope(() => Signup.start({ email: 'ada@example.com' }, { attributes: { tenant: 'acme', seats: 5 } })))
            .id
        instance.travel('1 second')
        const b = (await instance.app.scope(() => Broken.start())).id

        const table = (await instance.command('workflow:list')).assertSuccessful()
        for (const text of ['ID', 'Workflow', 'Status', a, b, 'ops.signup', 'ops.broken', 'waiting', 'failed'])
            table.assertOutputContains(text)
        assert.ok(table.output.indexOf(b) < table.output.indexOf(a), 'newest first')

        const json = JSON.parse((await instance.command('workflow:list --json --status=waiting')).assertSuccessful().output)
        assert.deepEqual(
            json.map((run: { id: string; name: string; attributes: unknown }) => [run.id, run.name, run.attributes]),
            [[a, 'ops.signup', { tenant: 'acme', seats: 5 }]],
        )
        const select = async (flags: string) =>
            JSON.parse((await instance.command(`workflow:list --json ${flags}`)).assertSuccessful().output).map(
                (run: { id: string }) => run.id,
            )
        assert.deepEqual(await select('--name=ops.broken'), [b])
        assert.deepEqual(await select('--attribute=tenant=acme,seats=5'), [a])
        assert.deepEqual(await select('--attribute=seats="5"'), [], 'quoted, the value is text')
        assert.deepEqual(await select('--limit=1'), [b])
        ;(await instance.command('workflow:list --status=cancelled')).assertSuccessful().assertOutputContains('No workflow runs found.')
        ;(await instance.command('workflow:list --attribute=tenant'))
            .assertExitCode(1)
            .assertErrorOutputContains('--attribute takes name=value pairs, separated by commas: --attribute=tenant=acme,plan=pro.')
        ;(await instance.command('workflow:list --limit=0')).assertExitCode(1).assertErrorOutputContains('--limit takes a whole number')
    })

    test('workflow:show shows a run with its steps, or JSON; an unknown id fails', async () => {
        const instance = await boot([Signup, Broken])
        instance.freezeTime()
        const { id } = await instance.app.scope(() => Signup.start({ email: 'ada@example.com' }, { attributes: { tenant: 'acme' } }))
        const shown = (await instance.command(`workflow:show ${id}`)).assertSuccessful()
        for (const text of [
            `Run       ${id}`,
            'Workflow  ops.signup',
            'Status    waiting',
            'Input     {"email":"ada@example.com"}',
            'Attribute tenant="acme"',
            'Wakes     ',
            'Kind',
            'send welcome',
            'sleep',
        ]) {
            shown.assertOutputContains(text)
        }
        const json = JSON.parse((await instance.command(`workflow:show ${id} --json`)).assertSuccessful().output)
        assert.equal(json.id, id)
        assert.deepEqual(json.input, { email: 'ada@example.com' })
        assert.deepEqual(
            json.steps.map((step: { kind: string; name: string }) => [step.kind, step.name]),
            [
                ['step', 'send welcome'],
                ['sleep', '1'],
            ],
        )

        const broken = (await instance.app.scope(() => Broken.start())).id
        ;(await instance.command(`workflow:show ${broken}`))
            .assertSuccessful()
            .assertOutputContains('Status    failed')
            .assertOutputContains('Error     The step "charge" failed: The card was declined.')
        ;(await instance.command('workflow:show 01ARZ3NDEKTSV4RRFFQ69G5FAV'))
            .assertExitCode(1)
            .assertErrorOutputContains('No workflow run has the id 01ARZ3NDEKTSV4RRFFQ69G5FAV. Run "npx mimar workflow:list" to list them.')
    })

    test('workflow:retry retries failed runs by id, and says why it cannot retry the others', async () => {
        const instance = await boot([Signup, Broken])
        const failed = (await instance.app.scope(() => Broken.start())).id
        const waiting = (await instance.app.scope(() => Signup.start({ email: 'ada@example.com' }))).id
        const result = await instance.command(`workflow:retry ${failed},${waiting},01ARZ3NDEKTSV4RRFFQ69G5FAV`)
        result
            .assertExitCode(1)
            .assertOutputContains(`Retried the run ${failed}: it goes on from the step that failed.`)
            .assertErrorOutputContains(`The run ${waiting} has not failed: it is waiting.`)
            .assertErrorOutputContains('No workflow run has the id 01ARZ3NDEKTSV4RRFFQ69G5FAV.')
        const run = await find(instance, failed)
        assert.equal(run.attempt, 2)
        assert.equal(run.status, 'failed', 'the card is declined again')
    })

    test('workflow:cancel cancels runs by id, or the unfinished runs the flags select once asked', async () => {
        const cancelled: unknown[] = []
        const instance = await boot([Signup, Broken], { add: [listen(RunCancelled, (payload) => void cancelled.push(payload.reason))] })
        const start = (tenant: string) =>
            instance.app.scope(async () => (await Signup.start({ email: `${tenant}@example.com` }, { attributes: { tenant } })).id)
        const one = await start('acme')
        const two = await start('acme')
        const three = await start('globex')
        const broken = (await instance.app.scope(() => Broken.start())).id

        ;(await instance.command(`workflow:cancel ${one} --reason=Duplicate`))
            .assertSuccessful()
            .assertOutputContains(`Cancelled the run ${one}.`)
        assert.equal((await find(instance, one)).error, 'Duplicate')
        ;(await instance.command(`workflow:cancel ${one},${broken}`))
            .assertExitCode(1)
            .assertErrorOutputContains(`The run ${one} has already ended: it is cancelled.`)
            .assertErrorOutputContains(`The run ${broken} has already ended: it is failed.`)

        ;(await instance.command('workflow:cancel')).assertExitCode(1).assertErrorOutputContains('Give the ids of the runs to cancel')
        ;(await instance.command(`workflow:cancel ${two} --name=ops.signup`)).assertExitCode(1).assertErrorOutputContains('not both')
        ;(await instance.command('workflow:cancel --status=failed')).assertExitCode(1).assertErrorOutputContains('cannot be cancelled')

        const declined = await instance.app.command('workflow:cancel', ['--attribute=tenant=acme'], {
            answers: { 'Cancel 1 workflow run?': false },
        })
        declined.assertExitCode(1).assertOutputContains('Nothing was cancelled.')
        assert.equal((await find(instance, two)).status, 'waiting')
        ;(await instance.app.command('workflow:cancel', ['--name=ops.signup', '--force', '--reason=Closed down']))
            .assertSuccessful()
            .assertOutputContains(`Cancelled the run ${two}.`)
            .assertOutputContains(`Cancelled the run ${three}.`)
        assert.deepEqual(cancelled, ['Duplicate', 'Closed down', 'Closed down'])
        ;(await instance.command('workflow:cancel --name=ops.signup --force'))
            .assertSuccessful()
            .assertOutputContains('No unfinished workflow runs found.')
    })

    test('workflow:prune deletes the runs that ended more than --hours ago', async () => {
        const instance = await boot([Signup, Broken])
        instance.freezeTime()
        const old = (await instance.app.scope(() => Broken.start())).id
        instance.travel('25 hours')
        const recent = (await instance.app.scope(() => Broken.start())).id
        const waiting = (await instance.app.scope(() => Signup.start({ email: 'ada@example.com' }))).id
        ;(await instance.command('workflow:prune'))
            .assertSuccessful()
            .assertOutputContains('Deleted 1 workflow run that ended more than 24 hours ago.')
        assert.equal(await instance.app.scope(() => workflow.find(old)), null)
        assert.ok(await instance.app.scope(() => workflow.find(recent)))
        assert.ok(await instance.app.scope(() => workflow.find(waiting)))
        instance.travel('1 second')
        ;(await instance.command('workflow:prune --hours=0'))
            .assertSuccessful()
            .assertOutputContains('Deleted 1 workflow run that ended more than 0 hours ago.')
        ;(await instance.command('workflow:prune --hours=-1')).assertExitCode(1)
    })

    test('workflowRecover and workflowPrune are commands a schedule runs', async () => {
        const schedule = defineSchedule((schedule) => {
            schedule.command(workflowRecover).everyFiveMinutes()
            schedule.command(workflowPrune, { args: ['--hours=72'] }).daily()
        })
        const instance = await boot([Signup], { add: [schedule] })
        ;(await instance.command('schedule:list'))
            .assertSuccessful()
            .assertOutputContains('workflow:recover')
            .assertOutputContains('workflow:prune --hours=72')
    })
})
