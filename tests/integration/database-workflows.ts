// The `database` workflow store on a real database: the workflow store conformance suite (a unique key, a lease and a
// token taken once under racing callers among it), the tables `workflow.createTables()` makes, a run started, retried
// and completed through it, a sleep and a wait that survive a restart, two advances that race for one run, a run
// whose worker stopped, which workflow:recover moves on, and child runs. Run from database.test.ts, so it shares the
// test database with the other suites one after the other.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { DatabaseManager } from 'mimarjs/db'
import { schema } from 'mimarjs/schema'
import { createTestApp, type TestApplication } from 'mimarjs/testing'
import { testWorkflowStore } from 'mimarjs/testing/conformance'
import { ChildWorkflowError, DatabaseWorkflowStore, defineToken, defineWorkflow, WorkflowManager, workflow } from 'mimarjs/workflow'
import { app as fixture, setup } from '../fixtures/app/bootstrap.ts'

const state = { calls: 0 }

const Ordered = defineWorkflow('integration.ordered', async (run, input: { orderId: number }) => {
    await run.setAttributes({ orderId: input.orderId, plan: 'pro' })
    const charged = await run.step('charge', () => {
        state.calls += 1
        if (state.calls === 1) throw new Error('The gateway timed out.')
        return { amount: 4200, currency: 'SAR', note: 'ünïcödé' }
    })
    const at = await run.now()
    await run.step('ship', () => `shipped ${input.orderId}`)
    return { charged, at }
})

const raced = { calls: 0 }

const Raced = defineWorkflow('integration.raced', async (run) => {
    await run.step('once', async () => {
        raced.calls += 1
        await new Promise((resolve) => setTimeout(resolve, 50))
    })
    return 'done'
})

const signal = defineToken<{ ok: boolean }>('integration.signal')

const Parcel = defineWorkflow('integration.parcel', async (run, input: { id: number }) => {
    if (input.id < 0) await run.step('refuse', () => Promise.reject(new Error('No such parcel.')), { tries: 1 })
    await run.sleep('1 hour')
    return run.step('ship', () => `shipped ${input.id}`)
})

const Shipment = defineWorkflow('integration.shipment', async (run, input: { ids: number[] }) => {
    const shipped: string[] = []
    for (const id of input.ids) {
        try {
            shipped.push(await run.child(Parcel, { id }, `parcel ${id}`))
        } catch (error) {
            if (!(error instanceof ChildWorkflowError)) throw error
            shipped.push(`failed ${id}`)
        }
    }
    return shipped
})

const Patient = defineWorkflow('integration.patient', async (run, input: { id: number }) => {
    await run.sleep('1 hour')
    return run.waitFor(signal(input.id), { timeout: '1 day' })
})

