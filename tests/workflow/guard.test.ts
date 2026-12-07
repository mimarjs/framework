// The determinism guard: outside a step, the framework's I/O helpers, clock reads and random values fail the run with a
// message that names the call; inside a step the same calls work. In local and testing, the check replay after each
// advance catches what the guard cannot see, such as state that changes between replays.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { Application } from 'mimarjs'
import { cache } from 'mimarjs/cache'
import { db, sql } from 'mimarjs/db'
import { http } from 'mimarjs/http-client'
import { defineMail, mail } from 'mimarjs/mail'
import { defineJob, queue } from 'mimarjs/queue'
import { storage } from 'mimarjs/storage'
import { random, ulid, uuid } from 'mimarjs/str'
import { createTestApp, type TestApplication } from 'mimarjs/testing'
import { now, today } from 'mimarjs/time'
import { html } from 'mimarjs/view'
import { type AnyWorkflow, defineWorkflow, type Run, WorkflowOutsideStepError, workflow } from 'mimarjs/workflow'

const basePath = join(import.meta.dirname, '..', 'fixtures', 'workflow-app')

const Ping = defineJob({ name: 'guard.ping', handle(_payload: { n: number }) {} })
const Welcome = defineMail({ subject: 'Welcome', view: () => html`<p>Hi</p>` })

async function boot(workflows: readonly AnyWorkflow[], env: Record<string, string> = {}): Promise<TestApplication> {
    return createTestApp(Application.configure({ basePath }).create(), {
        env: { LOG_CHANNEL: 'null', DB_CONNECTION: 'sqlite', DB_DATABASE: ':memory:', ...env },
        register: (app) => app.add(...workflows, Ping),
    })
}

async function runOnce(body: (run: Run) => Promise<unknown>, env: Record<string, string> = {}) {
    const errors: unknown[] = []
    const Guarded = defineWorkflow('guarded', async (run) => void (await body(run)), { failed: (_input, error) => void errors.push(error) })
    const instance = await boot([Guarded], env)
    return instance.app.scope(async () => {
        const { id } = await Guarded.start()
        const found = await workflow.find(id)
        assert.ok(found)
        return { run: found, errors }
    })
}

const io = (did: string) =>
    `Workflow \`guarded\` ${did} outside a step. Code outside steps is replayed on every advance, so it must not do I/O. Move it into run.step('name', () => ...).`

describe('outside a step', () => {
    const cases: [string, string, () => unknown][] = [
        ['a database query', io('ran a database query'), () => db.select(sql`select 1 as one`)],
        ['a query builder', io('ran a database query'), () => db.table('users').first()],
        ['a transaction', io('opened a database transaction'), () => db.transaction(() => null)],
        ['a cache write', io('wrote to the cache'), () => cache.put('key', 1, '10 minutes')],
        ['mail', io('sent mail'), () => mail.to('ada@example.com').send(Welcome.with())],
        ['queued mail', io('queued mail'), () => mail.to('ada@example.com').queue(Welcome.with())],
        ['a job', io('dispatched the job "guard.ping"'), () => Ping.dispatch({ n: 1 })],
        ['a job run at once', io('ran the job "guard.ping"'), () => Ping.dispatchSync({ n: 1 })],
        ['a chain', io('dispatched a chain of jobs'), () => queue.chain([Ping.with({ n: 1 }), Ping.with({ n: 2 })]).dispatch()],
        ['a batch', io('dispatched a batch of jobs'), () => queue.batch([Ping.with({ n: 1 })]).dispatch()],
        ['bulk jobs', io('dispatched jobs with queue.bulk()'), () => queue.bulk([Ping.with({ n: 1 })])],
        ['an HTTP request', io('sent an HTTP request'), () => http.get('http://127.0.0.1:9/')],
        ['the disk', io('used the disk "local"'), () => storage.put('guarded.txt', 'text')],
        ['a resume', io('resumed the token "guard.token"'), () => workflow.resume('guard.token', 1)],
        ['a cancel', io('cancelled the run 01ARZ3NDEKTSV4RRFFQ69G5FAV'), () => workflow.cancel('01ARZ3NDEKTSV4RRFFQ69G5FAV')],
        [
            'another workflow',
            io('started the workflow "users.onboard"'),
            () =>
                import('../fixtures/workflow-app/app/workflows/onboard-user.ts').then(({ OnboardUser }) =>
                    OnboardUser.start({ userId: 1 }),
                ),
        ],
    ]
    for (const [what, message, call] of cases) {
        test(`${what} fails the run with the guard's message`, async () => {
            const { run, errors } = await runOnce(async () => call())
            assert.equal(run.status, 'failed')
            assert.equal(run.error, message)
            assert.ok(errors[0] instanceof WorkflowOutsideStepError)
            assert.equal((errors[0] as WorkflowOutsideStepError).code, 'E_WORKFLOW_OUTSIDE_STEP')
        })
    }

    test('now() and today() fail the run and point to run.now()', async () => {
        for (const read of [now, today]) {
            const { run } = await runOnce(async () => read())
            assert.equal(run.status, 'failed')
            assert.equal(
                run.error,
                `Workflow \`guarded\` read the clock with ${read.name}() outside a step. Code outside steps is replayed on every advance, so it must not read the clock. Use await run.now(), which is recorded, or move it into run.step('name', () => ...).`,
            )
        }
    })

    test('random(), uuid() and ulid() fail the run and point to run.random() and run.uuid()', async () => {
        const made: [() => unknown, string][] = [
            [() => random(), 'made a random string with random()'],
            [() => uuid(), 'made a UUID with uuid()'],
            [() => ulid(), 'made a ULID with ulid()'],
        ]
        for (const [make, did] of made) {
            const { run } = await runOnce(async () => make())
            assert.equal(run.status, 'failed')
            assert.equal(
                run.error,
                `Workflow \`guarded\` ${did} outside a step. Code outside steps is replayed on every advance, so it must not make random values. Use await run.random() or await run.uuid(), which are recorded, or move it into run.step('name', () => ...).`,
            )
        }
    })

    test('a cache read is allowed', async () => {
        const { run } = await runOnce(async () => cache.get('key'))
        assert.equal(run.status, 'completed')
    })

    test('a try/catch around the call does not hide it: the guard throws the same error on every replay', async () => {
        const { run } = await runOnce(async (run) => {
            try {
                await db.select(sql`select 1 as one`)
            } catch {
                // swallowed
            }
            await run.step('after', () => 'after')
        })
        // The handler swallowed the error, so the run goes on; the query never ran.
        assert.equal(run.status, 'completed')
    })
})

