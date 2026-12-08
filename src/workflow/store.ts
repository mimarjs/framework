// Workflow stores keep runs: each run's input and context, how far it has come, and its journal, the recorded result of
// every step it passed. `database` keeps them in the tables `workflow.createTables()` makes; `memory` keeps them in this
// process, for tests. A provider adds another with `app.workflow().extend()`; it passes the workflow store conformance
// suite.
//
// Leases: one advance at a time holds a run. `claim` takes the lease only when it is free or has run out, and every
// write of the advance (`record`, `setAttributes`, `renew`, `release`) carries its token, so an advance that lost its
// lease (it ran out, or the run was cancelled) writes nothing more. Leases are measured on the real clock, never on the
// application's, so a test that moves the application's clock does not end one.
//
// Tokens: a run owns a token from its start (when the start claims it) or from its first wait for it, until the run
// completes, fails or is cancelled. A resume adds its value to the list the owner keeps for the token, numbered from 1
// in the order the values arrive; with no unfinished owner, the store keeps nothing. A wait reads value 1, an inbox
// reads values 1, 2, 3 and on. Reading takes nothing away, so an advance that crashed after a read reads it again. A
// wait and a resume for one token cannot miss each other: either the resume finds the run waiting for its value, or
// the wait finds the value.
import { randomUUID } from 'node:crypto'

/** How far a run has come. */
export type RunStatus = 'pending' | 'running' | 'waiting' | 'completed' | 'failed' | 'cancelled'

/** The statuses of a run that has ended. */
export const endedStatuses: readonly RunStatus[] = ['completed', 'failed', 'cancelled']

/** What a journal entry records: a step, or a value the run read once and replays, such as `run.now()`. */
export type EntryKind = 'step' | 'sleep' | 'wait' | 'inbox' | 'now' | 'random' | 'uuid' | 'child'

/** A step that is still being tried, that returned, or that failed for good. */
export type EntryStatus = 'pending' | 'completed' | 'failed'

/** A run's searchable labels. */
export type RunAttributes = Readonly<Record<string, string | number | boolean>>

/** A run to save, which `create` receives. */
export interface NewRun {
    /** A ULID. */
    readonly id: string
    /** The workflow's name. */
    readonly name: string
    /** The input, as plain data text. */
    readonly input: string
    /** The context values the run started with, as JSON, which every advance restores. */
    readonly context: string
    /** The queue connection and queue of the run's advances. */
    readonly connection: string
    readonly queue: string
    readonly createdAt: Temporal.Instant
    /** When the run may first advance. */
    readonly wakeAt: Temporal.Instant
    readonly attributes: RunAttributes
    /** A key no other unfinished run may hold, or null. */
    readonly unique: string | null
    /** The tokens the run owns from its start, so that values resumed before it waits for them are kept for it. */
    readonly tokens: readonly string[]
}

/**
 * What `create` did: saved the run; found an unfinished run holding its unique key; or found an unfinished run that
 * owns one of its tokens. Only `saved` saves anything.
 */
export type Created =
    | { readonly kind: 'saved' }
    | { readonly kind: 'existing'; readonly id: string }
    | { readonly kind: 'taken'; readonly token: string; readonly owner: string }

/** A run as a store keeps it, without its journal. */
export interface RunRecord {
    readonly id: string
    readonly name: string
    readonly input: string
    readonly context: string
    readonly connection: string
    readonly queue: string
    readonly status: RunStatus
    /** What the workflow returned, as plain data text, once it has completed. */
    readonly output: string | null
    /** The error the run failed with, or the reason it was cancelled. */
    readonly error: string | null
    /** When the run next has something to do; null when it has ended or only a resume moves it on. */
    readonly wakeAt: Temporal.Instant | null
    /** How many times the run has been started, from 1: `retry` adds one. */
    readonly attempt: number
    readonly createdAt: Temporal.Instant
    readonly finishedAt: Temporal.Instant | null
    readonly attributes: RunAttributes
}

/** One entry of a run's journal. Its kind and name are unique within the run. */
export interface Entry {
    readonly kind: EntryKind
    readonly name: string
    readonly status: EntryStatus
    /** Attempts so far. */
    readonly tries: number
    /** The result, as plain data text, once completed. */
    readonly output: string | null
    /** The last attempt's error. */
    readonly error: string | null
    /** When a pending step is tried again. */
    readonly wakeAt: Temporal.Instant | null
    readonly startedAt: Temporal.Instant
    readonly finishedAt: Temporal.Instant | null
}

