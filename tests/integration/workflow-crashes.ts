// The crash-injection suite: a worker that stops dead at every boundary of a five-step workflow with a sleep and an
// external signal, on a real database. Each scenario stops the worker at one call it makes to the workflow store
// (claiming the run, recording a step, a sleep or a wait, reading a token, releasing the run), before the call takes
// effect or just after it. Nothing after that point runs: the run's lease is held until it runs out, and the worker's
// job is lost with it. The queue then gives the job to another worker (after QUEUE_RETRY_AFTER), and workflow:recover
// runs, as the schedule runs it. Every run must complete with the workflow's output, the signal read once and the sleep
// kept, and each step's side effect applied once: twice only for the step whose result the stop kept from being saved,
// which runs again with the same idempotency key. Run from database.test.ts.
import assert from 'node:assert/strict'
import { AsyncLocalStorage } from 'node:async_hooks'
import { after, before, describe, test } from 'node:test'
import { DatabaseManager, db } from 'mimarjs/db'
import { type QueueFake, queue } from 'mimarjs/queue'
import { schema } from 'mimarjs/schema'
import { createTestApp, type TestApplication } from 'mimarjs/testing'
import { now } from 'mimarjs/time'
import {
    type AdvancePayload,
    advanceJob,
    DatabaseWorkflowStore,
    defineToken,
    defineWorkflow,
    type Entry,
    type NewRun,
    type Outcome,
    type RunAttributes,
    type RunFilter,
    type RunInfo,
    type StepInfo,
    WorkflowManager,
    type WorkflowStore,
    workflow,
} from 'mimarjs/workflow'
import { app as fixture } from '../fixtures/app/bootstrap.ts'

const answered = defineToken<{ score: number }>('crash.answered')
const steps = ['create account', 'send welcome email', 'count projects', 'record answer', 'send summary'] as const
const day = 86_400_000

/** A step's side effect: a row that says which step ran, with its idempotency key and the time on the application's clock. */
async function effect(step: StepInfo): Promise<void> {
    await db.table('crash_effects').insert({ run_id: step.runId, step: step.name, key: step.key, at: now().epochMilliseconds })
}

const Onboarding = defineWorkflow('crash.onboarding', async (run, input: { user: number }) => {
    const account = await run.step('create account', async (step) => {
        await effect(step)
        return `account ${input.user}`
    })
    await run.step('send welcome email', effect)
    await run.sleep('1 day')
    const projects = await run.step('count projects', async (step) => {
        await effect(step)
        return 0
    })
    const answer = await run.waitFor(answered(input.user), { timeout: '7 days' })
    await run.step('record answer', effect)
    const summary = await run.step('send summary', async (step) => {
        await effect(step)
        return `${account}: ${answer?.score ?? 'no answer'}`
    })
    return { account, projects, answer, summary }
})

/** A worker: dead once it has stopped, after which every call it makes to the store never returns. */
interface Worker {
    dead: boolean
    readonly died: () => void
}

const workers = new AsyncLocalStorage<Worker>()

function never<T>(): Promise<T> {
    return new Promise<T>(() => {})
}

/**
 * The database store, with a worker that stops at a planned call. Calls from outside a worker (the test, a resume, the
 * recover command) always go through; reads and lease renewals are not boundaries, but a dead worker makes none.
 */
class StoppingStore implements WorkflowStore {
    readonly #store: WorkflowStore
    /** The boundaries workers reached, in order: `record step "count projects" completed`. */
    readonly calls: string[] = []
    /** Where the worker stops: the number of the call, from 1, and whether the call takes effect first. */
    plan: { readonly at: number; readonly after: boolean } | null = null

    constructor(store: WorkflowStore) {
        this.#store = store
    }

