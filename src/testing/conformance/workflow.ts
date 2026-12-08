// The workflow store conformance suite: every store, built-in or custom, passes the same tests. Each test makes runs of
// its own, under a workflow name of its own, so the suite can run against a store that already holds runs.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { describe, test } from 'node:test'
import type { Entry, NewRun, Released, RunRecord, WorkflowStore } from '../../workflow/index.ts'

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
        tokens: [],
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
    /** What release did: the wake time it saved, as text, or `lost`. */
    const released = (result: Released) => (result.kind === 'lost' ? 'lost' : (result.wakeAt?.toString() ?? null))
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
                assert.equal(released(await store.release(first.id, lease, { kind: 'completed', output: 'null' }, at(5))), null)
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
                assert.equal(released(await store.release(saved.id, first.lease, { kind: 'completed', output: 'null' }, at(5))), 'lost')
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
                assert.equal(
                    released(await store.release(waiting.id, lease, { kind: 'waiting', wakeAt: at(60) }, at(1))),
                    at(60).toString(),
                )
                let found = (await store.find(waiting.id))!
                assert.equal(found.status, 'waiting')
                assert.ok(found.wakeAt?.equals(at(60)))
                assert.equal(found.finishedAt, null)
                ;({ lease } = await claimed(store, waiting.id))
                assert.equal(released(await store.release(waiting.id, lease, { kind: 'waiting', wakeAt: null }, at(2))), null)
                assert.equal((await store.find(waiting.id))?.wakeAt, null)
                ;({ lease } = await claimed(store, waiting.id))
                assert.equal(
                    released(await store.release(waiting.id, lease, { kind: 'completed', output: '{"answered":true}' }, at(3))),
                    null,
                )
                found = (await store.find(waiting.id))!
                assert.deepEqual([found.status, found.output, found.error, found.wakeAt], ['completed', '{"answered":true}', null, null])
                assert.ok(found.finishedAt?.equals(at(3)))
                assert.deepEqual(await store.claim(waiting.id, 60_000), { kind: 'ended' })
                assert.equal(released(await store.release(waiting.id, lease, { kind: 'failed', error: 'late' }, at(4))), 'lost')

                const failing = newRun(workflow)
                await store.create(failing)
                ;({ lease } = await claimed(store, failing.id))
                assert.equal(
                    released(await store.release(failing.id, lease, { kind: 'failed', error: 'The step "charge" failed.' }, at(5))),
                    null,
                )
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
                assert.equal(released(await store.release(saved.id, lease, { kind: 'completed', output: 'null' }, at(8))), 'lost')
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

        test('create claims tokens: a token an unfinished run owns refuses the create, and is free once that run ends', async () => {
            await run(async () => {
                const store = await factory()
                const workflow = named('claim')
                const token = named('orders.approval')
                const free = named('orders.receipt')
                const first = newRun(workflow, { tokens: [token] })
                assert.deepEqual(await store.create(first), { kind: 'saved' })
                const second = newRun(workflow, { tokens: [free, token] })
                assert.deepEqual(await store.create(second), { kind: 'taken', token, owner: first.id })
                assert.equal(await store.find(second.id), null)
                // The refused run claimed nothing.
                assert.deepEqual(await store.create(newRun(workflow, { tokens: [free] })), { kind: 'saved' })
                const { lease } = await claimed(store, first.id)
                assert.equal(released(await store.release(first.id, lease, { kind: 'completed', output: 'null' }, at(5))), null)
                assert.deepEqual(await store.create(newRun(workflow, { tokens: [token] })), { kind: 'saved' })
            })
        })

        test('of concurrent creates that claim one token, one saves its run', async () => {
            await run(async () => {
                const store = await factory()
                const workflow = named('claim-race')
                const token = named('race')
                const runs = Array.from({ length: 5 }, () => newRun(workflow, { tokens: [token] }))
                const created = await Promise.all(runs.map((one) => store.create(one)))
                const saved = runs.filter((_, index) => created[index]?.kind === 'saved')
                assert.equal(saved.length, 1)
                for (const result of created) {
                    if (result.kind !== 'saved') assert.deepEqual(result, { kind: 'taken', token, owner: saved[0]!.id })
                }
            })
        })

        test('of concurrent runs that wait for one token, one owns it', async () => {
            await run(async () => {
                const store = await factory()
                const workflow = named('wait-race')
                const token = named('race')
                const runs = Array.from({ length: 5 }, () => newRun(workflow))
                const leases: string[] = []
                for (const one of runs) {
                    await store.create(one)
                    leases.push((await claimed(store, one.id)).lease)
                }
                const waited = await Promise.all(runs.map((one, index) => store.wait(one.id, leases[index]!, token, 1)))
                const owner = runs.find((_, index) => waited[index]?.kind === 'waiting')
                assert.ok(owner, 'one run waits for the token')
                for (const result of waited) {
                    if (result.kind !== 'waiting') assert.deepEqual(result, { kind: 'taken', owner: owner.id })
                }
            })
        })

        test('a resume keeps its value for the run that owns the token, in order, and with no owner keeps nothing', async () => {
            await run(async () => {
                const store = await factory()
                const token = named('survey')
                assert.deepEqual(await store.resume(token, '{"score":1}', at(1)), { kind: 'not-found' })
                const owner = newRun(named('resume'), { tokens: [token] })
                await store.create(owner)
                assert.deepEqual(await store.resume(token, '{"score":9}', at(2)), { kind: 'queued', run: owner.id })
                assert.deepEqual(await store.resume(token, '{"score":7}', at(3)), { kind: 'queued', run: owner.id })
                assert.equal(await store.waiting(token), null)
                const { lease } = await claimed(store, owner.id)
                assert.deepEqual(await store.wait(owner.id, lease, token, 1), { kind: 'value', value: '{"score":9}' })
                assert.deepEqual(await store.wait(owner.id, lease, token, 2), { kind: 'value', value: '{"score":7}' })
                // Reading takes nothing away.
                assert.deepEqual(await store.wait(owner.id, lease, token, 1), { kind: 'value', value: '{"score":9}' })
                assert.deepEqual(await store.wait(owner.id, lease, token, 3), { kind: 'waiting' })
                assert.equal(await store.waiting(token), owner.id)
            })
        })

        test('a resume for one run keeps its value only while that run owns the token', async () => {
            await run(async () => {
                const store = await factory()
                const token = named('bound')
                const owner = newRun(named('bound'), { tokens: [token] })
                await store.create(owner)
                assert.deepEqual(await store.resume(token, '"other"', at(1), id()), { kind: 'not-found' })
                assert.deepEqual(await store.resume(token, '"mine"', at(2), owner.id), { kind: 'queued', run: owner.id })
                const { lease } = await claimed(store, owner.id)
                assert.deepEqual(await store.wait(owner.id, lease, token, 1), { kind: 'value', value: '"mine"' })
                assert.deepEqual(await store.wait(owner.id, lease, token, 2), { kind: 'waiting' })
                assert.ok(await store.cancel(owner.id, null, at(3)))
                assert.deepEqual(await store.resume(token, '"late"', at(4), owner.id), { kind: 'not-found' })
            })
        })

        test('wait claims the token and notes the wait; another unfinished run waiting for it finds it taken', async () => {
            await run(async () => {
                const store = await factory()
                const workflow = named('wait')
                const token = named('approval')
                const first = newRun(workflow)
                const second = newRun(workflow)
                await store.create(first)
                await store.create(second)
                const one = await claimed(store, first.id)
                assert.deepEqual(await store.wait(first.id, one.lease, token, 1), { kind: 'waiting' })
                assert.equal(await store.waiting(token), first.id)
                const two = await claimed(store, second.id)
                assert.deepEqual(await store.wait(second.id, two.lease, token, 1), { kind: 'taken', owner: first.id })
                assert.deepEqual(await store.wait(first.id, 'not-the-lease', token, 1), { kind: 'lost' })
                // A resume during the advance finds the wait; a second one, for a wait that has its value, is only kept.
                assert.deepEqual(await store.resume(token, '"yes"', at(2)), { kind: 'due', run: first.id })
                assert.deepEqual(await store.resume(token, '"again"', at(3)), { kind: 'queued', run: first.id })
                // The release finds the value that arrived during the advance: the run is due at once.
                assert.equal(released(await store.release(first.id, one.lease, { kind: 'waiting', wakeAt: null }, at(4))), at(4).toString())
                const found = (await store.find(first.id))!
                assert.equal(found.status, 'waiting')
                assert.ok(found.wakeAt?.equals(at(4)))
                const again = await claimed(store, first.id)
                assert.deepEqual(await store.wait(first.id, again.lease, token, 1), { kind: 'value', value: '"yes"' })
                assert.equal(await store.waiting(token), null)
                // It waits for nothing now, so a release keeps the time it gives.
                assert.equal(
                    released(await store.release(first.id, again.lease, { kind: 'waiting', wakeAt: at(60) }, at(5))),
                    at(60).toString(),
                )
            })
        })

        test('a resume for the value a waiting run waits for makes the run due at once', async () => {
            await run(async () => {
                const store = await factory()
                const token = named('payment')
                const owner = newRun(named('due'))
                await store.create(owner)
                const { lease } = await claimed(store, owner.id)
                assert.deepEqual(await store.wait(owner.id, lease, token, 1), { kind: 'waiting' })
                assert.equal(
                    released(await store.release(owner.id, lease, { kind: 'waiting', wakeAt: at(100) }, at(1))),
                    at(100).toString(),
                )
                assert.deepEqual(await store.resume(token, '{"paid":true}', at(10)), { kind: 'due', run: owner.id })
                assert.ok((await store.find(owner.id))?.wakeAt?.equals(at(10)))
                assert.ok((await store.overdue(at(10))).some((record) => record.id === owner.id))
            })
        })

        test('stopWaiting: a run whose wait timed out no longer waits, and a later value is kept for its next read', async () => {
            await run(async () => {
                const store = await factory()
                const token = named('reply')
                const owner = newRun(named('timeout'))
                await store.create(owner)
                const { lease } = await claimed(store, owner.id)
                assert.deepEqual(await store.wait(owner.id, lease, token, 1), { kind: 'waiting' })
                assert.equal(await store.stopWaiting(owner.id, 'not-the-lease', token), false)
                assert.equal(await store.stopWaiting(owner.id, lease, token), true)
                assert.equal(await store.waiting(token), null)
                assert.deepEqual(await store.resume(token, '"late"', at(2)), { kind: 'queued', run: owner.id })
                assert.equal(released(await store.release(owner.id, lease, { kind: 'waiting', wakeAt: null }, at(3))), null)
                const again = await claimed(store, owner.id)
                assert.deepEqual(await store.wait(owner.id, again.lease, token, 1), { kind: 'value', value: '"late"' })
            })
        })

        test('of concurrent resumes for one token, each value gets a number of its own', async () => {
            await run(async () => {
                const store = await factory()
                const token = named('votes')
                const owner = newRun(named('votes'), { tokens: [token] })
                await store.create(owner)
                await Promise.all(Array.from({ length: 5 }, (_, index) => store.resume(token, String(index), at(1))))
                const { lease } = await claimed(store, owner.id)
                const values: string[] = []
                for (let number = 1; number <= 5; number++) {
                    const waited = await store.wait(owner.id, lease, token, number)
                    assert.equal(waited.kind, 'value')
                    values.push((waited as { value: string }).value)
                }
                assert.deepEqual(values.sort(), ['0', '1', '2', '3', '4'])
                assert.deepEqual(await store.wait(owner.id, lease, token, 6), { kind: 'waiting' })
            })
        })

        test('a run that ends gives up its tokens: a failed run keeps its values for a retry, a cancelled one loses them', async () => {
            await run(async () => {
                const store = await factory()
                const workflow = named('ending')
                const token = named('kept')
                const failing = newRun(workflow, { tokens: [token] })
                await store.create(failing)
                assert.deepEqual(await store.resume(token, '"kept"', at(1)), { kind: 'queued', run: failing.id })
                const { lease } = await claimed(store, failing.id)
                await store.release(failing.id, lease, { kind: 'failed', error: 'x' }, at(2))
                assert.deepEqual(await store.resume(token, '"after"', at(3)), { kind: 'not-found' })
                assert.equal(await store.retry(failing.id, at(4)), true)
                const again = await claimed(store, failing.id)
                assert.deepEqual(await store.wait(failing.id, again.lease, token, 1), { kind: 'value', value: '"kept"' })

                const other = named('lost')
                const cancelled = newRun(workflow, { tokens: [other] })
                await store.create(cancelled)
                await store.resume(other, '"gone"', at(5))
                assert.equal(await store.cancel(cancelled.id, 'stopped', at(6)), true)
                assert.deepEqual(await store.resume(other, '"after"', at(7)), { kind: 'not-found' })
                const next = newRun(workflow, { tokens: [other] })
                assert.deepEqual(await store.create(next), { kind: 'saved' })
                const nextLease = (await claimed(store, next.id)).lease
                assert.deepEqual(await store.wait(next.id, nextLease, other, 1), { kind: 'waiting' })
            })
        })
    })
}