/** What `claim` found. */
export type Claim =
    /** The caller holds the run's lease; the run is now `running`. Entries come in the order the run first reached them. */
    | { readonly kind: 'claimed'; readonly run: RunRecord; readonly entries: readonly Entry[]; readonly lease: string }
    /** Another advance holds the lease. */
    | { readonly kind: 'held' }
    /** No run has the id, or it has ended. */
    | { readonly kind: 'ended' }

/** How an advance ended, which `release` saves. */
export type Outcome =
    /** The run waits: to try a step again, for a time, or (with a null wake time) for a resume. */
    | { readonly kind: 'waiting'; readonly wakeAt: Temporal.Instant | null }
    | { readonly kind: 'completed'; readonly output: string }
    | { readonly kind: 'failed'; readonly error: string }

/** What `release` did: saved the outcome, with the run's wake time, or found the lease lost and saved nothing. */
export type Released = { readonly kind: 'released'; readonly wakeAt: Temporal.Instant | null } | { readonly kind: 'lost' }

/** What `wait` found. */
export type Waited =
    /** The value has arrived, as plain data text. */
    | { readonly kind: 'value'; readonly value: string }
    /** The run owns the token and waits for the value. */
    | { readonly kind: 'waiting' }
    /** Another unfinished run owns the token. */
    | { readonly kind: 'taken'; readonly owner: string }
    /** The run is not `running` under the lease; nothing changed. */
    | { readonly kind: 'lost' }

/** What `resume` did with a value. */
export type Delivery =
    /** No unfinished run owns the token: the value was not kept. */
    | { readonly kind: 'not-found' }
    /** The run that owns the token keeps the value for a later read. */
    | { readonly kind: 'queued'; readonly run: string }
    /** The run that owns the token waits for this value, so it is due to advance. */
    | { readonly kind: 'due'; readonly run: string }

/** Which runs `list` gives. */
export interface RunFilter {
    readonly status?: RunStatus
    readonly name?: string
    /** Runs with every one of these attributes. */
    readonly attributes?: RunAttributes
    /** At most this many; default 100. */
    readonly limit?: number
}