    #through<T>(call: string | null, work: () => Promise<T>): Promise<T> {
        const worker = workers.getStore()
        if (worker === undefined) return work()
        if (worker.dead) return never()
        if (call === null) return work()
        this.calls.push(call)
        if (this.plan?.at !== this.calls.length) return work()
        const effect = this.plan.after
            ? work().then(
                  () => {},
                  () => {},
              )
            : Promise.resolve()
        return effect.then(() => {
            worker.dead = true
            worker.died()
            return never<T>()
        })
    }

    create(run: NewRun) {
        return this.#through('create', () => this.#store.create(run))
    }
    claim(id: string, lease: number) {
        return this.#through('claim', () => this.#store.claim(id, lease))
    }
    record(id: string, lease: string, entry: Entry) {
        return this.#through(`record ${entry.kind} "${entry.name}" ${entry.status}`, () => this.#store.record(id, lease, entry))
    }
    wait(id: string, lease: string, token: string, number: number) {
        return this.#through(`wait for "${token}" #${number}`, () => this.#store.wait(id, lease, token, number))
    }
    stopWaiting(id: string, lease: string, token: string) {
        return this.#through(`stop waiting for "${token}"`, () => this.#store.stopWaiting(id, lease, token))
    }
    resume(token: string, value: string, at: Temporal.Instant) {
        return this.#through(`resume "${token}"`, () => this.#store.resume(token, value, at))
    }
    waiting(token: string) {
        return this.#through(null, () => this.#store.waiting(token))
    }
    setAttributes(id: string, lease: string, attributes: RunAttributes) {
        return this.#through('set attributes', () => this.#store.setAttributes(id, lease, attributes))
    }
    renew(id: string, lease: string, duration: number) {
        return this.#through(null, () => this.#store.renew(id, lease, duration))
    }
    release(id: string, lease: string, outcome: Outcome, at: Temporal.Instant) {
        return this.#through(`release ${outcome.kind}`, () => this.#store.release(id, lease, outcome, at))
    }
    find(id: string) {
        return this.#through(null, () => this.#store.find(id))
    }
    entries(id: string) {
        return this.#through(null, () => this.#store.entries(id))
    }
    list(filter?: RunFilter) {
        return this.#through(null, () => this.#store.list(filter))
    }
    cancel(id: string, reason: string | null, at: Temporal.Instant) {
        return this.#through('cancel', () => this.#store.cancel(id, reason, at))
    }
    retry(id: string, at: Temporal.Instant) {
        return this.#through('retry', () => this.#store.retry(id, at))
    }
    overdue(at: Temporal.Instant) {
        return this.#through(null, () => this.#store.overdue(at))
    }
    prune(before: Temporal.Instant) {
        return this.#through('prune', () => this.#store.prune(before))
    }
}

