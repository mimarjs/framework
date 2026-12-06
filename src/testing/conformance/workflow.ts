// The workflow store conformance suite: every store, built-in or custom, passes the same tests. Each test makes runs of
// its own, under a workflow name of its own, so the suite can run against a store that already holds runs.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { describe, test } from 'node:test'
import type { Entry, NewRun, RunRecord, WorkflowStore } from '../../workflow/index.ts'

export interface WorkflowConformanceOptions {
    /** Runs each test's work where the store can reach what it needs, such as inside an application's scope. */
    scope?: <T>(work: () => Promise<T>) => Promise<T>
}

/** Runs the workflow store conformance suite: `testWorkflowStore('dynamo', () => new DynamoWorkflowStore(…))`. */
export function testWorkflowStore(
    name: string,
    factory: () => WorkflowStore | Promise<WorkflowStore>,
    options: WorkflowConformanceOptions = {},
): void {
    const run = options.scope ?? (<T>(work: () => Promise<T>) => work())
    const start = Temporal.Instant.from('2026-12-07T10:00:00Z')
    const at = (seconds: number) => start.add({ seconds })
    const id = () => randomUUID().replaceAll('-', '').slice(0, 26).toUpperCase()
    const named = (base: string) => `${base}-${randomUUID().slice(0, 8)}`
    const newRun = (workflow: string, changes: Partial<NewRun> = {}): NewRun => ({
        id: id(),
        name: workflow,
        input: '{"userId":42}',
        context: '{"values":{},"hidden":null}',
        connection: 'database',
        queue: 'workflows',
        createdAt: start,
        wakeAt: start,
        attributes: {},
        unique: null,
        ...changes,
    })
    const entry = (name: string, changes: Partial<Entry> = {}): Entry => ({
        kind: 'step',
        name,
        status: 'completed',
        tries: 1,
        output: '"done"',
        error: null,
        wakeAt: null,
        startedAt: at(1),
        finishedAt: at(2),
        ...changes,
    })
    const claimed = async (store: WorkflowStore, runId: string, lease = 60_000) => {
        const claim = await store.claim(runId, lease)
        assert.equal(claim.kind, 'claimed', `the run ${runId} could be claimed`)
        return claim as Extract<typeof claim, { kind: 'claimed' }>
    }

    describe(`workflow store: ${name}`, () => {
        test('create saves a pending run, and find gives it back as it went in', async () => {
            await run(async () => {
                const store = await factory()
                const saved = newRun(named('create'), { attributes: { plan: 'pro', seats: 5, trial: true }, wakeAt: at(30) })
                assert.deepEqual(await store.create(saved), { kind: 'saved' })
                const found = await store.find(saved.id)
                assert.ok(found)
                assert.deepEqual(
                    { ...found, createdAt: found.createdAt.toString(), wakeAt: found.wakeAt?.toString() },
                    {
                        id: saved.id,
                        name: saved.name,
                        input: saved.input,
                        context: saved.context,
                        connection: 'database',
                        queue: 'workflows',
                        status: 'pending',
                        output: null,
                        error: null,
                        wakeAt: at(30).toString(),
                        attempt: 1,
                        createdAt: start.toString(),
                        finishedAt: null,
                        attributes: { plan: 'pro', seats: 5, trial: true },
                    },
                )
                assert.deepEqual(await store.entries(saved.id), [])
                assert.equal(await store.find(id()), null)
            })
        })

        test('a unique key is held by one unfinished run, and given up when it ends', async () => {
            await run(async () => {
                const store = await factory()
                const workflow = named('unique')
                const key = named('orders')
                const first = newRun(workflow, { unique: key })
                assert.deepEqual(await store.create(first), { kind: 'saved' })
                assert.deepEqual(await store.create(newRun(workflow, { unique: key })), { kind: 'existing', id: first.id })
                const { lease } = await claimed(store, first.id)
                assert.equal(await store.release(first.id, lease, { kind: 'completed', output: 'null' }, at(5)), true)
                const second = newRun(workflow, { unique: key })
                assert.deepEqual(await store.create(second), { kind: 'saved' })
                assert.equal(await store.cancel(second.id, null, at(6)), true)
                assert.deepEqual(await store.create(newRun(workflow, { unique: key })), { kind: 'saved' })
            })
        })

        test('of concurrent creates with one unique key, one saves its run', async () => {
            await run(async () => {
                const store = await factory()
                const workflow = named('unique-race')
                const key = named('orders')
                const runs = Array.from({ length: 6 }, () => newRun(workflow, { unique: key }))
                const results = await Promise.all(runs.map((one) => store.create(one)))
                const saved = results.filter((result) => result.kind === 'saved')
                assert.equal(saved.length, 1)
                const winner = runs[results.findIndex((result) => result.kind === 'saved')]!
                for (const result of results) if (result.kind === 'existing') assert.equal(result.id, winner.id)
            })
        })

        test('claim takes a free lease, marks the run running and gives its journal; a held lease is not taken', async () => {
            await run(async () => {
                const store = await factory()
                const saved = newRun(named('claim'))
                await store.create(saved)
                const first = await claimed(store, saved.id)
                assert.equal(first.run.status, 'running')
                assert.deepEqual(first.entries, [])
                assert.deepEqual(await store.claim(saved.id, 60_000), { kind: 'held' })
                assert.equal((await store.find(saved.id))?.status, 'running')
                assert.deepEqual(await store.claim(id(), 60_000), { kind: 'ended' })
            })
        })

        test('a lease that has run out is taken over, and the old lease writes nothing more', async () => {
            await run(async () => {
                const store = await factory()
                const saved = newRun(named('expired'))
                await store.create(saved)
                const first = await claimed(store, saved.id, 50)
                await delay(120)
                const second = await claimed(store, saved.id)
                assert.notEqual(second.lease, first.lease)
                assert.equal(await store.record(saved.id, first.lease, entry('late')), false)
                assert.equal(await store.renew(saved.id, first.lease, 60_000), false)
                assert.equal(await store.release(saved.id, first.lease, { kind: 'completed', output: 'null' }, at(5)), false)
                assert.equal(await store.record(saved.id, second.lease, entry('on time')), true)
                assert.deepEqual(
                    (await store.entries(saved.id)).map((one) => one.name),
                    ['on time'],
                )
            })
        })

        test('of concurrent claims of one run, one gets it', async () => {
            await run(async () => {
                const store = await factory()
                const saved = newRun(named('claim-race'))
                await store.create(saved)
                const claims = await Promise.all(Array.from({ length: 6 }, () => store.claim(saved.id, 60_000)))
                assert.equal(claims.filter((claim) => claim.kind === 'claimed').length, 1)
                assert.equal(claims.filter((claim) => claim.kind === 'held').length, 5)
            })
        })

        test('record saves entries in place, in the order the run first reached them, under the lease only', async () => {
            await run(async () => {
                const store = await factory()
                const saved = newRun(named('record'))
                await store.create(saved)
                const { lease } = await claimed(store, saved.id)
                const pending = entry('charge', { status: 'pending', output: null, error: 'declined', wakeAt: at(10), finishedAt: null })
                assert.equal(await store.record(saved.id, lease, pending), true)
                assert.equal(await store.record(saved.id, lease, entry('ship')), true)
                assert.equal(await store.record(saved.id, lease, entry('now 1', { kind: 'now', output: '"2026-12-07T10:00:00Z"' })), true)
                assert.equal(await store.record(saved.id, lease, entry('charge', { tries: 2, output: '{"ok":true}' })), true)
                assert.equal(await store.record(saved.id, 'not-the-lease', entry('stray')), false)
                const entries = await store.entries(saved.id)
                assert.deepEqual(
                    entries.map((one) => [one.kind, one.name, one.status, one.tries, one.output, one.error]),
                    [
                        ['step', 'charge', 'completed', 2, '{"ok":true}', null],
                        ['step', 'ship', 'completed', 1, '"done"', null],
                        ['now', 'now 1', 'completed', 1, '"2026-12-07T10:00:00Z"', null],
                    ],
                )
                assert.ok(entries[0]!.startedAt.equals(at(1)))
                assert.ok(entries[0]!.finishedAt?.equals(at(2)))
                assert.deepEqual(await store.claim(saved.id, 60_000), { kind: 'held' })
            })
        })

        test('a pending entry keeps its wake time and error', async () => {
            await run(async () => {
                const store = await factory()
                const saved = newRun(named('pending-entry'))
                await store.create(saved)
                const { lease } = await claimed(store, saved.id)
                await store.record(
                    saved.id,
                    lease,
                    entry('charge', { status: 'pending', output: null, error: 'down', wakeAt: at(70), finishedAt: null }),
                )
                const [stored] = await store.entries(saved.id)
                assert.equal(stored?.status, 'pending')
                assert.equal(stored?.error, 'down')
                assert.ok(stored?.wakeAt?.equals(at(70)))
                assert.equal(stored?.finishedAt, null)
            })
        })

        test('setAttributes replaces the attributes under the lease only', async () => {
            await run(async () => {
                const store = await factory()
                const saved = newRun(named('attributes'), { attributes: { plan: 'free', region: 'eu' } })
                await store.create(saved)
                const { lease } = await claimed(store, saved.id)
                assert.equal(await store.setAttributes(saved.id, lease, { plan: 'pro', seats: 3 }), true)
                assert.equal(await store.setAttributes(saved.id, 'not-the-lease', { plan: 'stolen' }), false)
                assert.deepEqual((await store.find(saved.id))?.attributes, { plan: 'pro', seats: 3 })
            })
        })

        test('renew keeps the lease held past its first end', async () => {
            await run(async () => {
                const store = await factory()
                const saved = newRun(named('renew'))
                await store.create(saved)
                const { lease } = await claimed(store, saved.id, 80)
                assert.equal(await store.renew(saved.id, lease, 60_000), true)
                await delay(150)
                assert.deepEqual(await store.claim(saved.id, 60_000), { kind: 'held' })
            })
        })

        test('release saves how the advance ended and frees the lease', async () => {
            await run(async () => {
                const store = await factory()
                const workflow = named('release')
                const waiting = newRun(workflow)
                await store.create(waiting)
                let { lease } = await claimed(store, waiting.id)
                assert.equal(await store.release(waiting.id, lease, { kind: 'waiting', wakeAt: at(60) }, at(1)), true)
                let found = (await store.find(waiting.id))!
                assert.equal(found.status, 'waiting')
                assert.ok(found.wakeAt?.equals(at(60)))
                assert.equal(found.finishedAt, null)
                ;({ lease } = await claimed(store, waiting.id))
                assert.equal(await store.release(waiting.id, lease, { kind: 'waiting', wakeAt: null }, at(2)), true)
                assert.equal((await store.find(waiting.id))?.wakeAt, null)
                ;({ lease } = await claimed(store, waiting.id))
                assert.equal(await store.release(waiting.id, lease, { kind: 'completed', output: '{"answered":true}' }, at(3)), true)
                found = (await store.find(waiting.id))!
                assert.deepEqual([found.status, found.output, found.error, found.wakeAt], ['completed', '{"answered":true}', null, null])
                assert.ok(found.finishedAt?.equals(at(3)))
                assert.deepEqual(await store.claim(waiting.id, 60_000), { kind: 'ended' })
                assert.equal(await store.release(waiting.id, lease, { kind: 'failed', error: 'late' }, at(4)), false)

                const failing = newRun(workflow)
                await store.create(failing)
                ;({ lease } = await claimed(store, failing.id))
                assert.equal(await store.release(failing.id, lease, { kind: 'failed', error: 'The step "charge" failed.' }, at(5)), true)
                found = (await store.find(failing.id))!
                assert.deepEqual([found.status, found.output, found.error], ['failed', null, 'The step "charge" failed.'])
                assert.ok(found.finishedAt?.equals(at(5)))
            })
        })

        test('list gives runs newest first, by status, name and attributes, up to a limit', async () => {
            await run(async () => {
                const store = await factory()
                const workflow = named('list')
                const runs: RunRecord[] = []
                for (const [index, attributes] of [{ plan: 'pro' }, { plan: 'free' }, { plan: 'pro', seats: 2 }].entries()) {
                    const saved = newRun(workflow, { createdAt: at(index), attributes })
                    await store.create(saved)
                    runs.push((await store.find(saved.id))!)
                }
                const { lease } = await claimed(store, runs[0]!.id)
                await store.release(runs[0]!.id, lease, { kind: 'completed', output: 'null' }, at(9))
                const ids = (records: readonly RunRecord[]) => records.map((record) => record.id)
                assert.deepEqual(ids(await store.list({ name: workflow })), [runs[2]!.id, runs[1]!.id, runs[0]!.id])
                assert.deepEqual(ids(await store.list({ name: workflow, status: 'pending' })), [runs[2]!.id, runs[1]!.id])
                assert.deepEqual(ids(await store.list({ name: workflow, attributes: { plan: 'pro' } })), [runs[2]!.id, runs[0]!.id])
                assert.deepEqual(ids(await store.list({ name: workflow, attributes: { plan: 'pro', seats: 2 } })), [runs[2]!.id])
                assert.deepEqual(ids(await store.list({ name: workflow, attributes: { seats: '2' } })), [])
                assert.deepEqual(ids(await store.list({ name: workflow, limit: 1 })), [runs[2]!.id])
                assert.deepEqual((await store.list({ name: workflow, attributes: { plan: 'pro', seats: 2 } }))[0]?.attributes, {
                    plan: 'pro',
                    seats: 2,
                })
            })
        })

        test('cancel ends an unfinished run with its reason, and its lease writes nothing more', async () => {
            await run(async () => {
                const store = await factory()
                const saved = newRun(named('cancel'))
                await store.create(saved)
                const { lease } = await claimed(store, saved.id)
                assert.equal(await store.cancel(saved.id, 'The order was withdrawn.', at(7)), true)
                const found = (await store.find(saved.id))!
                assert.deepEqual([found.status, found.error, found.wakeAt], ['cancelled', 'The order was withdrawn.', null])
                assert.ok(found.finishedAt?.equals(at(7)))
                assert.equal(await store.record(saved.id, lease, entry('late')), false)
                assert.equal(await store.release(saved.id, lease, { kind: 'completed', output: 'null' }, at(8)), false)
                assert.equal(await store.cancel(saved.id, null, at(9)), false)
                assert.equal(await store.cancel(id(), null, at(9)), false)
            })
        })

        test('retry makes a failed run pending again without its failed entries, one attempt further', async () => {
            await run(async () => {
                const store = await factory()
                const saved = newRun(named('retry'))
                await store.create(saved)
                assert.equal(await store.retry(saved.id, at(1)), false)
                const { lease } = await claimed(store, saved.id)
                await store.record(saved.id, lease, entry('reserve'))
                await store.record(saved.id, lease, entry('charge', { status: 'failed', output: null, error: 'declined' }))
                await store.release(saved.id, lease, { kind: 'failed', error: 'The step "charge" failed.' }, at(3))
                assert.equal(await store.retry(saved.id, at(20)), true)
                const found = (await store.find(saved.id))!
                assert.deepEqual([found.status, found.error, found.finishedAt, found.attempt], ['pending', null, null, 2])
                assert.ok(found.wakeAt?.equals(at(20)))
                assert.deepEqual(
                    (await store.entries(saved.id)).map((one) => one.name),
                    ['reserve'],
                )
                assert.equal(await store.retry(saved.id, at(21)), false)
            })
        })

        test('overdue gives due pending and waiting runs and running runs whose lease ran out', async () => {
            await run(async () => {
                const store = await factory()
                const workflow = named('overdue')
                const due = newRun(workflow, { wakeAt: at(10) })
                const later = newRun(workflow, { wakeAt: at(100) })
                const waiting = newRun(workflow)
                const lapsed = newRun(workflow)
                const held = newRun(workflow)
                const ended = newRun(workflow)
                for (const one of [due, later, waiting, lapsed, held, ended]) await store.create(one)
                const waitingLease = (await claimed(store, waiting.id)).lease
                await store.release(waiting.id, waitingLease, { kind: 'waiting', wakeAt: at(20) }, at(1))
                await claimed(store, lapsed.id, 50)
                await claimed(store, held.id)
                const endedLease = (await claimed(store, ended.id)).lease
                await store.release(ended.id, endedLease, { kind: 'completed', output: 'null' }, at(1))
                await delay(120)
                const ours = new Set([due.id, later.id, waiting.id, lapsed.id, held.id, ended.id])
                const overdue = (await store.overdue(at(50))).filter((record) => ours.has(record.id)).map((record) => record.id)
                assert.deepEqual(new Set(overdue), new Set([due.id, waiting.id, lapsed.id]))
            })
        })

        test('prune deletes the runs that ended before a time, with their journals', async () => {
            await run(async () => {
                const store = await factory()
                const workflow = named('prune')
                const old = newRun(workflow)
                const recent = newRun(workflow)
                const unfinished = newRun(workflow)
                for (const one of [old, recent, unfinished]) await store.create(one)
                const oldLease = (await claimed(store, old.id)).lease
                await store.record(old.id, oldLease, entry('step'))
                await store.release(old.id, oldLease, { kind: 'completed', output: 'null' }, at(10))
                const recentLease = (await claimed(store, recent.id)).lease
                await store.release(recent.id, recentLease, { kind: 'failed', error: 'x' }, at(100))
                assert.ok((await store.prune(at(50))) >= 1)
                assert.equal(await store.find(old.id), null)
                assert.deepEqual(await store.entries(old.id), [])
                assert.ok(await store.find(recent.id))
                assert.ok(await store.find(unfinished.id))
            })
        })
    })
}