/** Where workflow runs are kept. */
export interface WorkflowStore {
    /**
     * Saves a new run as `pending`, owning its tokens. When `unique` is set and an unfinished run holds that key, saves
     * nothing and gives that run's id; when an unfinished run owns one of the tokens, saves nothing and gives the token
     * and its owner. Of two calls with one key, or with one token, only one saves its run.
     */
    create(run: NewRun): Promise<Created>
    /**
     * Takes the run's lease for `lease` milliseconds, if it is free or has run out, marks the run `running`, and gives it
     * with its journal and a new lease token. Of two calls for one run, only one gets it. A run that has ended is
     * `ended`, whatever its lease.
     */
    claim(id: string, lease: number): Promise<Claim>
    /**
     * Saves an entry, in place of the run's entry of the same kind and name. False, and nothing saved, when the run is not
     * `running` under `lease`.
     */
    record(id: string, lease: string, entry: Entry): Promise<boolean>
    /**
     * Claims the token for the run, unless another unfinished run owns it, notes that the run waits for the token's value
     * numbered `number`, and gives that value if it has arrived. A run that gets its value no longer waits for the token,
     * but still owns it; a later `wait` for the same token replaces the number it waits for.
     */
    wait(id: string, lease: string, token: string, number: number): Promise<Waited>
    /**
     * Notes that the run no longer waits for the token, because its wait timed out; the run still owns it. False when
     * the run is not `running` under `lease`.
     */
    stopWaiting(id: string, lease: string, token: string): Promise<boolean>
    /**
     * Adds a value, as plain data text, to the end of the list the token's owner keeps for it. `due` when the owner
     * waits for this value: a run that is `waiting` is then due at `now`. Of two calls for one token, each value gets a
     * number of its own. With `run`, the value is added only when that run owns the token; otherwise `not-found`.
     */
    resume(token: string, value: string, now: Temporal.Instant, run?: string): Promise<Delivery>
    /** The id of the unfinished run that owns the token and waits for a value of it now, or null. */
    waiting(token: string): Promise<string | null>
    /** Replaces the run's attributes. False, and nothing saved, when the run is not `running` under `lease`. */
    setAttributes(id: string, lease: string, attributes: RunAttributes): Promise<boolean>
    /** Extends the lease to `lease` milliseconds from now. False when the run is not `running` under `lease`. */
    renew(id: string, lease: string, duration: number): Promise<boolean>
    /**
     * Saves how an advance ended, at `now`, and gives up the lease. A run that waits while a value it waits for has
     * arrived (a resume came during the advance) is due at `now`; the wake time saved is given back. A run that ends
     * gives up its unique key and its tokens; one that completes loses its values, one that fails keeps them for a
     * retry. Lost, and nothing saved, when the run is not `running` under `lease`.
     */
    release(id: string, lease: string, outcome: Outcome, now: Temporal.Instant): Promise<Released>
    find(id: string): Promise<RunRecord | null>
    /** The run's journal, in the order the run first reached each entry. */
    entries(id: string): Promise<readonly Entry[]>
    /** The runs `filter` selects, newest first. */
    list(filter?: RunFilter): Promise<readonly RunRecord[]>
    /**
     * Marks an unfinished run `cancelled` at `now` with the reason, ends its lease, and gives up its unique key, its
     * tokens and its values. False when the run does not exist or has ended.
     */
    cancel(id: string, reason: string | null, now: Temporal.Instant): Promise<boolean>
    /**
     * Makes a failed run `pending` again, due at `now`, without its error and without its failed entries, so it goes on
     * from the step that failed. Its attempt goes up by one. False when the run has not failed.
     */
    retry(id: string, now: Temporal.Instant): Promise<boolean>
    /**
     * The runs that should have advanced by `now` and have not: pending and waiting runs whose wake time has passed, and
     * running runs whose lease has run out.
     */
    overdue(now: Temporal.Instant): Promise<readonly RunRecord[]>
    /** Deletes the runs that ended before `before`, with their journals and values; gives how many. */
    prune(before: Temporal.Instant): Promise<number>
}

/** Builds a workflow store: `app.workflow().extend('dynamo', (context) => new DynamoWorkflowStore(…))`. */
export type WorkflowStoreFactory = (context: { readonly name: string }) => WorkflowStore

/** Whether a run matches a filter's status, name and attributes. */
export function matchesFilter(run: RunRecord, filter: RunFilter): boolean {
    return (
        (filter.status === undefined || run.status === filter.status) &&
        (filter.name === undefined || run.name === filter.name) &&
        Object.entries(filter.attributes ?? {}).every(([key, value]) => run.attributes[key] === value)
    )
}

/** The real time, in epoch milliseconds, which leases are measured on. */
export function leaseClock(): number {
    return Temporal.Now.instant().epochMilliseconds
}

interface StoredRun {
    record: RunRecord
    unique: string | null
    lease: string | null
    leasedUntil: number | null
    entries: Map<string, Entry>
}

const entryKey = (kind: EntryKind, name: string) => `${kind}\u0000${name}`
const valuesKey = (run: string, token: string) => `${run}\u0000${token}`

/** Keeps runs in this process: lost when it stops. For tests, and applications without a database. */
export class MemoryWorkflowStore implements WorkflowStore {
    readonly #runs = new Map<string, StoredRun>()
    /** The unfinished run that owns each token, with the number of the value it waits for now. */
    readonly #owners = new Map<string, { run: string; waitingFor: number | null }>()
    /** The values each run keeps for each of its tokens, in the order they arrived. */
    readonly #values = new Map<string, string[]>()

