// The `database` workflow store: runs in `workflow_runs`, their journals in `workflow_steps` and their attributes in
// `workflow_attributes`, made by `workflow.createTables()` in a migration. Times are epoch milliseconds, as the queue's
// tables keep them. A write under a lease locks the run's row first (`SELECT … FOR UPDATE` where the database has it,
// one writer at a time on SQLite), so a claim, a cancel and an advance's writes never interleave.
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
    type Entry,
    type EntryKind,
    type EntryStatus,
    endedStatuses,
    leaseClock,
    type NewRun,
    type Outcome,
    type RunAttributes,
    type RunFilter,
    type RunRecord,
    type RunStatus,
    type WorkflowStore,
} from './store.ts'

/** The tables of the `database` store. */
export const workflowTables = Object.freeze({ runs: 'workflow_runs', steps: 'workflow_steps', attributes: 'workflow_attributes' })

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
        // Twice at most: an unfinished run holding the key may end between the insert that failed and the read.
        for (let tries = 0; tries < 2; tries++) {
            const saved = await connection.transaction(async () => {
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
                return true
            })
            if (saved) return { kind: 'saved' }
            if (run.unique === null) break
            const holder = await this.#runs(connection).select('id').where('unique_key', run.unique).first()
            if (holder !== null) return { kind: 'existing', id: String(holder.id) }
        }
        throw new MimarError('E_WORKFLOW_STORE', `The workflow run ${run.id} could not be saved: a run with its id exists.`)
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

    async release(id: string, lease: string, outcome: Outcome, now: Temporal.Instant): Promise<boolean> {
        return this.#leased(id, lease, async (connection) => {
            const released = { lease_token: null, leased_until: null, updated_at: now.epochMilliseconds }
            await this.#runs(connection)
                .where('id', id)
                .update(
                    outcome.kind === 'waiting'
                        ? { ...released, status: 'waiting', wake_at: millis(outcome.wakeAt) }
                        : {
                              ...released,
                              status: outcome.kind,
                              output: outcome.kind === 'completed' ? outcome.output : null,
                              error: outcome.kind === 'failed' ? outcome.error : null,
                              wake_at: null,
                              unique_key: null,
                              finished_at: now.epochMilliseconds,
                          },
                )
        })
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
                removed += await this.#runs(connection).whereIn('id', slice).delete()
            })
        }
        return removed
    }
}
