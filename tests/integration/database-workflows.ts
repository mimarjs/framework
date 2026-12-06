// The `database` workflow store on a real database: the workflow store conformance suite (a unique key and a lease
// taken once under racing callers among it), the tables `workflow.createTables()` makes, and a run started, retried and
// completed through it. Run from database.test.ts, so it shares the test database with the other suites one after the
// other.
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { DatabaseManager } from 'mimarjs/db'
import { schema } from 'mimarjs/schema'
import { createTestApp, type TestApplication } from 'mimarjs/testing'
import { testWorkflowStore } from 'mimarjs/testing/conformance'
import { DatabaseWorkflowStore, defineWorkflow, WorkflowManager, workflow } from 'mimarjs/workflow'
import { app as fixture } from '../fixtures/app/bootstrap.ts'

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

/** The suite on the database `env` points at (DATABASE_URL, or the DB_ variables). */
export function testDatabaseWorkflows(name: string, env: Record<string, string>): void {
    describe(`database workflows: ${name}`, () => {
        let instance: TestApplication
        const connection = () => instance.resolve(DatabaseManager).connection()
        const unit = <T>(work: () => Promise<T>) => instance.app.scope(work)
        const drop = async () => {
            for (const table of ['workflow_attributes', 'workflow_steps', 'workflow_runs']) await schema.dropIfExists(table)
        }

        before(async () => {
            instance = await createTestApp(fixture, {
                env: { LOG_CHANNEL: 'null', WORKFLOW_STORE: 'database', QUEUE_CONNECTION: 'sync', ...env },
                register: (app) => app.add(Ordered),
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

        test('workflow.createTables() makes the runs, steps and attributes tables with their keys', async () => {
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
            })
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
    })
}