    async create(run: NewRun): Promise<Created> {
        if (run.unique !== null) {
            for (const stored of this.#runs.values()) {
                if (stored.unique === run.unique) return { kind: 'existing', id: stored.record.id }
            }
        }
        for (const token of run.tokens) {
            const owner = this.#owners.get(token)
            if (owner !== undefined && owner.run !== run.id) return { kind: 'taken', token, owner: owner.run }
        }
        for (const token of run.tokens) this.#owners.set(token, { run: run.id, waitingFor: null })
        this.#runs.set(run.id, {
            record: {
                id: run.id,
                name: run.name,
                input: run.input,
                context: run.context,
                connection: run.connection,
                queue: run.queue,
                status: 'pending',
                output: null,
                error: null,
                wakeAt: run.wakeAt,
                attempt: 1,
                createdAt: run.createdAt,
                finishedAt: null,
                attributes: { ...run.attributes },
            },
            unique: run.unique,
            lease: null,
            leasedUntil: null,
            entries: new Map(),
        })
        return { kind: 'saved' }
    }

    async claim(id: string, lease: number): Promise<Claim> {
        const stored = this.#runs.get(id)
        if (stored === undefined || endedStatuses.includes(stored.record.status)) return { kind: 'ended' }
        const now = leaseClock()
        if (stored.lease !== null && stored.leasedUntil !== null && stored.leasedUntil > now) return { kind: 'held' }
        const token = randomUUID()
        stored.lease = token
        stored.leasedUntil = now + lease
        stored.record = { ...stored.record, status: 'running' }
        return { kind: 'claimed', run: this.#copy(stored.record), entries: [...stored.entries.values()], lease: token }
    }

    #held(id: string, lease: string): StoredRun | null {
        const stored = this.#runs.get(id)
        return stored !== undefined && stored.record.status === 'running' && stored.lease === lease ? stored : null
    }

    async record(id: string, lease: string, entry: Entry): Promise<boolean> {
        const stored = this.#held(id, lease)
        if (stored === null) return false
        const key = entryKey(entry.kind, entry.name)
        // In place: the entry keeps the position it was first reached at.
        stored.entries.set(key, { ...entry })
        return true
    }

    async wait(id: string, lease: string, token: string, number: number): Promise<Waited> {
        if (this.#held(id, lease) === null) return { kind: 'lost' }
        const owner = this.#owners.get(token)
        if (owner !== undefined && owner.run !== id) return { kind: 'taken', owner: owner.run }
        const value = this.#values.get(valuesKey(id, token))?.[number - 1]
        this.#owners.set(token, { run: id, waitingFor: value === undefined ? number : null })
        return value === undefined ? { kind: 'waiting' } : { kind: 'value', value }
    }

    async stopWaiting(id: string, lease: string, token: string): Promise<boolean> {
        if (this.#held(id, lease) === null) return false
        const owner = this.#owners.get(token)
        if (owner?.run === id) owner.waitingFor = null
        return true
    }

    async resume(token: string, value: string, now: Temporal.Instant, run?: string): Promise<Delivery> {
        const owner = this.#owners.get(token)
        if (owner === undefined || (run !== undefined && owner.run !== run)) return { kind: 'not-found' }
        const key = valuesKey(owner.run, token)
        const values = this.#values.get(key) ?? []
        values.push(value)
        this.#values.set(key, values)
        // Due for exactly the value it waits for: a second resume for a wait that has its value is only kept.
        if (owner.waitingFor !== values.length) return { kind: 'queued', run: owner.run }
        const stored = this.#runs.get(owner.run)
        if (stored !== undefined && stored.record.status === 'waiting') {
            const wakeAt = stored.record.wakeAt
            if (wakeAt === null || Temporal.Instant.compare(wakeAt, now) > 0) stored.record = { ...stored.record, wakeAt: now }
        }
        return { kind: 'due', run: owner.run }
    }

    async waiting(token: string): Promise<string | null> {
        const owner = this.#owners.get(token)
        return owner !== undefined && owner.waitingFor !== null ? owner.run : null
    }

    /** Whether a value the run waits for has arrived. */
    #answered(id: string): boolean {
        for (const [token, owner] of this.#owners) {
            if (owner.run !== id || owner.waitingFor === null) continue
            if ((this.#values.get(valuesKey(id, token))?.length ?? 0) >= owner.waitingFor) return true
        }
        return false
    }

    /** Gives up the run's tokens, and its values unless it may be retried. */
    #finish(id: string, keepValues: boolean): void {
        for (const [token, owner] of this.#owners) if (owner.run === id) this.#owners.delete(token)
        if (keepValues) return
        this.#forgetValues(id)
    }

    #forgetValues(id: string): void {
        const prefix = valuesKey(id, '')
        for (const key of this.#values.keys()) if (key.startsWith(prefix)) this.#values.delete(key)
    }

    async setAttributes(id: string, lease: string, attributes: RunAttributes): Promise<boolean> {
        const stored = this.#held(id, lease)
        if (stored === null) return false
        stored.record = { ...stored.record, attributes: { ...attributes } }
        return true
    }

    async renew(id: string, lease: string, duration: number): Promise<boolean> {
        const stored = this.#held(id, lease)
        if (stored === null) return false
        stored.leasedUntil = leaseClock() + duration
        return true
    }

    async release(id: string, lease: string, outcome: Outcome, now: Temporal.Instant): Promise<Released> {
        const stored = this.#held(id, lease)
        if (stored === null) return { kind: 'lost' }
        stored.lease = null
        stored.leasedUntil = null
        if (outcome.kind === 'waiting') {
            let wakeAt = outcome.wakeAt
            if (this.#answered(id) && (wakeAt === null || Temporal.Instant.compare(wakeAt, now) > 0)) wakeAt = now
            stored.record = { ...stored.record, status: 'waiting', wakeAt }
            return { kind: 'released', wakeAt }
        }
        stored.unique = null
        stored.record = {
            ...stored.record,
            status: outcome.kind,
            output: outcome.kind === 'completed' ? outcome.output : null,
            error: outcome.kind === 'failed' ? outcome.error : null,
            wakeAt: null,
            finishedAt: now,
        }
        this.#finish(id, outcome.kind === 'failed')
        return { kind: 'released', wakeAt: null }
    }

    async find(id: string): Promise<RunRecord | null> {
        const stored = this.#runs.get(id)
        return stored === undefined ? null : this.#copy(stored.record)
    }

    async entries(id: string): Promise<readonly Entry[]> {
        return [...(this.#runs.get(id)?.entries.values() ?? [])]
    }

    async list(filter: RunFilter = {}): Promise<readonly RunRecord[]> {
        return [...this.#runs.values()]
            .map((stored) => stored.record)
            .filter((record) => matchesFilter(record, filter))
            .sort(
                (left, right) =>
                    Temporal.Instant.compare(right.createdAt, left.createdAt) || (left.id < right.id ? 1 : left.id > right.id ? -1 : 0),
            )
            .slice(0, filter.limit ?? 100)
            .map((record) => this.#copy(record))
    }

    async cancel(id: string, reason: string | null, now: Temporal.Instant): Promise<boolean> {
        const stored = this.#runs.get(id)
        if (stored === undefined || endedStatuses.includes(stored.record.status)) return false
        stored.lease = null
        stored.leasedUntil = null
        stored.unique = null
        stored.record = { ...stored.record, status: 'cancelled', error: reason, wakeAt: null, finishedAt: now }
        this.#finish(id, false)
        return true
    }

    async retry(id: string, now: Temporal.Instant): Promise<boolean> {
        const stored = this.#runs.get(id)
        if (stored === undefined || stored.record.status !== 'failed') return false
        for (const [key, entry] of stored.entries) if (entry.status === 'failed') stored.entries.delete(key)
        stored.record = {
            ...stored.record,
            status: 'pending',
            error: null,
            wakeAt: now,
            finishedAt: null,
            attempt: stored.record.attempt + 1,
        }
        return true
    }

    async overdue(now: Temporal.Instant): Promise<readonly RunRecord[]> {
        const real = leaseClock()
        return [...this.#runs.values()]
            .filter(({ record, leasedUntil }) =>
                record.status === 'running'
                    ? leasedUntil === null || leasedUntil <= real
                    : (record.status === 'pending' || record.status === 'waiting') &&
                      record.wakeAt !== null &&
                      Temporal.Instant.compare(record.wakeAt, now) <= 0,
            )
            .map(({ record }) => this.#copy(record))
    }

    async prune(before: Temporal.Instant): Promise<number> {
        let removed = 0
        for (const [id, { record }] of this.#runs) {
            if (record.finishedAt !== null && Temporal.Instant.compare(record.finishedAt, before) < 0) {
                this.#runs.delete(id)
                this.#forgetValues(id)
                removed += 1
            }
        }
        return removed
    }

    #copy(record: RunRecord): RunRecord {
        return { ...record, attributes: { ...record.attributes } }
    }
}