/** The suite on the database `env` points at (DATABASE_URL, or the DB_ variables). */
export function testDatabaseWorkflows(name: string, env: Record<string, string>): void {
    describe(`database workflows: ${name}`, () => {
        let instance: TestApplication
        const connection = () => instance.resolve(DatabaseManager).connection()
        const unit = <T>(work: () => Promise<T>) => instance.app.scope(work)
        const drop = async () => {
            for (const table of ['workflow_resumes', 'workflow_waits', 'workflow_attributes', 'workflow_steps', 'workflow_runs']) {
                await schema.dropIfExists(table)
            }
        }

        before(async () => {
            instance = await createTestApp(fixture, {
                env: { LOG_CHANNEL: 'null', WORKFLOW_STORE: 'database', QUEUE_CONNECTION: 'sync', ...env },
                register: (app) => app.add(Ordered, Patient, Raced, Parcel, Shipment),
            })
            await unit(async () => {
                await drop()
                await workflow.createTables()
            })
        })
        after(async () => {
            await unit(drop)
            await instance.app.close()
        })

        testWorkflowStore(`database (${name})`, () => new DatabaseWorkflowStore({ connection }), { scope: unit })

        test('workflow.createTables() makes the runs, steps, attributes, waits and resumes tables with their keys', async () => {
            await unit(async () => {
                assert.deepEqual((await schema.columns('workflow_runs')).map((column) => column.name).sort(), [
                    'attempt',
                    'connection',
                    'context',
                    'created_at',
                    'error',
                    'finished_at',
                    'id',
                    'input',
                    'lease_token',
                    'leased_until',
                    'name',
                    'output',
                    'queue',
                    'status',
                    'unique_key',
                    'updated_at',
                    'wake_at',
                ])
                assert.equal(await schema.hasIndex('workflow_runs', ['id'], 'primary'), true)
                assert.equal(await schema.hasIndex('workflow_runs', ['unique_key'], 'unique'), true)
                assert.equal(await schema.hasIndex('workflow_steps', ['run_id', 'kind', 'name'], 'unique'), true)
                assert.equal(await schema.hasIndex('workflow_attributes', ['run_id', 'key'], 'unique'), true)
                assert.equal(await schema.hasIndex('workflow_attributes', ['key', 'value']), true)
                assert.deepEqual((await schema.columns('workflow_waits')).map((column) => column.name).sort(), [
                    'id',
                    'run_id',
                    'token',
                    'waiting_for',
                ])
                assert.equal(await schema.hasIndex('workflow_waits', ['token'], 'unique'), true)
                assert.deepEqual((await schema.columns('workflow_resumes')).map((column) => column.name).sort(), [
                    'created_at',
                    'id',
                    'number',
                    'run_id',
                    'token',
                    'value',
                ])
                assert.equal(await schema.hasIndex('workflow_resumes', ['run_id', 'token', 'number'], 'unique'), true)
            })
        })

        test('a sleep and a wait survive a restart: a second application on the same database goes on with them', async () => {
            // SQLite in memory lives with its connection, so the restart shares a file there.
            const file = env.DB_DATABASE === ':memory:' ? join(tmpdir(), `mimar-workflows-${randomUUID()}.sqlite`) : null
            const open = () =>
                createTestApp(setup.create(), {
                    env: {
                        LOG_CHANNEL: 'null',
                        WORKFLOW_STORE: 'database',
                        QUEUE_CONNECTION: 'sync',
                        ...env,
                        ...(file === null ? {} : { DB_DATABASE: file }),
                    },
                    register: (app) => app.add(Patient),
                })
            try {
                const first = await open()
                if (file !== null) await first.app.scope(() => workflow.createTables())
                const { id } = await first.app.scope(() => Patient.start({ id: 7 }, { claim: [signal(7)] }))
                assert.equal(await first.app.scope(() => workflow.resume(signal(7), { ok: true })), 'buffered')
                await first.app.close()

                const second = await open()
                try {
                    second.travelTo((await second.app.scope(() => workflow.find(id)))!.wakeAt!)
                    await second.app.scope(() => second.resolve(WorkflowManager).advance(id, { signal: new AbortController().signal }))
                    const run = await second.app.scope(() => workflow.find(id))
                    assert.equal(run?.status, 'completed')
                    assert.deepEqual(run?.output, { ok: true })
                    assert.deepEqual(
                        run?.steps.map((step) => [step.kind, step.name, step.status]),
                        [
                            ['sleep', '1', 'completed'],
                            ['wait', 'integration.signal.7', 'completed'],
                        ],
                    )
                    assert.equal(await second.app.scope(() => workflow.resume(signal(7), { ok: false })), 'not-found')
                } finally {
                    await second.app.close()
                }
            } finally {
                if (file !== null) await rm(file, { force: true })
            }
        })

        test('a run is started, waits after a failed attempt, and completes on a later advance', async () => {
            state.calls = 0
            const { id } = await unit(() => Ordered.start({ orderId: 42 }, { unique: 'order:42' }))
            const again = await unit(() => Ordered.start({ orderId: 42 }, { unique: 'order:42' }))
            assert.deepEqual(again, { id, existing: true, pending: false })

            const waiting = await unit(() => workflow.find(id))
            assert.equal(waiting?.status, 'waiting')
            assert.equal(waiting?.steps[0]?.error, 'The gateway timed out.')
            assert.deepEqual(waiting?.attributes, { orderId: 42, plan: 'pro' })

            instance.travel('10 seconds')
            await unit(() => instance.resolve(WorkflowManager).advance(id, { signal: new AbortController().signal }))
            const run = await unit(() => workflow.find(id))
            assert.equal(run?.status, 'completed')
            assert.equal(state.calls, 2)
            const output = run?.output as { charged: unknown; at: Temporal.Instant }
            assert.deepEqual(output.charged, { amount: 4200, currency: 'SAR', note: 'ünïcödé' })
            assert.ok(output.at instanceof Temporal.Instant)
            assert.deepEqual(
                run?.steps.map((step) => [step.name, step.status, step.tries]),
                [
                    ['charge', 'completed', 2],
                    ['ship', 'completed', 1],
                ],
            )
            const next = await unit(() => Ordered.start({ orderId: 42 }, { unique: 'order:42' }))
            assert.equal(next.existing, false)
        })

        test('two workers that advance one run at once: one takes the lease and runs the step, the other stops', async () => {
            raced.calls = 0
            // Delayed, so the sync queue does not advance it at the start.
            const { id } = await unit(() => Raced.start(undefined, { delay: '1 second' }))
            const advance = () => unit(() => instance.resolve(WorkflowManager).advance(id, { signal: new AbortController().signal }))
            await Promise.all([advance(), advance(), advance()])
            assert.equal(raced.calls, 1)
            assert.equal((await unit(() => workflow.find(id)))?.status, 'completed')
        })

        test('a run whose worker stopped is moved on by workflow:recover once its lease runs out', async () => {
            raced.calls = 0
            // The runs earlier tests left unfinished are not this test's to recover.
            await unit(async () => {
                for (const run of await workflow.list({ limit: 1000 })) await workflow.cancel(run.id)
            })
            const { id } = await unit(() => Raced.start(undefined, { delay: '1 second' }))
            const store = new DatabaseWorkflowStore({ connection })
            assert.equal((await unit(() => store.claim(id, 1))).kind, 'claimed', 'a worker took the run, and stopped')
            await new Promise((resolve) => setTimeout(resolve, 10))
            ;(await instance.command('workflow:recover')).assertSuccessful()
            const run = await unit(() => workflow.find(id))
            assert.equal(run?.status, 'completed', 'the sync queue advanced it at once')
            assert.equal(raced.calls, 1)
        })

        test('child runs: each starts once, its parent waits for it, and a failed one throws in its parent', async () => {
            instance.freezeTime()
            const { id } = await unit(() => Shipment.start({ ids: [1, -2] }))
            const parcels = async () => unit(() => workflow.list({ name: 'integration.parcel' }))
            assert.equal((await unit(() => workflow.find(id)))?.status, 'waiting')
            instance.travel('1 hour')
            for (const parcel of await parcels()) {
                if (parcel.status === 'waiting') await unit(() => instance.resolve(WorkflowManager).recover())
            }
            const run = await unit(() => workflow.find(id))
            assert.equal(run?.status, 'completed', run?.error ?? '')
            assert.deepEqual(run?.output, ['shipped 1', 'failed -2'])
            assert.deepEqual(
                run?.steps.map((step) => [step.kind, step.name, step.status]),
                [
                    ['child', 'parcel 1', 'completed'],
                    ['child', 'parcel -2', 'failed'],
                ],
            )
            assert.deepEqual((await parcels()).map((parcel) => parcel.status).sort(), ['completed', 'failed'])
        })
    })
}