/** The suite on the database `env` points at (DATABASE_URL, or the DB_ variables). */
export function testWorkflowCrashes(name: string, env: Record<string, string>): void {
    describe(`workflow crashes: ${name}`, () => {
        let instance: TestApplication
        let store: StoppingStore
        let jobs: QueueFake
        const unit = <T>(work: () => Promise<T>) => instance.app.scope(work)
        const drop = async () => {
            for (const table of [
                'crash_effects',
                'workflow_resumes',
                'workflow_waits',
                'workflow_attributes',
                'workflow_steps',
                'workflow_runs',
            ]) {
                await schema.dropIfExists(table)
            }
        }

        before(async () => {
            instance = await createTestApp(fixture, {
                env: { LOG_CHANNEL: 'null', WORKFLOW_STORE: 'stopping', QUEUE_CONNECTION: 'database', ...env },
                register: (app) => {
                    app.add(Onboarding)
                    app.workflow().extend('stopping', () => {
                        store = new StoppingStore(
                            new DatabaseWorkflowStore({ connection: () => instance.resolve(DatabaseManager).connection() }),
                        )
                        return store
                    })
                },
            })
            await unit(async () => {
                await drop()
                await workflow.createTables()
                await schema.create('crash_effects', (table) => {
                    table.id()
                    table.string('run_id')
                    table.string('step')
                    table.string('key')
                    table.bigInteger('at')
                })
                instance.resolve(WorkflowManager).store()
                jobs = queue.fake([advanceJob])
            })
        })
        after(async () => {
            await unit(drop)
            await instance.app.close()
        })

        /** Advances the run as one worker does; true when the worker stopped. */
        async function advanceAs(payload: AdvancePayload): Promise<boolean> {
            const { promise: died, resolve } = Promise.withResolvers<void>()
            const worker: Worker = { dead: false, died: resolve }
            const woke = typeof payload.at === 'number' ? Temporal.Instant.fromEpochMilliseconds(payload.at) : null
            const advanced = workers.run(worker, () =>
                unit(() =>
                    instance
                        .resolve(WorkflowManager)
                        .advance(payload.run, { signal: new AbortController().signal, attempt: 1, maxTries: 10 }, woke),
                ),
            )
            return Promise.race([advanced.then(() => false), died.then(() => true)])
        }

        /**
         * Starts a run and works it to its end: the queued advances in the order they are due, the signal once the run
         * waits for it, workflow:recover whenever nothing is due, and the clock moved to the next thing due.
         */
        async function work(user: number): Promise<{ run: RunInfo; started: number; stops: number }> {
            instance.freezeTime()
            const started = instance.clock.now().epochMilliseconds
            const queued: { payload: AdvancePayload; at: number }[] = []
            let seen = jobs.dispatched(advanceJob).length
            const collect = () => {
                const dispatched = jobs.dispatched(advanceJob)
                const time = instance.clock.now().epochMilliseconds
                for (const job of dispatched.slice(seen)) queued.push({ payload: job.payload, at: time + job.delay })
                seen = dispatched.length
            }
            const { id } = await unit(() => Onboarding.start({ user }))
            let signalled = false
            let stops = 0
            for (let round = 0; round < 100; round++) {
                collect()
                const run = await unit(() => workflow.find(id))
                assert.ok(run !== null)
                if (run.status === 'completed' || run.status === 'failed' || run.status === 'cancelled') return { run, started, stops }
                const time = instance.clock.now().epochMilliseconds
                queued.sort((a, b) => a.at - b.at)
                const next = queued[0]
                if (next !== undefined && next.at <= time) {
                    queued.shift()
                    if (await advanceAs(next.payload)) {
                        // The worker is gone. Its lease runs out, and the queue gives its job to another worker later.
                        stops += 1
                        await unit(() => db.table('workflow_runs').where('id', id).whereNotNull('lease_token').update({ leased_until: 0 }))
                        queued.push({ payload: next.payload, at: time + 90_000 })
                    }
                    continue
                }
                if (!signalled && (await unit(() => workflow.waitingFor(answered(user)))) !== null) {
                    assert.equal(await unit(() => workflow.resume(answered(user), { score: 9 })), 'delivered')
                    // A second resume of one wait is kept and never read.
                    assert.equal(await unit(() => workflow.resume(answered(user), { score: 1 })), 'buffered')
                    signalled = true
                    continue
                }
                // Nothing is due: the schedule runs workflow:recover, then time passes.
                if ((await unit(() => instance.resolve(WorkflowManager).recover())).length > 0) continue
                const wake = run.wakeAt?.epochMilliseconds ?? Number.POSITIVE_INFINITY
                const until = Math.min(wake, ...queued.map((job) => job.at))
                assert.ok(Number.isFinite(until), `the run ${id} has nothing left to wake it: ${JSON.stringify(run)}`)
                instance.travelTo(Temporal.Instant.fromEpochMilliseconds(Math.max(until, time)))
            }
            assert.fail(`the run ${id} did not end in 100 rounds`)
        }

        /** Checks the run completed once, with each step's effect applied once (twice for `again`). */
        async function check(user: number, result: { run: RunInfo; started: number }, again: string | null): Promise<void> {
            const { run, started } = result
            assert.equal(run.status, 'completed', run.error ?? '')
            assert.deepEqual(run.output, {
                account: `account ${user}`,
                projects: 0,
                answer: { score: 9 },
                summary: `account ${user}: 9`,
            })
            const rows = await unit(() => db.table('crash_effects').where('run_id', run.id).orderBy('id').get())
            for (const step of steps) {
                const ran = rows.filter((row) => row.step === step)
                assert.equal(ran.length, step === again ? 2 : 1, `the step "${step}" ran ${ran.length} times`)
                assert.deepEqual([...new Set(ran.map((row) => row.key))], [`${run.id}:${step}`], 'every run of a step has its key')
            }
            const counted = rows.find((row) => row.step === 'count projects')
            assert.ok(Number(counted?.at) >= started + day, 'the step after the sleep ran a day later')
        }

        test('without a stop, the run completes, and its worker reaches every boundary once', async () => {
            store.plan = null
            store.calls.length = 0
            const result = await work(1)
            await check(1, result, null)
            assert.deepEqual(store.calls, [
                'claim',
                'record step "create account" completed',
                'record step "send welcome email" completed',
                'record sleep "1" pending',
                'release waiting',
                'claim',
                'record sleep "1" completed',
                'record step "count projects" completed',
                'record wait "crash.answered.1" pending',
                'wait for "crash.answered.1" #1',
                'release waiting',
                'claim',
                'wait for "crash.answered.1" #1',
                'record wait "crash.answered.1" completed',
                'record step "record answer" completed',
                'record step "send summary" completed',
                'release completed',
            ])
        })

        test('a worker stopped at any boundary, before or after it takes effect: every run completes', async (t) => {
            store.plan = null
            store.calls.length = 0
            await work(2)
            const boundaries = [...store.calls]
            let user = 100
            for (const after of [false, true]) {
                for (const [index, boundary] of boundaries.entries()) {
                    const call = boundary.replace('crash.answered.2', 'crash.answered.N')
                    await t.test(`stopped ${after ? 'after' : 'before'} call ${index + 1}: ${call}`, async () => {
                        user += 1
                        store.calls.length = 0
                        store.plan = { at: index + 1, after }
                        const result = await work(user)
                        store.plan = null
                        assert.equal(result.stops, 1, 'the worker stopped once')
                        assert.equal(store.calls[index]?.replace(`crash.answered.${user}`, 'crash.answered.N'), call)
                        const step = /^record step "(.+)" completed$/.exec(call)?.[1] ?? null
                        await check(user, result, after ? null : step)
                    })
                }
            }
        })
    })
}
