// Workflow stores keep runs: each run's input and context, how far it has come, and its journal, the recorded result of
// every step it passed. `database` keeps them in the tables `workflow.createTables()` makes; `memory` keeps them in this
// process, for tests. A provider adds another with `app.workflow().extend()`; it passes the workflow store conformance
// suite.
//
// Leases: one advance at a time holds a run. `claim` takes the lease only when it is free or has run out, and every
// write of the advance (`record`, `setAttributes`, `renew`, `release`) carries its token, so an advance that lost its
// lease (it ran out, or the run was cancelled) writes nothing more. Leases are measured on the real clock, never on the
// application's, so a test that moves the application's clock does not end one.
import { randomUUID } from 'node:crypto'

/** How far a run has come. */
export type RunStatus = 'pending' | 'running' | 'waiting' | 'completed' | 'failed' | 'cancelled'

/** The statuses of a run that has ended. */
export const endedStatuses: readonly RunStatus[] = ['completed', 'failed', 'cancelled']

/** What a journal entry records: a step, or a value the run read once and replays, such as `run.now()`. */
export type EntryKind = 'step' | 'sleep' | 'wait' | 'now' | 'random' | 'uuid' | 'child'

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
}

/** What `create` did: saved the run, or found an unfinished run holding its unique key (and saved nothing). */
export type Created = { readonly kind: 'saved' } | { readonly kind: 'existing'; readonly id: string }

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
     * Saves a new run as `pending`. When `unique` is set and an unfinished run holds that key, saves nothing and gives
     * that run's id. Of two calls with one key, only one saves its run.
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
    /** Replaces the run's attributes. False, and nothing saved, when the run is not `running` under `lease`. */
    setAttributes(id: string, lease: string, attributes: RunAttributes): Promise<boolean>
    /** Extends the lease to `lease` milliseconds from now. False when the run is not `running` under `lease`. */
    renew(id: string, lease: string, duration: number): Promise<boolean>
    /**
     * Saves how an advance ended, at `now`, and gives up the lease. A run that ends gives up its unique key. False, and
     * nothing saved, when the run is not `running` under `lease`.
     */
    release(id: string, lease: string, outcome: Outcome, now: Temporal.Instant): Promise<boolean>
    find(id: string): Promise<RunRecord | null>
    /** The run's journal, in the order the run first reached each entry. */
    entries(id: string): Promise<readonly Entry[]>
    /** The runs `filter` selects, newest first. */
    list(filter?: RunFilter): Promise<readonly RunRecord[]>
    /**
     * Marks an unfinished run `cancelled` at `now` with the reason, ends its lease and gives up its unique key. False when
     * the run does not exist or has ended.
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
    /** Deletes the runs that ended before `before`, with their journals; gives how many. */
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

/** Keeps runs in this process: lost when it stops. For tests, and applications without a database. */
export class MemoryWorkflowStore implements WorkflowStore {
    readonly #runs = new Map<string, StoredRun>()

    async create(run: NewRun): Promise<Created> {
        if (run.unique !== null) {
            for (const stored of this.#runs.values()) {
                if (stored.unique === run.unique) return { kind: 'existing', id: stored.record.id }
            }
        }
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

    async release(id: string, lease: string, outcome: Outcome, now: Temporal.Instant): Promise<boolean> {
        const stored = this.#held(id, lease)
        if (stored === null) return false
        stored.lease = null
        stored.leasedUntil = null
        if (outcome.kind === 'waiting') {
            stored.record = { ...stored.record, status: 'waiting', wakeAt: outcome.wakeAt }
            return true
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
        return true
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
                removed += 1
            }
        }
        return removed
    }

    #copy(record: RunRecord): RunRecord {
        return { ...record, attributes: { ...record.attributes } }
    }
}
