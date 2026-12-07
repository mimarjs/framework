// Child workflows: run.child() starts a run of another workflow once, waits for it to end, and gives its output; a
// child that fails or is cancelled throws ChildWorkflowError in its parent, now and on every replay.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { Application } from 'mimarjs'
import { createTestApp, type TestApplication } from 'mimarjs/testing'
import {
    type AnyWorkflow,
    ChildWorkflowError,
    defineToken,
    defineWorkflow,
    PermanentFailure,
    UnregisteredWorkflowError,
    WorkflowManager,
    workflow,
} from 'mimarjs/workflow'

const basePath = join(import.meta.dirname, '..', 'fixtures', 'workflow-app')

function boot(workflows: readonly AnyWorkflow[]): Promise<TestApplication> {
    return createTestApp(Application.configure({ basePath }).create(), {
        env: { LOG_CHANNEL: 'null' },
        register: (app) => app.add(...workflows),
    })
}

function advance(app: TestApplication, id: string): Promise<void> {
    return app.app.scope(() => app.resolve(WorkflowManager).advance(id, { signal: new AbortController().signal }))
}

function find(app: TestApplication, id: string) {
    return app.app.scope(async () => {
        const run = await workflow.find(id)
        assert.ok(run, `the run ${id} exists`)
        return run
    })
}

/** The id of the child run a parent's journal names. */
function childOf(run: { readonly steps: readonly { readonly kind: string; readonly output: unknown }[] }): string {
    const entry = run.steps.find((step) => step.kind === 'child')
    assert.ok(entry, 'the parent started a child')
    return (entry.output as { run: string }).run
}

const shipped = { count: 0 }
const released = defineToken<string>('children.released')

const Ship = defineWorkflow('children.ship', async (run, input: { orderId: number }) => {
    const label = await run.step('print label', () => {
        shipped.count += 1
        return `label ${input.orderId}`
    })
    return { label }
})

const Slow = defineWorkflow('children.slow', async (run, input: { orderId: number }) => {
    await run.sleep('1 hour')
    return run.step('ship', () => `shipped ${input.orderId}`)
})

const warehouse = { open: false }

const Broken = defineWorkflow('children.broken', async (run) => {
    await run.step('fail', () => {
        if (!warehouse.open) throw new PermanentFailure('The warehouse is closed.')
        return 'packed'
    })
})

const Held = defineWorkflow('children.held', async (run, input: { orderId: number }) => run.waitFor(released(input.orderId)))

const Order = defineWorkflow('children.order', async (run, input: { orderId: number }) => {
    const parcel = await run.child(Ship, { orderId: input.orderId })
    await run.sleep('1 day')
    return { parcel, done: await run.step('close', () => true) }
})

const SlowOrder = defineWorkflow('children.slow-order', async (run, input: { orderId: number }) => run.child(Slow, input))

const Compensating = defineWorkflow('children.compensating', async (run) => {
    try {
        await run.child(Broken)
        return 'shipped'
    } catch (error) {
        if (!(error instanceof ChildWorkflowError)) throw error
        return run.step('refund', () => `refunded after ${error.ended}: ${error.reason}`)
    }
})

const Careless = defineWorkflow('children.careless', async (run) => {
    await run.child(Broken)
})

const Waiting = defineWorkflow('children.waiting', async (run, input: { orderId: number }) => {
    try {
        return await run.child(Held, input)
    } catch (error) {
        return error instanceof ChildWorkflowError ? `${error.ended}: ${error.reason}` : 'other'
    }
})

const Twice = defineWorkflow('children.twice', async (run, input: { named: boolean }) => {
    const first = await run.child(Ship, { orderId: 1 }, input.named ? 'ship 1' : undefined)
    const second = await run.child(Ship, { orderId: 2 }, input.named ? 'ship 2' : undefined)
    return [first.label, second.label]
})

const Unknown = defineWorkflow('children.unknown', async () => null)
const Orphaning = defineWorkflow('children.orphaning', async (run) => run.child(Unknown))