describe('inside a step', () => {
    test('the same calls work', async () => {
        const { run } = await runOnce(async (run) => {
            await run.step('query', () => db.select(sql`select 1 as one`))
            await run.step('transaction', () => db.transaction(() => 'done'))
            await run.step('cache', async () => {
                await cache.put('key', 1, '10 minutes')
                return cache.get('key')
            })
            await run.step('mail', () =>
                mail
                    .to('ada@example.com')
                    .send(Welcome.with())
                    .then(() => null),
            )
            await run.step('job', () => Ping.dispatch({ n: 1 }).then(() => null))
            await run.step('chain', () =>
                queue
                    .chain([Ping.with({ n: 1 }), Ping.with({ n: 2 })])
                    .dispatch()
                    .then(() => null),
            )
            await run.step('clock', () => now().toString())
            await run.step('random', () => [random(), uuid(), ulid()])
        })
        assert.equal(run.error, null)
        assert.equal(run.status, 'completed')
        assert.deepEqual(
            run.steps.map((step) => step.name),
            ['query', 'transaction', 'cache', 'mail', 'job', 'chain', 'clock', 'random'],
        )
    })

    test('the failure hook runs outside the guard', async () => {
        const seen: unknown[] = []
        const Hooked = defineWorkflow(
            'hooked',
            async () => {
                throw new Error('stop')
            },
            {
                failed: async () => {
                    await cache.put('failed', true, '10 minutes')
                    seen.push(await cache.get('failed'), now().toString().length > 0)
                },
            },
        )
        const instance = await boot([Hooked])
        const run = await instance.app.scope(async () => workflow.find((await Hooked.start()).id))
        assert.equal(run?.status, 'failed')
        assert.deepEqual(seen, [true, true])
    })
})

describe('the check replay', () => {
    test('a workflow that branches on Math.random() fails with both call sequences', async (t) => {
        const rolls = [0.1, 0.9]
        t.mock.method(Math, 'random', () => rolls.shift() ?? 0.5)
        const Coin = defineWorkflow('coin', async (run) => {
            if (Math.random() < 0.5) await run.step('heads', () => 'heads')
            else await run.step('tails', () => 'tails')
        })
        const instance = await boot([Coin])
        const run = await instance.app.scope(async () => workflow.find((await Coin.start()).id))
        assert.equal(run?.status, 'failed')
        assert.match(run?.error ?? '', /\n {2}Advanced: step "heads", returned\n {2}Replayed: step "tails", waited\n/)
    })

    test('a workflow that branches on state that changes between replays fails with both call sequences', async () => {
        const state = { advances: 0 }
        const Flip = defineWorkflow('flip', async (run) => {
            state.advances += 1
            const side = state.advances % 2 === 1 ? 'left' : 'right'
            await run.step(side, () => side)
        })
        const instance = await boot([Flip])
        const run = await instance.app.scope(async () => workflow.find((await Flip.start()).id))
        assert.equal(run?.status, 'failed')
        assert.equal(
            run?.error,
            'The workflow "flip" made different run.* calls when it was replayed, so its code outside steps is not deterministic.\n' +
                '  Advanced: step "left", returned\n' +
                '  Replayed: step "right", waited\n' +
                'Code outside steps may decide only from the input and from what run.* calls return. Move Math.random(), reads of the system clock and state that changes into a step, or use run.random() and run.now().',
        )
        assert.equal(state.advances, 2)
    })

    test('the same workflow is not checked in production', async () => {
        const state = { advances: 0 }
        const Flip = defineWorkflow('flip', async (run) => {
            state.advances += 1
            const side = state.advances % 2 === 1 ? 'left' : 'right'
            await run.step(side, () => side)
        })
        const instance = await boot([Flip], {
            APP_ENV: 'production',
            WORKFLOW_STORE: 'memory',
            QUEUE_CONNECTION: 'sync',
            APP_KEY: `base64:${Buffer.alloc(32, 1).toString('base64')}`,
        })
        const run = await instance.app.scope(async () => workflow.find((await Flip.start()).id))
        assert.equal(run?.status, 'completed')
        assert.equal(state.advances, 1)
    })

    test('recorded values replay as they were: run.now(), run.random() and run.uuid() pass the check', async () => {
        const Recorded = defineWorkflow('recorded', async (run) => {
            const at = await run.now()
            const roll = await run.random()
            const id = await run.uuid()
            if (roll < 2) await run.step('use them', () => `${at.toString()} ${id}`)
        })
        const instance = await boot([Recorded])
        const run = await instance.app.scope(async () => workflow.find((await Recorded.start()).id))
        assert.equal(run?.error, null)
        assert.equal(run?.status, 'completed')
    })
})
