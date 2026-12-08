// Time and signals: durable sleeps on the application's clock (that survive a restart), waits for a token with
// `workflow.resume()` (before, during and after the wait; duplicates; timeouts; one owner per token), inboxes, claims
// at start, cancelling, signed resume and webhook URLs, resumes inside a transaction, and the boot warning for runs on a
// sync queue connection.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { describe, test } from 'node:test'
import { Application } from 'mimarjs'
import { db } from 'mimarjs/db'
import type { DurationInput } from 'mimarjs/time'
import { createTestApp, type TestApplication } from 'mimarjs/testing'
import {
    type AnyWorkflow,
    defineToken,
    defineWorkflow,
    MemoryWorkflowStore,
    TokenTakenError,
    WorkflowManager,
    type WorkflowStore,
    workflow,
} from 'mimarjs/workflow'

const basePath = join(import.meta.dirname, '..', 'fixtures', 'workflow-app')

async function boot(workflows: readonly AnyWorkflow[], env: Record<string, string> = {}, store?: WorkflowStore): Promise<TestApplication> {
    return createTestApp(Application.configure({ basePath }).create(), {
        env: { LOG_CHANNEL: 'null', ...(store === undefined ? {} : { WORKFLOW_STORE: 'shared' }), ...env },
        register: (app) => {
            app.add(...workflows)
            if (store !== undefined) app.workflow().extend('shared', () => store)
        },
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

const steps = (run: { steps: readonly { kind: string; name: string; status: string }[] }) =>
    run.steps.map((step) => [step.kind, step.name, step.status])

const approval = defineToken<{ approved: boolean }>('orders.approval')

const Approve = defineWorkflow('orders.approve', async (run, input: { orderId: number }) => {
    const decision = await run.waitFor(approval(input.orderId))
    return { approved: decision.approved }
})

describe('sleeping', () => {
    test('a sleep suspends the run until the clock passes its wake time; a try/catch around it does not wake it', async () => {
        const seen: string[] = []
        const Nap = defineWorkflow('nap', async (run) => {
            try {
                await run.sleep('3 days')
            } catch {
                seen.push('caught')
            }
            await run.step('after', () => void seen.push('ran'))
        })
        const instance = await boot([Nap])
        instance.freezeTime()
        const { id } = await instance.app.scope(() => Nap.start())
        let run = await find(instance, id)
        assert.equal(run.status, 'waiting')
        assert.ok(run.wakeAt?.equals(run.startedAt.add({ hours: 72 })))
        assert.deepEqual(steps(run), [['sleep', '1', 'pending']])

        instance.travel('2 days')
        await advance(instance, id)
        assert.equal((await find(instance, id)).status, 'waiting')
        assert.deepEqual(seen, [])

        instance.travel('1 day')
        await advance(instance, id)
        run = await find(instance, id)
        assert.equal(run.status, 'completed')
        assert.deepEqual(seen, ['ran'])
        assert.deepEqual(steps(run), [
            ['sleep', '1', 'completed'],
            ['step', 'after', 'completed'],
        ])
    })

    test('sleepUntil waits for a time, and goes on at once when the time has passed; named sleeps keep their names', async () => {
        const Launch = defineWorkflow('launch', async (run, input: { at: Temporal.Instant }) => {
            await run.sleepUntil(input.at, 'launch')
            await run.sleepUntil(Temporal.ZonedDateTime.from('2000-01-01T00:00[Asia/Riyadh]'))
            await run.sleep('1 hour', 'cooling off')
            await run.sleep('0s')
        })
        const instance = await boot([Launch])
        const at = instance.freezeTime().add({ hours: 5 })
        const { id } = await instance.app.scope(() => Launch.start({ at }))
        assert.ok((await find(instance, id)).wakeAt?.equals(at))
        instance.travel('5 hours')
        await advance(instance, id)
        let run = await find(instance, id)
        assert.ok(run.wakeAt?.equals(at.add({ hours: 1 })))
        assert.deepEqual(steps(run), [
            ['sleep', 'launch', 'completed'],
            ['sleep', '1', 'completed'],
            ['sleep', 'cooling off', 'pending'],
        ])
        instance.travel('1 hour')
        await advance(instance, id)
        run = await find(instance, id)
        assert.equal(run.status, 'completed')
        assert.deepEqual(steps(run).at(-1), ['sleep', '2', 'completed'])
    })

    test('a sleep name used twice, or a duration that is not one, fails the run', async () => {
        const Twice = defineWorkflow('twice', async (run) => {
            await run.sleep('1s', 'pause')
            await run.sleep('1s', 'pause')
        })
        const Nonsense = defineWorkflow('nonsense', async (run) => {
            await run.sleep('soon' as DurationInput)
        })
        const instance = await boot([Twice, Nonsense])
        const twice = await instance.app.scope(() => Twice.start())
        instance.travel('1s')
        await advance(instance, twice.id)
        const run = await find(instance, twice.id)
        assert.equal(run.status, 'failed')
        assert.equal(
            run.error,
            'The workflow "twice" reached the sleep "pause" twice. A sleep\'s name is the identity of its stored wake time, so each named sleep needs its own name.',
        )
        const nonsense = await find(instance, (await instance.app.scope(() => Nonsense.start())).id)
        assert.equal(nonsense.status, 'failed')
        assert.match(nonsense.error ?? '', /^run\.sleep\(\) of the workflow "nonsense" was given "soon", which is not a duration/)
    })

    test('a sleep survives a restart: another process finds its wake time in the store and goes on', async () => {
        const store = new MemoryWorkflowStore()
        const Restarted = defineWorkflow('restarted', async (run) => {
            await run.sleep('1 hour')
            return run.step('wake', () => 'woke')
        })
        const first = await boot([Restarted], {}, store)
        const { id } = await first.app.scope(() => Restarted.start())
        assert.equal((await find(first, id)).status, 'waiting')
        await first.app.close()

        const second = await boot([Restarted], {}, store)
        second.travelTo((await find(second, id)).wakeAt!)
        await advance(second, id)
        const run = await find(second, id)
        assert.equal(run.status, 'completed')
        assert.equal(run.output, 'woke')
    })
})

describe('waiting for a token', () => {
    test('waitFor suspends the run until a resume gives the token a value', async () => {
        const instance = await boot([Approve])
        const { id } = await instance.app.scope(() => Approve.start({ orderId: 7 }))
        let run = await find(instance, id)
        assert.equal(run.status, 'waiting')
        assert.equal(run.wakeAt, null)
        assert.deepEqual(run.waitingFor, ['orders.approval.7'])
        assert.deepEqual(steps(run), [['wait', 'orders.approval.7', 'pending']])
        assert.equal((await instance.app.scope(() => workflow.waitingFor(approval(7))))?.id, id)

        assert.equal(await instance.app.scope(() => workflow.resume(approval(7), { approved: true })), 'delivered')
        run = await find(instance, id)
        assert.equal(run.status, 'completed')
        assert.deepEqual(run.output, { approved: true })
        assert.deepEqual(run.waitingFor, [])
        assert.deepEqual(steps(run), [['wait', 'orders.approval.7', 'completed']])
        // The run has ended and given up its token.
        assert.equal(await instance.app.scope(() => workflow.resume(approval(7), { approved: false })), 'not-found')
        assert.equal(await instance.app.scope(() => workflow.waitingFor(approval(7))), null)
    })

    test('a resume that arrives before the run waits is kept when the start claims the token, and finds nothing otherwise', async () => {
        const Later = defineWorkflow('later', async (run, input: { orderId: number }) => {
            await run.sleep('1 hour')
            return run.waitFor(approval(input.orderId))
        })
        const instance = await boot([Later])
        const claimed = await instance.app.scope(() => Later.start({ orderId: 1 }, { claim: [approval(1)] }))
        const unclaimed = await instance.app.scope(() => Later.start({ orderId: 2 }))
        assert.equal(await instance.app.scope(() => workflow.resume(approval(1), { approved: true })), 'buffered')
        assert.equal(await instance.app.scope(() => workflow.resume(approval(2), { approved: true })), 'not-found')

        instance.travel('1 hour')
        await advance(instance, claimed.id)
        await advance(instance, unclaimed.id)
        const run = await find(instance, claimed.id)
        assert.equal(run.status, 'completed')
        assert.deepEqual(run.output, { approved: true })
        assert.equal((await find(instance, unclaimed.id)).status, 'waiting')
    })

    test('a duplicate resume is ignored: the wait took the first value', async () => {
        const Once = defineWorkflow('once', async (run) => {
            const decision = await run.waitFor(approval(3))
            await run.sleep('1 hour')
            return decision
        })
        const instance = await boot([Once])
        const { id } = await instance.app.scope(() => Once.start())
        assert.equal(await instance.app.scope(() => workflow.resume(approval(3), { approved: true })), 'delivered')
        assert.equal(await instance.app.scope(() => workflow.resume(approval(3), { approved: false })), 'buffered')
        instance.travel('1 hour')
        await advance(instance, id)
        const run = await find(instance, id)
        assert.equal(run.status, 'completed')
        assert.deepEqual(run.output, { approved: true })
    })

    test('a wait with a timeout gives null when the time passes first, and the value when it comes first', async () => {
        const replied = defineToken<string>('tickets.reply')
        const Reminder = defineWorkflow('reminder', async (run, input: { ticket: number }) => {
            const reply = await run.waitFor(replied(input.ticket), { timeout: '2 days' })
            return reply ?? 'no reply'
        })
        const instance = await boot([Reminder])
        instance.freezeTime()
        const late = await instance.app.scope(() => Reminder.start({ ticket: 1 }))
        const run = await find(instance, late.id)
        assert.ok(run.wakeAt?.equals(run.startedAt.add({ hours: 48 })))
        const early = await instance.app.scope(() => Reminder.start({ ticket: 2 }))
        assert.equal(await instance.app.scope(() => workflow.resume(replied(2), 'thanks')), 'delivered')
        assert.equal((await find(instance, early.id)).output, 'thanks')

        instance.travel('2 days')
        await advance(instance, late.id)
        assert.equal((await find(instance, late.id)).output, 'no reply')
        assert.equal(await instance.app.scope(() => workflow.resume(replied(1), 'too late')), 'not-found')
    })

    test('a value that arrives while the run is advancing is read on its next advance', async () => {
        const raced = defineToken<string>('raced')
        const Racing = defineWorkflow('racing', async (run) => {
            const [value, resumed] = await Promise.all([
                run.waitFor(raced(1)),
                run.step('resume meanwhile', async () => {
                    await delay(20)
                    return workflow.resume(raced(1), 'during')
                }),
            ])
            return { value, resumed }
        })
        const instance = await boot([Racing])
        const { id } = await instance.app.scope(() => Racing.start())
        const run = await find(instance, id)
        assert.equal(run.status, 'completed')
        assert.deepEqual(run.output, { value: 'during', resumed: 'delivered' })
    })

    test('a token belongs to one run: a second run that waits for it fails naming the owner, and a start that claims it is refused', async () => {
        const Holder = defineWorkflow('holder', async (run) => run.waitFor('shared.token'))
        const instance = await boot([Holder])
        const first = await instance.app.scope(() => Holder.start())
        const second = await instance.app.scope(() => Holder.start())
        assert.equal((await find(instance, first.id)).status, 'waiting')
        const failed = await find(instance, second.id)
        assert.equal(failed.status, 'failed')
        assert.equal(
            failed.error,
            `The workflow "holder" waits for the token "shared.token", which the unfinished run ${first.id} owns. A token belongs to one run at a time: give each run its own, such as one made from a record's id.`,
        )
        await assert.rejects(
            instance.app.scope(() => Holder.start(undefined, { claim: ['shared.token'] })),
            (error: unknown) => error instanceof TokenTakenError && error.owner === first.id && error.token === 'shared.token',
        )
    })

    test('a run waits for each token once', async () => {
        const Again = defineWorkflow('again', async (run) => {
            await run.waitFor('again.token', { timeout: '0s' })
            await run.waitFor('again.token')
        })
        const instance = await boot([Again])
        const run = await find(instance, (await instance.app.scope(() => Again.start())).id)
        assert.equal(run.status, 'failed')
        assert.equal(
            run.error,
            'The workflow "again" waited for the token "again.token" twice. A run waits for each token once: read several values with run.inbox(token).',
        )
    })

    test('a resume inside a transaction happens when it commits, and never after a rollback', async () => {
        const instance = await boot([Approve], { DB_CONNECTION: 'sqlite', DB_DATABASE: ':memory:' })
        const committed = await instance.app.scope(() => Approve.start({ orderId: 40 }))
        const rolledBack = await instance.app.scope(() => Approve.start({ orderId: 41 }))
        await instance.app.scope(async () => {
            await db.transaction(async () => {
                assert.equal(await workflow.resume(approval(40), { approved: true }), 'pending')
                assert.equal((await workflow.find(committed.id))?.status, 'waiting')
            })
            assert.equal((await workflow.find(committed.id))?.status, 'completed')
            await assert.rejects(
                db.transaction(async () => {
                    assert.equal(await workflow.resume(approval(41), { approved: true }), 'pending')
                    throw new Error('roll back')
                }),
                /roll back/,
            )
            assert.equal((await workflow.find(rolledBack.id))?.status, 'waiting')
        })
    })
})

describe('inboxes', () => {
    const votes = defineToken<{ approve: boolean; by: string }>('expenses.votes')
    const Expense = defineWorkflow('expense', async (run, input: { id: number }) => {
        const inbox = run.inbox(votes(input.id))
        const approvers: string[] = []
        while (approvers.length < 2) {
            const vote = await inbox.next({ timeout: '5 days' })
            if (vote === null || !vote.approve) return { approved: false, approvers }
            approvers.push(vote.by)
        }
        return { approved: true, approvers }
    })

    test('an inbox reads values in the order they arrived, keeping those that arrive while the run is busy', async () => {
        const instance = await boot([Expense])
        const { id } = await instance.app.scope(() => Expense.start({ id: 1 }, { claim: [votes(1)] }))
        assert.deepEqual((await find(instance, id)).waitingFor, ['expenses.votes.1'])
        assert.equal(await instance.app.scope(() => workflow.resume(votes(1), { approve: true, by: 'ada' })), 'delivered')
        assert.equal(await instance.app.scope(() => workflow.resume(votes(1), { approve: true, by: 'grace' })), 'delivered')
        const run = await find(instance, id)
        assert.equal(run.status, 'completed')
        assert.deepEqual(run.output, { approved: true, approvers: ['ada', 'grace'] })
        assert.deepEqual(steps(run), [
            ['inbox', 'expenses.votes.1 #1', 'completed'],
            ['inbox', 'expenses.votes.1 #2', 'completed'],
        ])

        const early = await instance.app.scope(() => Expense.start({ id: 2 }, { claim: [votes(2)] }))
        for (const by of ['alan', 'barbara']) await instance.app.scope(() => workflow.resume(votes(2), { approve: true, by }))
        assert.deepEqual((await find(instance, early.id)).output, { approved: true, approvers: ['alan', 'barbara'] })
    })

    test('after a read times out, a value that comes later goes to the next read', async () => {
        const Replies = defineWorkflow('replies', async (run) => {
            const inbox = run.inbox<string>('replies.1')
            const first = await inbox.next({ timeout: '1 hour' })
            const second = await inbox.next()
            return [first, second]
        })
        const instance = await boot([Replies])
        const { id } = await instance.app.scope(() => Replies.start())
        instance.travel('1 hour')
        await advance(instance, id)
        assert.deepEqual((await find(instance, id)).waitingFor, ['replies.1'])
        assert.equal(await instance.app.scope(() => workflow.resume('replies.1', 'late')), 'delivered')
        assert.deepEqual((await find(instance, id)).output, [null, 'late'])
    })

    test('reading an inbox again before its last read finished fails the run', async () => {
        const Eager = defineWorkflow('eager', async (run) => {
            const inbox = run.inbox('eager.1')
            await Promise.all([inbox.next(), inbox.next()])
        })
        const instance = await boot([Eager])
        const run = await find(instance, (await instance.app.scope(() => Eager.start())).id)
        assert.equal(run.status, 'failed')
        assert.equal(
            run.error,
            'The workflow "eager" read the inbox "eager.1" again before its last read finished. Await each next() before the next one.',
        )
    })
})

describe('cancelling', () => {
    test('cancel ends a waiting run with its reason and frees its token; a resume then finds nothing', async () => {
        const instance = await boot([Approve])
        const { id } = await instance.app.scope(() => Approve.start({ orderId: 20 }))
        assert.equal(await instance.app.scope(() => workflow.cancel(id, { reason: 'The order was withdrawn.' })), true)
        const run = await find(instance, id)
        assert.equal(run.status, 'cancelled')
        assert.equal(run.error, 'The order was withdrawn.')
        assert.equal(await instance.app.scope(() => workflow.resume(approval(20), { approved: true })), 'not-found')
        assert.equal(await instance.app.scope(() => workflow.cancel(id)), false)
        assert.equal(await instance.app.scope(() => workflow.cancel('01ARZ3NDEKTSV4RRFFQ69G5FAV')), false)
        const again = await instance.app.scope(() => Approve.start({ orderId: 20 }))
        assert.equal((await find(instance, again.id)).status, 'waiting')
    })

    test('a step that is running when the run is cancelled finishes, and no further step starts', async () => {
        const ran: string[] = []
        const Stopped = defineWorkflow('stopped', async (run) => {
            await run.step('first', async () => {
                ran.push('first')
                await workflow.cancel(run.id, { reason: 'stop' })
                ran.push('first finished')
            })
            await run.step('second', () => void ran.push('second'))
        })
        const instance = await boot([Stopped])
        const { id } = await instance.app.scope(() => Stopped.start())
        const run = await find(instance, id)
        assert.equal(run.status, 'cancelled')
        assert.equal(run.error, 'stop')
        assert.deepEqual(ran, ['first', 'first finished'])
        assert.deepEqual(run.steps, [])
    })
})

describe('resume URLs', () => {
    test('a signed resume URL resumes the token when requested; a changed or expired one is refused', async () => {
        const instance = await boot([Approve])
        const { id } = await instance.app.scope(() => Approve.start({ orderId: 30 }))
        const link = await instance.app.scope(async () => workflow.resumeUrl(approval(30), { approved: true }, { expires: '7 days' }))
        const short = await instance.app.scope(async () => workflow.resumeUrl(approval(30), { approved: false }, { expires: '1 hour' }))
        assert.match(link, /^http:\/\/localhost(:\d+)?\/_workflow\/resume\?/)

        const changed = new URL(link)
        changed.searchParams.set('workflow_value', JSON.stringify({ approved: false }))
        ;(await instance.get(changed.toString())).assertStatus(403)
        instance.travel('2 hours')
        ;(await instance.get(short)).assertStatus(403)
        assert.equal((await find(instance, id)).status, 'waiting')

        const response = await instance.get(link)
        response.assertStatus(202)
        assert.deepEqual(response.json(), { resumed: 'delivered' })
        assert.deepEqual((await find(instance, id)).output, { approved: true })
        ;(await instance.get(link)).assertStatus(404)
    })

    test('a URL made inside a run resumes that run only: a later run that waits on the same token is not found', async () => {
        const urls: string[] = []
        const Ask = defineWorkflow('orders.ask', async (run, input: { orderId: number }) => {
            await run.step('send the links', () => {
                urls.push(workflow.resumeUrl(approval(input.orderId), { approved: true }))
                urls.push(workflow.resumeUrl(approval(input.orderId), { approved: false }, { run: null }))
            })
            return run.waitFor(approval(input.orderId))
        })
        const instance = await boot([Ask])
        const first = await instance.app.scope(() => Ask.start({ orderId: 31 }))
        const [link, unbound] = urls
        assert.equal(new URL(link!).searchParams.get('workflow_run'), first.id)
        assert.equal(new URL(unbound!).searchParams.has('workflow_run'), false)
        const changed = new URL(link!)
        changed.searchParams.set('workflow_run', 'another')
        ;(await instance.get(changed.toString())).assertStatus(403)
        ;(await instance.get(link!)).assertStatus(202)
        assert.deepEqual((await find(instance, first.id)).output, { approved: true })

        const second = await instance.app.scope(() => Ask.start({ orderId: 31 }))
        const missing = await instance.get(link!)
        missing.assertStatus(404)
        assert.deepEqual(missing.json(), { resumed: 'not-found' })
        assert.equal((await find(instance, second.id)).status, 'waiting')
        // A URL made without a run keeps resuming whichever run owns the token.
        ;(await instance.get(unbound!)).assertStatus(202)
        assert.deepEqual((await find(instance, second.id)).output, { approved: false })
    })

    test("a URL made in the workflow's own code, outside a step, is bound to its run as well", async () => {
        const urls: string[] = []
        const Ask = defineWorkflow('orders.ask-in-body', async (run, input: { orderId: number }) => {
            urls.push(workflow.resumeUrl(approval(input.orderId), { approved: true }))
            return run.waitFor(approval(input.orderId))
        })
        const instance = await boot([Ask])
        const first = await instance.app.scope(() => Ask.start({ orderId: 34 }))
        assert.ok(urls.length > 0)
        for (const link of urls) assert.equal(new URL(link).searchParams.get('workflow_run'), first.id)
        ;(await instance.get(urls[0]!)).assertStatus(202)
        assert.deepEqual((await find(instance, first.id)).output, { approved: true })
    })

    test('outside a workflow, { run } binds a URL to a run; a run id that is not text is refused', async () => {
        const Scan = defineWorkflow('scan.bound', async (run) => run.waitFor<{ clean: boolean }>('scans.2'))
        const instance = await boot([Approve, Scan])
        const { id } = await instance.app.scope(() => Approve.start({ orderId: 32 }))
        const other = await instance.app.scope(async () => workflow.resumeUrl(approval(32), { approved: true }, { run: 'another' }))
        ;(await instance.get(other)).assertStatus(404)
        assert.equal((await find(instance, id)).status, 'waiting')
        const right = await instance.app.scope(async () => workflow.resumeUrl(approval(32), { approved: true }, { run: id }))
        ;(await instance.get(right)).assertStatus(202)
        assert.deepEqual((await find(instance, id)).output, { approved: true })

        const scan = await instance.app.scope(() => Scan.start())
        const hook = await instance.app.scope(async () => workflow.webhookUrl('scans.2', { run: 'another' }))
        ;(await instance.post(hook, { json: { clean: true } })).assertStatus(404)
        const own = await instance.app.scope(async () => workflow.webhookUrl('scans.2', { run: scan.id, expires: '1 hour' }))
        ;(await instance.post(own, { json: { clean: true } })).assertStatus(202)
        assert.deepEqual((await find(instance, scan.id)).output, { clean: true })

        await instance.app.scope(async () => {
            assert.throws(() => workflow.resumeUrl(approval(32), { approved: true }, { run: '' }), {
                code: 'E_INVALID_WORKFLOW',
                message:
                    'workflow.resumeUrl() takes the id of the run the URL resumes, { run: run.id }, or null for any run that owns the token; it was given "".',
            })
            assert.throws(() => workflow.webhookUrl('scans.2', { run: 7 as never }), {
                message:
                    'workflow.webhookUrl() takes the id of the run the URL resumes, { run: run.id }, or null for any run that owns the token; it was given 7.',
            })
        })
    })

    test('a webhook URL resumes the token with the JSON body POSTed to it; a body that is not JSON is refused', async () => {
        const Scan = defineWorkflow('scan', async (run) => run.waitFor<{ clean: boolean }>('scans.1'))
        const instance = await boot([Scan])
        const { id } = await instance.app.scope(() => Scan.start())
        const hook = await instance.app.scope(async () => workflow.webhookUrl('scans.1'))
        ;(await instance.post(hook, { body: 'not json', headers: { 'content-type': 'application/json' } })).assertStatus(400)
        ;(await instance.post(hook, { json: { clean: true } })).assertStatus(202)
        assert.deepEqual((await find(instance, id)).output, { clean: true })
    })
})

describe('boot', () => {
    test('outside tests, boot warns about workflows whose runs advance on a sync queue connection', async () => {
        const Nap = defineWorkflow('boot.nap', async (run) => run.sleep('1 hour'))
        const logged: string[] = []
        await createTestApp(Application.configure({ basePath }).create(), {
            env: {
                APP_ENV: 'production',
                LOG_CHANNEL: 'capture',
                WORKFLOW_STORE: 'memory',
                QUEUE_CONNECTION: 'sync',
                APP_KEY: `base64:${Buffer.alloc(32, 1).toString('base64')}`,
            },
            register: (app) => {
                app.add(Nap)
                app.log().extend('capture', () => ({ write: (record) => void logged.push(`${record.level}: ${record.message}`) }))
            },
        })
        assert.deepEqual(logged, [
            'warning: The workflows boot.nap, users.onboard run their advances on a sync queue connection, which cannot delay a job: a run pauses at its first sleep, wait with a timeout or step retry until something advances it. Use a queue connection that delays jobs, such as database or redis.',
        ])
    })
})