describe('run.child()', () => {
    test('starts the child once, waits for it, and gives its output; replays find it in the journal', async () => {
        shipped.count = 0
        const app = await boot([Order, Ship])
        app.freezeTime()
        const { id } = await app.app.scope(() => Order.start({ orderId: 42 }))
        let parent = await find(app, id)
        assert.equal(parent.status, 'waiting', 'the parent sleeps after its child ended')
        const child = parent.steps.find((step) => step.kind === 'child')
        assert.equal(child?.name, 'children.ship')
        assert.equal(child?.status, 'completed')
        const childId = childOf(parent)
        assert.deepEqual(child?.output, { run: childId, workflow: 'children.ship', output: { label: 'label 42' } })
        assert.equal((await find(app, childId)).status, 'completed')

        app.travel('1 day')
        await advance(app, id)
        parent = await find(app, id)
        assert.equal(parent.status, 'completed')
        assert.deepEqual(parent.output, { parcel: { label: 'label 42' }, done: true })
        assert.equal(shipped.count, 1, 'the child ran once')
        assert.equal((await app.app.scope(() => workflow.list({ name: 'children.ship' }))).length, 1, 'one child was started')
        await app.app.close()
    })

    test('a parent whose child waits goes on when the child ends, on a later advance', async () => {
        const app = await boot([SlowOrder, Slow])
        app.freezeTime()
        const { id } = await app.app.scope(() => SlowOrder.start({ orderId: 5 }))
        const parent = await find(app, id)
        assert.equal(parent.status, 'waiting')
        assert.deepEqual(
            parent.steps.map((step) => [step.kind, step.status]),
            [['child', 'pending']],
        )
        const childId = childOf(parent)
        app.travel('1 hour')
        await advance(app, childId)
        assert.equal((await find(app, childId)).status, 'completed')
        const ended = await find(app, id)
        assert.equal(ended.status, 'completed', 'the child queued its parent, which the sync queue advanced')
        assert.equal(ended.output, 'shipped 5')
        await app.app.close()
    })

    test('a child that fails throws ChildWorkflowError, which the parent can catch; uncaught, it fails the parent', async () => {
        const app = await boot([Compensating, Careless, Broken])
        const compensated = await app.app.scope(async () => workflow.find((await Compensating.start()).id))
        assert.equal(compensated?.status, 'completed')
        assert.equal(compensated?.output, 'refunded after failed: The step "fail" failed: The warehouse is closed.')
        assert.equal(compensated?.steps[0]?.status, 'failed')
        assert.match(
            compensated?.steps[0]?.error ?? '',
            /^The child run \w+ of the workflow "children\.broken" failed: The step "fail" failed/,
        )

        const careless = await app.app.scope(async () => workflow.find((await Careless.start()).id))
        assert.equal(careless?.status, 'failed')
        assert.match(
            careless?.error ?? '',
            /^The child run \w+ of the workflow "children\.broken" failed: The step "fail" failed: The warehouse is closed\.$/,
        )
        await app.app.close()
    })

    test('a retried parent starts a new child in place of the one that failed', async () => {
        warehouse.open = false
        const app = await boot([Careless, Broken])
        const id = await app.app.scope(async () => (await Careless.start()).id)
        const failed = await find(app, id)
        assert.equal(failed.status, 'failed')
        const first = childOf(failed)
        warehouse.open = true
        assert.equal(await app.app.scope(() => workflow.retry(id)), true)
        await advance(app, id)
        const retried = await find(app, id)
        assert.equal(retried.status, 'completed')
        const second = childOf(retried)
        assert.notEqual(second, first)
        assert.equal((await find(app, first)).status, 'failed')
        assert.equal((await find(app, second)).status, 'completed')
        warehouse.open = false
        await app.app.close()
    })

    test('a child that is cancelled throws ChildWorkflowError with the reason', async () => {
        const app = await boot([Waiting, Held])
        const id = await app.app.scope(async () => (await Waiting.start({ orderId: 3 })).id)
        const childId = childOf(await find(app, id))
        assert.equal((await find(app, childId)).status, 'waiting')
        assert.equal(await app.app.scope(() => workflow.cancel(childId, { reason: 'The order was withdrawn.' })), true)
        const parent = await find(app, id)
        assert.equal(parent.status, 'completed')
        assert.equal(parent.output, 'cancelled: The order was withdrawn.')
        await app.app.close()
    })

    test('a child that a resume moves on gives its parent what it returned', async () => {
        const app = await boot([Waiting, Held])
        const id = await app.app.scope(async () => (await Waiting.start({ orderId: 4 })).id)
        const childId = childOf(await find(app, id))
        assert.equal(await app.app.scope(() => workflow.resume(released(4), 'free')), 'delivered')
        assert.equal((await find(app, childId)).status, 'completed')
        const parent = await find(app, id)
        assert.equal(parent.output, 'free')
        assert.equal(await app.app.scope(() => workflow.cancel(childId)), false, 'the child has ended')
        await app.app.close()
    })

    test('a run that starts one workflow twice names each call', async () => {
        const app = await boot([Twice, Ship])
        const unnamed = await app.app.scope(async () => workflow.find((await Twice.start({ named: false })).id))
        assert.equal(unnamed?.status, 'failed')
        assert.match(
            unnamed?.error ?? '',
            /reached the child "children\.ship" twice\. .*run\.child\(children\.ship, input, 'a name of its own'\)/,
        )
        const named = await app.app.scope(async () => workflow.find((await Twice.start({ named: true })).id))
        assert.equal(named?.status, 'completed')
        assert.deepEqual(named?.output, ['label 1', 'label 2'])
        assert.deepEqual(
            named?.steps.map((step) => step.name),
            ['ship 1', 'ship 2'],
        )
        await app.app.close()
    })

    test('a child of a workflow the application does not register fails its parent', async () => {
        const app = await boot([Orphaning])
        const run = await app.app.scope(async () => workflow.find((await Orphaning.start()).id))
        assert.equal(run?.status, 'failed')
        assert.equal(run?.error, new UnregisteredWorkflowError('children.unknown').message)
        assert.deepEqual(run?.steps, [])
        await app.app.close()
    })

    test('app.runWorkflow() runs a parent with its children', async () => {
        shipped.count = 0
        const app = await boot([Order, Ship])
        app.freezeTime()
        const run = await app.runWorkflow(Order, { orderId: 9 })
        run.assertSleeping()
        app.travel('1 day')
        await run.advance()
        run.assertCompleted({ parcel: { label: 'label 9' }, done: true })
        assert.equal(shipped.count, 1)
        await app.app.close()
    })
})
