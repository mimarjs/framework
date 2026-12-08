// The `database` workflow store: runs in `workflow_runs`, their journals in `workflow_steps`, their attributes in
// `workflow_attributes`, the tokens they own in `workflow_waits` and the values resumed for them in `workflow_resumes`,
// made by `workflow.createTables()` in a migration. Times are epoch milliseconds, as the queue's tables keep them. A
// write under a lease, and a resume, lock the run's row first (`SELECT … FOR UPDATE` where the database has it, one
// writer at a time on SQLite), so a claim, a cancel, a resume and an advance's writes never interleave.
import { randomUUID } from 'node:crypto'
import { ConfigRepository } from '../config/index.ts'
import type { DatabaseConnection } from '../db/index.ts'
import { MimarError } from '../errors/index.ts'
import type { Blueprint } from '../schema/index.ts'
import { schema } from '../schema/index.ts'
import { currentApplication } from '../scope/index.ts'
import {
    type Claim,
    type Created,
    type Delivery,
    type Entry,
    type EntryKind,
    type EntryStatus,
    endedStatuses,
    leaseClock,
    type NewRun,
    type Outcome,
    type Released,
    type RunAttributes,
    type RunFilter,
    type RunRecord,
    type RunStatus,
    type Waited,
    type WorkflowStore,
} from './store.ts'

/** The tables of the `database` store. */
export const workflowTables = Object.freeze({
    runs: 'workflow_runs',
    steps: 'workflow_steps',
    attributes: 'workflow_attributes',
    waits: 'workflow_waits',
    resumes: 'workflow_resumes',
})

interface RunRow {
    id: string
    name: string
    input: string
    context: string
    connection: string
    queue: string
    status: string
    output: string | null
    error: string | null
    wake_at: number | string | null
    leased_until: number | string | null
    lease_token: string | null
    unique_key: string | null
    attempt: number | string
    created_at: number | string
    updated_at: number | string
    finished_at: number | string | null
}

interface StepRow {
    id: number
    run_id: string
    kind: string
    name: string
    status: string
    tries: number | string
    output: string | null
    error: string | null
    wake_at: number | string | null
    started_at: number | string
    finished_at: number | string | null
}

interface AttributeRow {
    run_id: string
    key: string
    value: string
}

interface WaitRow {
    id: number
    token: string
    run_id: string
    waiting_for: number | string | null
}

interface ResumeRow {
    id: number
    run_id: string
    token: string
    number: number | string
    value: string
    created_at: number | string
}

/** Thrown inside `create`'s transaction to roll it back: an unfinished run owns one of the new run's tokens. */
class TokenTaken extends Error {
    readonly token: string
    readonly owner: string | null

    constructor(token: string, owner: string | null) {
        super(`The token ${token} is owned by another run.`)
        this.token = token
        this.owner = owner
    }
}

/** The columns of `workflow_runs`. */
export function workflowRunColumns(table: Blueprint): void {
    table.string('id', 26).primary()
    table.string('name').index()
    table.longText('input')
    table.longText('context')
    table.string('connection')
    table.string('queue')
    table.string('status', 16).index()
    table.longText('output').nullable()
    table.longText('error').nullable()
    table.bigInteger('wake_at').nullable().index()
    table.bigInteger('leased_until').nullable()
    table.string('lease_token', 36).nullable()
    table.string('unique_key').nullable().unique()
    table.integer('attempt')
    table.bigInteger('created_at')
    table.bigInteger('updated_at')
    table.bigInteger('finished_at').nullable().index()
}

/** The columns of `workflow_steps`: a run's journal, one row per kind and name. */
export function workflowStepColumns(table: Blueprint): void {
    table.id()
    table.string('run_id', 26)
    table.string('kind', 16)
    table.string('name')
    table.string('status', 16)
    table.integer('tries')
    table.longText('output').nullable()
    table.longText('error').nullable()
    table.bigInteger('wake_at').nullable()
    table.bigInteger('started_at')
    table.bigInteger('finished_at').nullable()
    table.unique(['run_id', 'kind', 'name'])
}

/** The columns of `workflow_attributes`: a run's labels, each value as JSON text. */
export function workflowAttributeColumns(table: Blueprint): void {
    table.id()
    table.string('run_id', 26)
    table.string('key', 64)
    table.string('value')
    table.unique(['run_id', 'key'])
    table.index(['key', 'value'])
}

/** The columns of `workflow_waits`: the token each unfinished run owns, and the number of the value it waits for now. */
export function workflowWaitColumns(table: Blueprint): void {
    table.id()
    table.string('token').unique()
    table.string('run_id', 26).index()
    table.integer('waiting_for').nullable()
}

/** The columns of `workflow_resumes`: the values resumed for a run's tokens, numbered from 1 per token. */
export function workflowResumeColumns(table: Blueprint): void {
    table.id()
    table.string('run_id', 26)
    table.string('token')
    table.integer('number')
    table.longText('value')
    table.bigInteger('created_at')
    table.unique(['run_id', 'token', 'number'])
}

/**
 * Makes the tables of the `database` store on DB_WORKFLOW_CONNECTION, or on the migration's connection when that is
 * unset. Call it in a migration: `await workflow.createTables()`.
 */
export async function createWorkflowTables(): Promise<void> {
    const { connection } = currentApplication('workflow.createTables()').resolve(ConfigRepository).framework.workflow
    const builder = connection === null ? schema : schema.connection(connection)
    await builder.create(workflowTables.runs, workflowRunColumns)
    await builder.create(workflowTables.steps, workflowStepColumns)
    await builder.create(workflowTables.attributes, workflowAttributeColumns)
    await builder.create(workflowTables.waits, workflowWaitColumns)
    await builder.create(workflowTables.resumes, workflowResumeColumns)
}

export interface DatabaseWorkflowStoreOptions {
    /** The connection to use, looked up on every call. */
    readonly connection: () => DatabaseConnection
}

const instant = (value: number | string | null): Temporal.Instant | null =>
    value === null ? null : Temporal.Instant.fromEpochMilliseconds(Number(value))
const millis = (value: Temporal.Instant | null): number | null => (value === null ? null : value.epochMilliseconds)

export class DatabaseWorkflowStore implements WorkflowStore {
    readonly #connection: () => DatabaseConnection

    constructor(options: DatabaseWorkflowStoreOptions) {
        this.#connection = options.connection
    }

    #runs(connection = this.#connection()) {
        return connection.table<RunRow>(workflowTables.runs)
    }

    #steps(connection = this.#connection()) {
        return connection.table<StepRow>(workflowTables.steps)
    }

    #attributes(connection = this.#connection()) {
        return connection.table<AttributeRow>(workflowTables.attributes)
    }

    #waits(connection = this.#connection()) {
        return connection.table<WaitRow>(workflowTables.waits)
    }

    #resumes(connection = this.#connection()) {
        return connection.table<ResumeRow>(workflowTables.resumes)
    }

    #record(row: RunRow, attributes: readonly AttributeRow[]): RunRecord {
        return {
            id: String(row.id),
            name: String(row.name),
            input: String(row.input),
            context: String(row.context),
            connection: String(row.connection),
            queue: String(row.queue),
            status: String(row.status) as RunStatus,
            output: row.output === null ? null : String(row.output),
            error: row.error === null ? null : String(row.error),
            wakeAt: instant(row.wake_at),
            attempt: Number(row.attempt),
            createdAt: instant(row.created_at)!,
            finishedAt: instant(row.finished_at),
            attributes: Object.fromEntries(attributes.map((attribute) => [String(attribute.key), JSON.parse(String(attribute.value))])),
        }
    }

    #entry(row: StepRow): Entry {
        return {
            kind: String(row.kind) as EntryKind,
            name: String(row.name),
            status: String(row.status) as EntryStatus,
            tries: Number(row.tries),
            output: row.output === null ? null : String(row.output),
            error: row.error === null ? null : String(row.error),
            wakeAt: instant(row.wake_at),
            startedAt: instant(row.started_at)!,
            finishedAt: instant(row.finished_at),
        }
    }

    async #records(rows: readonly RunRow[], connection = this.#connection()): Promise<RunRecord[]> {
        if (rows.length === 0) return []
        const attributes = await this.#attributes(connection)
            .whereIn(
                'run_id',
                rows.map((row) => row.id),
            )
            .orderBy('id')
            .get()
        return rows.map((row) =>
            this.#record(
                row,
                attributes.filter((attribute) => attribute.run_id === row.id),
            ),
        )
    }

    async create(run: NewRun): Promise<Created> {
        const connection = this.#connection()
        // Twice at most: an unfinished run holding the key or a token may end between the insert that failed and the read.
        for (let tries = 0; tries < 2; tries++) {
            let saved: boolean
            try {
                saved = await this.#insert(connection, run)
            } catch (error) {
                if (!(error instanceof TokenTaken)) throw error
                if (error.owner !== null) return { kind: 'taken', token: error.token, owner: error.owner }
                continue
            }
            if (saved) return { kind: 'saved' }
            if (run.unique === null) break
            const holder = await this.#runs(connection).select('id').where('unique_key', run.unique).first()
            if (holder !== null) return { kind: 'existing', id: String(holder.id) }
        }
        throw new MimarError('E_WORKFLOW_STORE', `The workflow run ${run.id} could not be saved: a run with its id exists.`)
    }

    /** Inserts the run with its attributes and tokens; false when its id or unique key is taken. */
    #insert(connection: DatabaseConnection, run: NewRun): Promise<boolean> {
        return connection.transaction(async () => {
            const inserted = await this.#runs(connection).insertOrIgnore({
                id: run.id,
                name: run.name,
                input: run.input,
                context: run.context,
                connection: run.connection,
                queue: run.queue,
                status: 'pending',
                output: null,
                error: null,
                wake_at: run.wakeAt.epochMilliseconds,
                leased_until: null,
                lease_token: null,
                unique_key: run.unique,
                attempt: 1,
                created_at: run.createdAt.epochMilliseconds,
                updated_at: run.createdAt.epochMilliseconds,
                finished_at: null,
            })
            if (inserted === 0) return false
            await this.#writeAttributes(connection, run.id, run.attributes)
            for (const token of run.tokens) {
                if ((await this.#waits(connection).insertOrIgnore({ token, run_id: run.id, waiting_for: null })) > 0) continue
                // A shared lock, as the ignored insert already holds one on the row: two runs that upgraded theirs to an
                // update lock would each wait for the other.
                const owner = await this.#waits(connection).where('token', token).sharedLock().value<string>('run_id')
                throw new TokenTaken(token, owner === null ? null : String(owner))
            }
            return true
        })
    }

    async #writeAttributes(connection: DatabaseConnection, id: string, attributes: RunAttributes): Promise<void> {
        const rows = Object.entries(attributes).map(([key, value]) => ({ run_id: id, key, value: JSON.stringify(value) }))
        if (rows.length > 0) await this.#attributes(connection).insert(rows)
    }

    async claim(id: string, lease: number): Promise<Claim> {
        const connection = this.#connection()
        return connection.transaction(async (): Promise<Claim> => {
            const row = await this.#runs(connection).where('id', id).lockForUpdate().first()
            if (row === null || endedStatuses.includes(String(row.status) as RunStatus)) return { kind: 'ended' }
            const now = leaseClock()
            if (row.lease_token !== null && row.leased_until !== null && Number(row.leased_until) > now) return { kind: 'held' }
            const token = randomUUID()
            await this.#runs(connection)
                .where('id', id)
                .update({ status: 'running', lease_token: token, leased_until: now + lease })
            const [record] = await this.#records([{ ...row, status: 'running' }], connection)
            const entries = await this.#steps(connection).where('run_id', id).orderBy('id').get()
            return { kind: 'claimed', run: record!, entries: entries.map((entry) => this.#entry(entry)), lease: token }
        })
    }

    /** Runs `work` with the run's row locked, if the run is `running` under `lease`; false otherwise. */
    async #leased(id: string, lease: string, work: (connection: DatabaseConnection) => Promise<void>): Promise<boolean> {
        const connection = this.#connection()
        return connection.transaction(async () => {
            const row = await this.#runs(connection)
                .select('id')
                .where('id', id)
                .where('status', 'running')
                .where('lease_token', lease)
                .lockForUpdate()
                .first()
            if (row === null) return false
            await work(connection)
            return true
        })
    }

    async record(id: string, lease: string, entry: Entry): Promise<boolean> {
        return this.#leased(id, lease, async (connection) => {
            await this.#steps(connection).upsert(
                {
                    run_id: id,
                    kind: entry.kind,
                    name: entry.name,
                    status: entry.status,
                    tries: entry.tries,
                    output: entry.output,
                    error: entry.error,
                    wake_at: millis(entry.wakeAt),
                    started_at: entry.startedAt.epochMilliseconds,
                    finished_at: millis(entry.finishedAt),
                },
                ['run_id', 'kind', 'name'],
                ['status', 'tries', 'output', 'error', 'wake_at', 'started_at', 'finished_at'],
            )
        })
    }

    async wait(id: string, lease: string, token: string, number: number): Promise<Waited> {
        const waited: { result: Waited } = { result: { kind: 'lost' } }
        await this.#leased(id, lease, async (connection) => {
            let owner = await this.#waits(connection).where('token', token).value<string>('run_id')
            // Twice at most: another run's claim may have ended between the insert that failed and the read. The read is a
            // locking one, which sees a row another run saved meanwhile (a plain read on MySQL may not), and a shared one,
            // as the ignored insert already holds a shared lock on the row: two runs that upgraded theirs would deadlock.
            for (let tries = 0; owner === null && tries < 2; tries++) {
                await this.#waits(connection).insertOrIgnore({ token, run_id: id, waiting_for: null })
                owner = await this.#waits(connection).where('token', token).sharedLock().value<string>('run_id')
            }
            if (owner === null || String(owner) !== id) {
                waited.result = { kind: 'taken', owner: String(owner) }
                return
            }
            const value = await this.#resumes(connection)
                .where('run_id', id)
                .where('token', token)
                .where('number', number)
                .value<string>('value')
            await this.#waits(connection)
                .where('token', token)
                .where('run_id', id)
                .update({ waiting_for: value === null ? number : null })
            waited.result = value === null ? { kind: 'waiting' } : { kind: 'value', value: String(value) }
        })
        return waited.result
    }

    async stopWaiting(id: string, lease: string, token: string): Promise<boolean> {
        return this.#leased(id, lease, async (connection) => {
            await this.#waits(connection).where('token', token).where('run_id', id).update({ waiting_for: null })
        })
    }

    async resume(token: string, value: string, now: Temporal.Instant, run?: string): Promise<Delivery> {
        const connection = this.#connection()
        const owner = await this.#waits(connection).where('token', token).value<string>('run_id')
        if (owner === null || (run !== undefined && String(owner) !== run)) return { kind: 'not-found' }
        const id = String(owner)
        // The run's row is locked first, as every write under a lease locks it, and before any read in the transaction:
        // on MySQL a transaction's first plain read fixes what the later ones see, which must be the data as it stands
        // under the lock. The token's row is read again there, as its owner may have ended meanwhile.
        return connection.transaction(async (): Promise<Delivery> => {
            const row = await this.#runs(connection).select('status', 'wake_at').where('id', id).lockForUpdate().first()
            const wait = await this.#waits(connection).select('waiting_for').where('token', token).where('run_id', id).first()
            if (row === null || wait === null) return { kind: 'not-found' }
            const number = (await this.#resumes(connection).where('run_id', id).where('token', token).count()) + 1
            await this.#resumes(connection).insert({ run_id: id, token, number, value, created_at: now.epochMilliseconds })
            // Due for exactly the value it waits for: a second resume for a wait that has its value is only kept.
            if (wait.waiting_for === null || Number(wait.waiting_for) !== number) return { kind: 'queued', run: id }
            if (String(row.status) === 'waiting' && (row.wake_at === null || Number(row.wake_at) > now.epochMilliseconds)) {
                await this.#runs(connection).where('id', id).update({ wake_at: now.epochMilliseconds })
            }
            return { kind: 'due', run: id }
        })
    }

    async waiting(token: string): Promise<string | null> {
        const owner = await this.#waits().where('token', token).whereNotNull('waiting_for').value<string>('run_id')
        return owner === null ? null : String(owner)
    }

    /** Whether a value the run waits for has arrived. */
    async #answered(connection: DatabaseConnection, id: string): Promise<boolean> {
        const waits = await this.#waits(connection).select('token', 'waiting_for').where('run_id', id).whereNotNull('waiting_for').get()
        for (const wait of waits) {
            const arrived = await this.#resumes(connection).where('run_id', id).where('token', wait.token).count()
            if (arrived >= Number(wait.waiting_for)) return true
        }
        return false
    }

    async setAttributes(id: string, lease: string, attributes: RunAttributes): Promise<boolean> {
        return this.#leased(id, lease, async (connection) => {
            await this.#attributes(connection).where('run_id', id).delete()
            await this.#writeAttributes(connection, id, attributes)
        })
    }

    async renew(id: string, lease: string, duration: number): Promise<boolean> {
        return this.#leased(id, lease, async (connection) => {
            await this.#runs(connection)
                .where('id', id)
                .update({ leased_until: leaseClock() + duration })
        })
    }

    async release(id: string, lease: string, outcome: Outcome, now: Temporal.Instant): Promise<Released> {
        const due: { wakeAt: Temporal.Instant | null } = { wakeAt: null }
        const saved = await this.#leased(id, lease, async (connection) => {
            const released = { lease_token: null, leased_until: null, updated_at: now.epochMilliseconds }
            if (outcome.kind === 'waiting') {
                due.wakeAt = outcome.wakeAt
                const later = due.wakeAt === null || Temporal.Instant.compare(due.wakeAt, now) > 0
                if (later && (await this.#answered(connection, id))) due.wakeAt = now
                await this.#runs(connection)
                    .where('id', id)
                    .update({ ...released, status: 'waiting', wake_at: millis(due.wakeAt) })
                return
            }
            await this.#runs(connection)
                .where('id', id)
                .update({
                    ...released,
                    status: outcome.kind,
                    output: outcome.kind === 'completed' ? outcome.output : null,
                    error: outcome.kind === 'failed' ? outcome.error : null,
                    wake_at: null,
                    unique_key: null,
                    finished_at: now.epochMilliseconds,
                })
            await this.#waits(connection).where('run_id', id).delete()
            // A failed run keeps its values, so a retry reads on where it stopped.
            if (outcome.kind !== 'failed') await this.#resumes(connection).where('run_id', id).delete()
        })
        return saved ? { kind: 'released', wakeAt: due.wakeAt } : { kind: 'lost' }
    }

    async find(id: string): Promise<RunRecord | null> {
        const row = await this.#runs().where('id', id).first()
        if (row === null) return null
        const [record] = await this.#records([row])
        return record!
    }

    async entries(id: string): Promise<readonly Entry[]> {
        const rows = await this.#steps().where('run_id', id).orderBy('id').get()
        return rows.map((row) => this.#entry(row))
    }

    async list(filter: RunFilter = {}): Promise<readonly RunRecord[]> {
        const connection = this.#connection()
        let query = this.#runs(connection)
        if (filter.status !== undefined) query = query.where('status', filter.status)
        if (filter.name !== undefined) query = query.where('name', filter.name)
        for (const [key, value] of Object.entries(filter.attributes ?? {})) {
            query = query.whereIn(
                'id',
                this.#attributes(connection).select('run_id').where('key', key).where('value', JSON.stringify(value)),
            )
        }
        const rows = await query
            .orderBy('created_at', 'desc')
            .orderBy('id', 'desc')
            .limit(filter.limit ?? 100)
            .get()
        return this.#records(rows, connection)
    }

    async cancel(id: string, reason: string | null, now: Temporal.Instant): Promise<boolean> {
        const connection = this.#connection()
        return connection.transaction(async () => {
            const row = await this.#runs(connection).select('status').where('id', id).lockForUpdate().first()
            if (row === null || endedStatuses.includes(String(row.status) as RunStatus)) return false
            await this.#runs(connection).where('id', id).update({
                status: 'cancelled',
                error: reason,
                wake_at: null,
                lease_token: null,
                leased_until: null,
                unique_key: null,
                updated_at: now.epochMilliseconds,
                finished_at: now.epochMilliseconds,
            })
            await this.#waits(connection).where('run_id', id).delete()
            await this.#resumes(connection).where('run_id', id).delete()
            return true
        })
    }

    async retry(id: string, now: Temporal.Instant): Promise<boolean> {
        const connection = this.#connection()
        return connection.transaction(async () => {
            const row = await this.#runs(connection).select('status', 'attempt').where('id', id).lockForUpdate().first()
            if (row === null || row.status !== 'failed') return false
            await this.#steps(connection).where('run_id', id).where('status', 'failed').delete()
            await this.#runs(connection)
                .where('id', id)
                .update({
                    status: 'pending',
                    error: null,
                    wake_at: now.epochMilliseconds,
                    finished_at: null,
                    attempt: Number(row.attempt) + 1,
                    updated_at: now.epochMilliseconds,
                })
            return true
        })
    }

    async overdue(now: Temporal.Instant): Promise<readonly RunRecord[]> {
        const connection = this.#connection()
        const real = leaseClock()
        const rows = await this.#runs(connection)
            .where((due) =>
                due
                    .where((waiting) =>
                        waiting
                            .whereIn('status', ['pending', 'waiting'])
                            .whereNotNull('wake_at')
                            .where('wake_at', '<=', now.epochMilliseconds),
                    )
                    .orWhere((running) =>
                        running
                            .where('status', 'running')
                            .where((lapsed) => lapsed.whereNull('leased_until').orWhere('leased_until', '<=', real)),
                    ),
            )
            .orderBy('id')
            .get()
        return this.#records(rows, connection)
    }

    async prune(before: Temporal.Instant): Promise<number> {
        const connection = this.#connection()
        const ids = await this.#runs(connection)
            .whereNotNull('finished_at')
            .where('finished_at', '<', before.epochMilliseconds)
            .pluck<string>('id')
        let removed = 0
        // In slices, so that no statement carries more bindings than a database takes.
        for (let start = 0; start < ids.length; start += 500) {
            const slice = ids.slice(start, start + 500)
            await connection.transaction(async () => {
                await this.#steps(connection).whereIn('run_id', slice).delete()
                await this.#attributes(connection).whereIn('run_id', slice).delete()
                await this.#waits(connection).whereIn('run_id', slice).delete()
                await this.#resumes(connection).whereIn('run_id', slice).delete()
                removed += await this.#runs(connection).whereIn('id', slice).delete()
            })
        }
        return removed
    }
}
