// The workflow manager: the application's workflows, the store their runs are kept in, starting runs, resuming the
// runs that wait for a token, cancelling, retrying, listing, recovering and pruning runs, and the advance, the queued
// job (`workflow:advance`) that moves a run on.
//
// An advance claims the run's lease, restores the context the run started with, drives the handler against the run's
// journal, and releases the lease with how the drive ended: waiting (with the next advance queued for its wake time),
// completed or failed. In `local` and `testing` the handler is then driven once more against the journal, running
// nothing, and a different sequence of `run.*` calls fails the run: code outside steps that is not deterministic.
//
// A run whose workflow the application does not register (a deploy renamed or removed it, or has not reached this
// worker yet) waits while its advance is tried again, and fails at the advance's last try, naming the workflow.
//
// A child run (`run.child()`) keeps its parent's run and token in its context. When it ends, it resumes the parent's
// token with how it ended, before its end is saved: a worker that stops between the two leaves the child to an advance
// that ends it again, and the parent reads the first value.
import diagnostics from 'node:diagnostics_channel'
import type { WorkflowConfig } from '../config/index.ts'
import type { Encrypter } from '../crypt/index.ts'
import type { DatabaseConnection } from '../db/index.ts'
import { MimarError } from '../errors/index.ts'
import { signUrl } from '../http/index.ts'
import { defineJob, type JobContext, type QueueManager } from '../queue/index.ts'
import {
    type ContextKey,
    contextKeyNamed,
    currentApplication,
    currentScope,
    openScope,
    refuseOutsideStep,
    type ScopeApplication,
    workflowReplaySlot,
} from '../scope/index.ts'
import { url } from '../routing/index.ts'
import { ulid } from '../str/index.ts'
import {
    type Clock,
    type DurationInput,
    decodePlainData,
    encodePlainData,
    type Frozen,
    type JsonValue,
    NotPlainDataError,
} from '../support/index.ts'
import { milliseconds } from '../time/index.ts'
import { DatabaseWorkflowStore } from './database.ts'
import {
    InvalidWorkflowError,
    TokenTakenError,
    UnknownWorkflowStoreError,
    UnregisteredWorkflowError,
    WorkflowInputError,
    WorkflowReplayError,
} from './errors.ts'
import { RunCancelled, RunCompleted, RunFailed } from './events.ts'
import { WorkflowFake } from './fake.ts'
import {
    type ChildEnded,
    type ChildRuns,
    checkAttributes,
    type DriveResult,
    type Driven,
    drive,
    entryKey,
    errorText,
    type ParentLink,
} from './run.ts'
import {
    type Entry,
    type EntryKind,
    type EntryStatus,
    MemoryWorkflowStore,
    type NewRun,
    type Outcome,
    type RunAttributes,
    type RunFilter,
    type RunRecord,
    type RunStatus,
    type WorkflowStore,
    type WorkflowStoreFactory,
} from './store.ts'
import { type TokenLike, tokenKey } from './token.ts'
import { type AnyWorkflow, type StartOptions, type Started, WorkflowStarter } from './workflow.ts'

/** How long an advance holds a run: renewed every third of it while the advance runs. */
const leaseMilliseconds = 60_000

/** How an advance ended, and the error of a run that failed. */
interface Advanced {
    readonly outcome: NonNullable<WorkflowAdvanceEvent['outcome']>
    readonly error: unknown
}

/** What `mimar:workflow.advance` publishes for each advance. */
export interface WorkflowAdvanceEvent {
    readonly run: string
    readonly workflow: string
    /** How the advance ended, set before the trace ends. `lost`: its lease ran out or the run was cancelled meanwhile. */
    outcome?: 'waiting' | 'completed' | 'failed' | 'lost'
}

/** Traces every advance of a run: subscribe with `diagnostics.tracingChannel('mimar:workflow.advance')`. */
export const workflowAdvanceChannel = diagnostics.tracingChannel<WorkflowAdvanceEvent>('mimar:workflow.advance')

/** The payload of an advance: the run, and the time it was queued for (epoch milliseconds), or null for at once. */
export interface AdvancePayload {
    readonly run: string
    readonly at?: number | null
}

/** A run an advance holds. */
interface Claimed {
    readonly workflow: AnyWorkflow
    readonly run: RunRecord
    readonly entries: readonly Entry[]
    readonly lease: string
    readonly store: WorkflowStore
    readonly signal: AbortSignal
    /** The time this advance was queued for, or null. */
    readonly wokeFor: Temporal.Instant | null
}

/** The job that advances a run once. Queued by `start`, and by each advance for the run's next wake time. */
export const advanceJob = defineJob({
    name: 'workflow:advance',
    tries: 10,
    backoff: ['1 second', '10 seconds', '1 minute'],
    // An advance runs steps one after another, each within its own timeout; the lease keeps other advances out.
    timeout: '1 hour',
    async handle(payload: AdvancePayload, job: JobContext) {
        const wokeFor = typeof payload.at === 'number' ? Temporal.Instant.fromEpochMilliseconds(payload.at) : null
        await currentApplication('the workflow advance').resolve(WorkflowManager).advance(payload.run, job, wokeFor)
    },
})

/** The path of the framework's route that signed resume and webhook URLs point at. */
export const resumePath = '/_workflow/resume'

/**
 * What `workflow.resume()` did: gave the value to the run that waits for it (and queued its advance), kept it for the
 * run that owns the token to read later, found no unfinished run that owns the token (and kept nothing), or waits for
 * the current database transaction to commit.
 */
export type Resumed = 'delivered' | 'buffered' | 'not-found' | 'pending'

/** A signed resume or webhook URL's limits. */
export interface ResumeUrlOptions {
    /** When the URL stops working: a duration from now, or a time. */
    readonly expires?: DurationInput | Temporal.Instant
    /**
     * The id of the run the URL resumes: it answers 404 unless that run owns the token. Inside a workflow it is the run
     * the code belongs to; null makes a URL for whichever run owns the token when it is requested.
     */
    readonly run?: string | null
}

/** A step, sleep, wait or child of a run, as `workflow.find()` gives it. */
export interface StepRecord {
    /** `step`, `sleep`, `wait` (a `run.waitFor()`), `inbox` (one read of an inbox) or `child` (a `run.child()`). */
    readonly kind: Extract<EntryKind, 'step' | 'sleep' | 'wait' | 'inbox' | 'child'>
    /**
     * The step's or sleep's name, the wait's token, the inbox's token and the read's number (`votes.7 #2`), or the
     * child's name. A child's output is `{ run, workflow }`, with the child's `output` once it has completed.
     */
    readonly name: string
    readonly status: EntryStatus
    readonly tries: number
    readonly output: unknown
    readonly error: string | null
    /** When a step that failed is tried again, a sleep ends, or a wait times out. */
    readonly wakeAt: Temporal.Instant | null
    readonly startedAt: Temporal.Instant
    readonly finishedAt: Temporal.Instant | null
}

/** A run without its input, output and steps, as `workflow.list()` gives it. */
export interface RunSummary {
    readonly id: string
    /** The workflow's name. */
    readonly name: string
    readonly status: RunStatus
    /** The error the run failed with, or the reason it was cancelled. */
    readonly error: string | null
    readonly attributes: RunAttributes
    /** How many times the run has been started, from 1: each retry adds one. */
    readonly attempt: number
    /** When the run next has something to do. */
    readonly wakeAt: Temporal.Instant | null
    readonly startedAt: Temporal.Instant
    readonly finishedAt: Temporal.Instant | null
}

/** A run, as `workflow.find()` gives it. */
export interface RunInfo extends RunSummary {
    readonly input: unknown
    readonly output: unknown
    readonly steps: readonly StepRecord[]
    /** The tokens the run waits for now. */
    readonly waitingFor: readonly string[]
}

/** The attempt of the advance job, which decides when a run of a workflow the application does not register fails. */
type AdvanceJob = Pick<JobContext, 'signal'> & Partial<Pick<JobContext, 'attempt' | 'maxTries'>>

export interface WorkflowManagerOptions {
    readonly config: Frozen<WorkflowConfig>
    readonly app: ScopeApplication
    readonly clock: Clock
    /** Stores registered with `app.workflow().extend()`, by name. */
    readonly drivers?: ReadonlyMap<string, WorkflowStoreFactory>
    /** The `database` store's connection by name, or the default connection for null. */
    readonly database?: (name: string | null) => DatabaseConnection
    /** Encrypts the hidden context values a run keeps. */
    readonly encrypter: () => Encrypter
    readonly queue: () => QueueManager
}

/** The application's workflows and the store of their runs. */
export class WorkflowManager extends WorkflowStarter {
    static readonly builtInStores: readonly string[] = ['database', 'memory']

    readonly config: Frozen<WorkflowConfig>
    readonly #options: WorkflowManagerOptions
    readonly #drivers: ReadonlyMap<string, WorkflowStoreFactory>
    readonly #stores = new Map<string, WorkflowStore>()
    readonly #workflows = new Map<string, AnyWorkflow>()
    /** Step results tests gave, by run. */
    readonly #stubs = new Map<string, ReadonlyMap<string, unknown>>()
    #fake: { readonly fake: WorkflowFake; readonly only: ReadonlySet<AnyWorkflow> | null } | null = null
    /** How an advance starts child runs. */
    readonly #children: ChildRuns = {
        check: (workflow) => this.#registered(workflow),
        start: (child) => this.#startChild(child),
    }

    constructor(options: WorkflowManagerOptions) {
        super()
        this.config = options.config
        this.#options = options
        this.#drivers = options.drivers ?? new Map()
    }

    /** Whether `name` is a store this manager can build. */
    static knows(name: string, drivers: ReadonlyMap<string, unknown>): boolean {
        return WorkflowManager.builtInStores.includes(name) || drivers.has(name)
    }

    /** The store of this name, built once: WORKFLOW_STORE when no name is given. */
    store(name: string = this.config.store): WorkflowStore {
        let store = this.#stores.get(name)
        if (store !== undefined) return store
        const factory = this.#drivers.get(name)
        if (factory !== undefined) store = factory({ name })
        else if (name === 'memory') store = new MemoryWorkflowStore()
        else if (name === 'database' && this.#options.database !== undefined) {
            const database = this.#options.database
            const connection = this.config.connection
            store = new DatabaseWorkflowStore({ connection: () => database(connection) })
        } else {
            throw new UnknownWorkflowStoreError(name, [...new Set([...WorkflowManager.builtInStores, ...this.#drivers.keys()])].sort())
        }
        this.#stores.set(name, store)
        return store
    }

    // ── workflows ────────────────────────────────────────────────────────────────────────────────────────────────────

    /** Registers a workflow discovery found. Returns the workflow already registered under its name, when that is another. */
    register(workflow: AnyWorkflow): AnyWorkflow | null {
        const earlier = this.#workflows.get(workflow.name)
        if (earlier !== undefined && earlier !== workflow) return earlier
        this.#workflows.set(workflow.name, workflow)
        return null
    }

    /** The workflow named `name`, or undefined. */
    workflow(name: string): AnyWorkflow | undefined {
        return this.#workflows.get(name)
    }

    /** Every registered workflow. */
    workflows(): AnyWorkflow[] {
        return [...this.#workflows.values()]
    }

    // ── starting ─────────────────────────────────────────────────────────────────────────────────────────────────────

    /** Throws unless the application registers this workflow under its name. */
    #registered(workflow: AnyWorkflow): void {
        if (this.#workflows.get(workflow.name) !== workflow) throw new UnregisteredWorkflowError(workflow.name)
    }

    /** The run `start` saves, checked: its input, attributes, tokens, unique key, delay, queue and context. */
    #newRun(workflow: AnyWorkflow, input: unknown, options: StartOptions, child: { id: string; parent: ParentLink } | null = null): NewRun {
        let encoded: string
        try {
            encoded = encodePlainData(input ?? null)
        } catch (error) {
            if (error instanceof NotPlainDataError) throw new WorkflowInputError(workflow.name, error)
            throw error
        }
        const attributes = checkAttributes(options.attributes ?? {})
        if (options.claim !== undefined && !Array.isArray(options.claim)) {
            throw new InvalidWorkflowError(`${workflow.name}.start() takes the tokens to claim as a list: { claim: [approval(order.id)] }.`)
        }
        const tokens = [...new Set((options.claim ?? []).map((token) => tokenKey(token, `${workflow.name}.start({ claim })`)))]
        const unique = options.unique ?? null
        if (unique !== null && (typeof unique !== 'string' || unique === '' || unique.length > 255)) {
            throw new InvalidWorkflowError(
                `A unique key is a string of 1 to 255 characters, such as \`orders.42\`, not ${JSON.stringify(unique)}.`,
            )
        }
        let delay = 0
        if (options.delay !== undefined) {
            delay = milliseconds(options.delay)
            if (!(delay >= 0)) throw new InvalidWorkflowError(`${workflow.name}.start() has a negative delay.`)
        }
        const queue = this.#options.queue()
        const connection = options.connection ?? workflow.connection ?? queue.config.default
        const now = this.#options.clock.now()
        // A connection that is not configured fails the start, not the first advance.
        queue.isSync(connection)
        return {
            id: child?.id ?? ulid(now.epochMilliseconds),
            name: workflow.name,
            input: encoded,
            context: this.#captureContext(workflow.name, child?.parent ?? null),
            connection,
            queue: options.queue ?? workflow.queue ?? queue.defaultQueue(connection),
            createdAt: now,
            wakeAt: now.add({ milliseconds: delay }),
            attributes,
            unique,
            tokens,
        }
    }

    async start(workflow: AnyWorkflow, input: unknown, options: StartOptions): Promise<Started> {
        refuseOutsideStep(`started the workflow "${workflow.name}"`)
        this.#registered(workflow)
        const run = this.#newRun(workflow, input, options)
        const now = run.createdAt
        const transaction = this.#transaction()
        const fake = this.#faked(workflow)
        if (fake !== null) {
            const started = {
                workflow,
                input: decodePlainData(run.input),
                id: run.id,
                connection: run.connection,
                queue: run.queue,
                delay: run.wakeAt.epochMilliseconds - now.epochMilliseconds,
                unique: run.unique,
                attributes: run.attributes,
                claim: run.tokens,
            }
            if (transaction === null) fake.record(started)
            else await transaction.afterCommit(() => fake.record(started))
            return { id: run.id, existing: false, pending: transaction !== null }
        }
        const begin = async (): Promise<Started> => {
            const created = await this.store().create(run)
            if (created.kind === 'existing') return { id: created.id, existing: true, pending: false }
            if (created.kind === 'taken') throw new TokenTakenError(workflow.name, 'claims', created.token, created.owner)
            await this.#schedule(run, run.wakeAt, now)
            return { id: run.id, existing: false, pending: false }
        }
        if (transaction === null) return begin()
        await transaction.afterCommit(() =>
            begin().then(
                () => {},
                (error: unknown) => this.#options.app.report(error, { during: `${workflow.name}.start() after the transaction committed` }),
            ),
        )
        return { id: run.id, existing: false, pending: true }
    }

    /**
     * Saves a run as `start` does, without queueing its first advance and without waiting for a transaction: the caller
     * advances it, as `app.runWorkflow()` does in a test.
     */
    async create(workflow: AnyWorkflow, input: unknown, options: StartOptions = {}): Promise<Started> {
        this.#registered(workflow)
        const run = this.#newRun(workflow, input, options)
        const created = await this.store().create(run)
        if (created.kind === 'existing') return { id: created.id, existing: true, pending: false }
        if (created.kind === 'taken') throw new TokenTakenError(workflow.name, 'claims', created.token, created.owner)
        return { id: run.id, existing: false, pending: false }
    }

    /** Saves a child run that a run's advance starts, and queues its first advance. */
    async #startChild(child: {
        readonly workflow: AnyWorkflow
        readonly input: unknown
        readonly id: string
        readonly parent: ParentLink
    }): Promise<void> {
        const run = this.#newRun(child.workflow, child.input, {}, { id: child.id, parent: child.parent })
        const created = await this.store().create(run)
        if (created.kind === 'saved') await this.#schedule(run, run.wakeAt, run.createdAt)
    }

    /**
     * Resumes the parent of a child run that ended, with how it ended, so the parent's `run.child()` goes on. Nothing
     * for a run that no run started.
     */
    async #notifyParent(run: RunRecord, ended: ChildEnded): Promise<void> {
        const parent = parentOf(run.context)
        if (parent === null) return
        const store = this.store()
        const now = this.#options.clock.now()
        const delivery = await store.resume(parent.token, encodePlainData(ended), now)
        if (delivery.kind !== 'due') return
        const owner = await store.find(delivery.run)
        if (owner !== null && owner.status === 'waiting') await this.#schedule(owner, now, now)
    }

    // ── testing ──────────────────────────────────────────────────────────────────────────────────────────────────────

    /**
     * Records the runs `start` would start instead of starting them (only those of `only`, when given), for the rest of
     * the test: `const started = workflow.fake()`.
     */
    fake(only?: readonly AnyWorkflow[]): WorkflowFake {
        const fake = new WorkflowFake()
        this.#fake = { fake, only: only === undefined ? null : new Set(only) }
        return fake
    }

    #faked(workflow: AnyWorkflow): WorkflowFake | null {
        const current = this.#fake
        return current !== null && (current.only === null || current.only.has(workflow)) ? current.fake : null
    }

    /**
     * Gives results for steps of one run, by name: each such step is recorded as completed after no tries, and never runs.
     * For tests: `app.runWorkflow(Checkout, input, { steps: { 'charge card': receipt } })`.
     */
    stubSteps(id: string, steps: Readonly<Record<string, unknown>>): void {
        this.#stubs.set(id, new Map(Object.entries(steps)))
    }

    /** The database connection with an open transaction in this unit of work, or null. */
    #transaction(): DatabaseConnection | null {
        if (currentScope() === undefined || this.#options.database === undefined) return null
        let connection: DatabaseConnection
        try {
            connection = this.#options.database(null)
        } catch {
            return null
        }
        return connection.inTransaction() ? connection : null
    }

    #captureContext(workflow: string, parent: ParentLink | null): string {
        const link = parent === null ? {} : { parent }
        const scope = currentScope()
        if (scope === undefined) return encodePlainData({ values: {}, hidden: null, ...link })
        const values = Object.fromEntries([...scope.values].map(([key, value]) => [key.name, value]))
        const hidden =
            scope.hidden.size === 0
                ? null
                : this.#options
                      .encrypter()
                      .encrypt(Object.fromEntries([...scope.hidden].map(([key, value]) => [key.name, value])) as JsonValue)
        try {
            return encodePlainData({ values, hidden, ...link })
        } catch (error) {
            if (!(error instanceof NotPlainDataError)) throw error
            throw new MimarError(
                'E_WORKFLOW_CONTEXT',
                `A context value of the scope that starts the workflow "${workflow}" is not plain data: ${error.message} A run keeps the context it started with, so its values are JSON values and Temporal values.`,
            )
        }
    }

    #restoreContext(text: string): { values: [ContextKey<unknown>, unknown][]; hidden: [ContextKey<unknown>, unknown][] } {
        const stored = decodePlainData(text) as { values?: Record<string, unknown>; hidden?: string | null }
        const values = Object.entries(stored.values ?? {}).map(([name, value]): [ContextKey<unknown>, unknown] => [
            contextKeyNamed(name),
            value,
        ])
        const hidden =
            typeof stored.hidden === 'string'
                ? Object.entries(this.#options.encrypter().decrypt<Record<string, unknown>>(stored.hidden)).map(
                      ([name, value]): [ContextKey<unknown>, unknown] => [contextKeyNamed(name), value],
                  )
                : []
        return { values, hidden }
    }

    /**
     * Queues an advance of the run, at `at` or at once. `now` is the time `at` was worked out from, so the delay is the
     * one asked for. A connection that runs jobs as they are sent (`sync`) cannot wait, so a later advance is not queued
     * there: the run pauses until something advances it.
     */
    async #schedule(run: Pick<RunRecord, 'id' | 'connection' | 'queue'>, at: Temporal.Instant, now: Temporal.Instant): Promise<void> {
        const delay = Math.max(0, at.epochMilliseconds - now.epochMilliseconds)
        if (delay > 0 && this.#options.queue().isSync(run.connection)) return
        const dispatch = advanceJob
            .dispatch({ run: run.id, at: delay > 0 ? at.epochMilliseconds : null })
            .onConnection(run.connection)
            .onQueue(run.queue)
        if (delay > 0) dispatch.delay(Temporal.Duration.from({ milliseconds: delay }))
        await dispatch
    }

    // ── resuming and cancelling ──────────────────────────────────────────────────────────────────────────────────────

    /** The value as the store keeps it: plain data text, with undefined kept as null. */
    #resumeValue(token: string, value: unknown): string {
        try {
            return encodePlainData(value === undefined ? null : value)
        } catch (error) {
            if (!(error instanceof NotPlainDataError)) throw error
            throw new MimarError(
                'E_WORKFLOW_RESUME_VALUE',
                `The value resumed for the token "${token}" is not plain data: ${error.message} A run keeps the values it waits for, so they are JSON values and Temporal values.`,
            )
        }
    }

    /**
     * Gives `value` to the run that owns the token; with `run`, only when that run (by id) owns it. Inside a database
     * transaction, the resume happens when it commits, and never if it rolls back.
     */
    async resume(token: TokenLike<unknown>, value: unknown, options: { readonly run?: string } = {}): Promise<Resumed> {
        const key = tokenKey(token, 'workflow.resume()')
        refuseOutsideStep(`resumed the token "${key}"`)
        const encoded = this.#resumeValue(key, value)
        const deliver = async (): Promise<Resumed> => {
            const store = this.store()
            const now = this.#options.clock.now()
            const delivery =
                options.run === undefined ? await store.resume(key, encoded, now) : await store.resume(key, encoded, now, options.run)
            if (delivery.kind === 'not-found') return 'not-found'
            if (delivery.kind === 'queued') return 'buffered'
            // A run that is advancing now finds the value when it releases; its next advance is queued then.
            const run = await store.find(delivery.run)
            if (run !== null && run.status === 'waiting') await this.#schedule(run, now, now)
            return 'delivered'
        }
        const transaction = this.#transaction()
        if (transaction === null) return deliver()
        await transaction.afterCommit(() =>
            deliver().then(
                () => {},
                (error: unknown) =>
                    this.#options.app.report(error, { during: `workflow.resume("${key}") after the transaction committed` }),
            ),
        )
        return 'pending'
    }

    /**
     * Cancels an unfinished run: no further step starts, and a step that is running finishes without its result being
     * kept. The run gives up its unique key and its tokens. False when the run does not exist or has ended.
     */
    async cancel(id: string, options: { readonly reason?: string } = {}): Promise<boolean> {
        refuseOutsideStep(`cancelled the run ${id}`)
        const reason = options.reason ?? null
        if (reason !== null && typeof reason !== 'string') {
            throw new InvalidWorkflowError(`workflow.cancel() takes the reason as text: { reason: 'The customer closed their account.' }.`)
        }
        const store = this.store()
        const run = await store.find(id)
        if (run === null || !(await store.cancel(id, reason, this.#options.clock.now()))) return false
        await this.#notifyParent(run, { status: 'cancelled', reason })
        await RunCancelled.dispatch({ runId: id, workflow: run.name, reason })
        return true
    }

    /**
     * Makes a failed run go on from the step that failed, keeping the steps it passed: the failed steps start again with
     * all their tries, and the run's attempt goes up by one. False when the run does not exist or has not failed.
     */
    async retry(id: string): Promise<boolean> {
        refuseOutsideStep(`retried the run ${id}`)
        const store = this.store()
        const now = this.#options.clock.now()
        if (!(await store.retry(id, now))) return false
        const run = await store.find(id)
        if (run !== null) await this.#schedule(run, now, now)
        return true
    }

    /** The runs `filter` selects, newest first: at most 100 unless it sets `limit`. */
    async list(filter: RunFilter = {}): Promise<RunSummary[]> {
        const { limit } = filter
        if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
            throw new InvalidWorkflowError(`workflow.list() takes a limit of at least 1, not ${limit}.`)
        }
        return (await this.store().list(filter)).map((run) => summary(run))
    }

    /**
     * Queues an advance of every run that should have moved on and has not: a pending or waiting run whose wake time
     * has passed, or a running run whose lease ran out (its worker stopped). Gives their ids. A crash between saving a
     * run and queueing its next advance, or a queue that was cleared, leaves such runs; `workflow:recover` runs this.
     */
    async recover(): Promise<string[]> {
        const now = this.#options.clock.now()
        const runs = await this.store().overdue(now)
        for (const run of runs) await this.#schedule(run, now, now)
        return runs.map((run) => run.id)
    }

    /** Deletes the runs that ended before `before`, with their steps and values; gives how many. */
    prune(before: Temporal.Instant): Promise<number> {
        return this.store().prune(before)
    }

    /** The unfinished run that waits for the token now, or null. */
    async waitingFor(token: TokenLike<unknown>): Promise<RunInfo | null> {
        const id = await this.store().waiting(tokenKey(token, 'workflow.waitingFor()'))
        return id === null ? null : this.find(id)
    }

    /**
     * A signed URL that resumes the token with `value` when it is requested (GET or POST): for links in emails. The
     * route answers 202, 404 when the run the URL is for does not own the token (or, for a URL made outside a workflow
     * without `run`, when no unfinished run does), and 403 when the signature is wrong or expired.
     */
    resumeUrl(token: TokenLike<unknown>, value: unknown, options: ResumeUrlOptions = {}): string {
        const key = tokenKey(token, 'workflow.resumeUrl()')
        return this.#signedUrl('workflow.resumeUrl()', key, this.#resumeValue(key, value), options)
    }

    /** A signed URL that resumes the token with the JSON body POSTed to it: for services that call back. */
    webhookUrl(token: TokenLike<unknown>, options: ResumeUrlOptions = {}): string {
        return this.#signedUrl('workflow.webhookUrl()', tokenKey(token, 'workflow.webhookUrl()'), null, options)
    }

    /** The run a URL is for: the one given, else the run the calling code belongs to; null for any run. */
    #urlRun(helper: string, options: ResumeUrlOptions): string | null {
        const run = options.run === undefined ? (workflowReplaySlot.get()?.run ?? null) : options.run
        if (run !== null && (typeof run !== 'string' || run === '')) {
            throw new InvalidWorkflowError(
                `${helper} takes the id of the run the URL resumes, { run: run.id }, or null for any run that owns the token; it was given ${JSON.stringify(run)}.`,
            )
        }
        return run
    }

    #signedUrl(helper: string, token: string, value: string | null, options: ResumeUrlOptions): string {
        const run = this.#urlRun(helper, options)
        const address = new URL(url.to(resumePath))
        address.searchParams.set('workflow_token', token)
        if (value !== null) address.searchParams.set('workflow_value', value)
        if (run !== null) address.searchParams.set('workflow_run', run)
        const { expires } = options
        const at =
            expires === undefined
                ? undefined
                : expires instanceof Temporal.Instant
                  ? expires
                  : this.#options.clock.now().add({ milliseconds: milliseconds(expires) })
        return signUrl(address, at).toString()
    }

    // ── advancing ────────────────────────────────────────────────────────────────────────────────────────────────────

    /**
     * Advances a run once: the `workflow:advance` job. `wokeFor` is the time the advance was queued for, or null. A run
     * of a workflow the application does not register waits while the job has tries left, and fails at its last.
     */
    async advance(id: string, job: AdvanceJob, wokeFor: Temporal.Instant | null = null): Promise<void> {
        const store = this.store()
        const claim = await store.claim(id, leaseMilliseconds)
        if (claim.kind !== 'claimed') return
        const { run, lease, entries } = claim
        const workflow = this.#workflows.get(run.name)
        if (workflow === undefined) {
            const error = new UnregisteredWorkflowError(run.name, run.id)
            const now = this.#options.clock.now()
            if ((job.attempt ?? 1) < (job.maxTries ?? 1)) {
                // A deploy that has not reached this worker yet: the job is tried again, and the run waits for it.
                await store.release(id, lease, { kind: 'waiting', wakeAt: run.wakeAt }, now)
                throw error
            }
            await this.#notifyParent(run, { status: 'failed', error: error.message })
            const released = await store.release(id, lease, { kind: 'failed', error: error.message }, now)
            if (released.kind === 'lost') return
            this.#options.app.report(error, { workflow: run.name, run: run.id })
            await this.#failed(null, run, this.#restoreContext(run.context), error)
            return
        }
        const context = this.#restoreContext(run.context)
        const handle = openScope(this.#options.app, 'workflow', { signal: job.signal, ...context })
        const event: WorkflowAdvanceEvent = { run: run.id, workflow: run.name }
        let failure: { error: unknown } | null = null
        const advance = async () => {
            const ended = await this.#advance({ workflow, run, entries, lease, store, signal: job.signal, wokeFor })
            event.outcome = ended.outcome
            if (ended.outcome === 'failed') failure = { error: ended.error }
            if (ended.outcome === 'completed') {
                await this.#announce(RunCompleted.name, () => RunCompleted.dispatch({ runId: run.id, workflow: run.name }))
            }
        }
        try {
            await handle.run(() =>
                workflowAdvanceChannel.hasSubscribers ? workflowAdvanceChannel.tracePromise(advance, event) : advance(),
            )
        } finally {
            await handle.finish()
        }
        if (failure !== null) await this.#failed(workflow, run, context, (failure as { error: unknown }).error)
    }

    async #advance(claimed: Claimed): Promise<Advanced> {
        const { workflow, run, entries, lease, store, signal } = claimed
        const { clock, app } = this.#options
        const scope = currentScope()!
        const journal = new Map(entries.map((entry) => [entryKey(entry.kind, entry.name), entry]))
        let input: unknown
        try {
            input = decodePlainData(run.input)
        } catch (error) {
            return this.#release(claimed, { kind: 'failed', error: `The run's input could not be read: ${errorText(error)}` }, error)
        }
        const options = {
            workflow,
            record: run,
            journal,
            input,
            store,
            lease,
            clock,
            scope,
            signal,
            children: this.#children,
            stubs: this.#stubs.get(run.id),
        }
        const renewal = setInterval(() => {
            store
                .renew(run.id, lease, leaseMilliseconds)
                .catch((error: unknown) => app.report(error, { during: 'renewing a workflow lease' }))
        }, leaseMilliseconds / 3)
        renewal.unref()
        let first: DriveResult
        try {
            first = await drive({ ...options, check: false })
        } finally {
            clearInterval(renewal)
        }
        const driven = first.driven
        if (driven.kind === 'lost') return { outcome: 'lost', error: null }
        if (driven.kind === 'store') {
            // The job is tried again; the run waits for it, due now.
            await store.release(run.id, lease, { kind: 'waiting', wakeAt: clock.now() }, clock.now()).catch(() => {})
            throw driven.error
        }
        let ended = this.#ended(workflow, driven)
        if ((app.environment === 'local' || app.environment === 'testing') && driven.kind !== 'broken') {
            const second = await drive({ ...options, journal: new Map(journal), check: true })
            const different = this.#difference(workflow, first, second)
            if (different !== null) ended = { outcome: { kind: 'failed', error: different.message }, error: different }
        }
        return this.#release(claimed, ended.outcome, ended.error)
    }

    /** What a drive's ending saves. */
    #ended(workflow: AnyWorkflow, driven: Exclude<Driven, { kind: 'lost' | 'store' }>): { outcome: Outcome; error: unknown } {
        switch (driven.kind) {
            case 'returned':
                try {
                    return { outcome: { kind: 'completed', output: encodePlainData(driven.output ?? null) }, error: null }
                } catch (error) {
                    if (!(error instanceof NotPlainDataError)) throw error
                    const problem = new MimarError(
                        'E_WORKFLOW_OUTPUT',
                        `The workflow "${workflow.name}" returned a value that is not plain data: ${error.message} A run keeps what its workflow returns, so it is JSON values and Temporal values.`,
                    )
                    return { outcome: { kind: 'failed', error: problem.message }, error: problem }
                }
            case 'threw':
                return { outcome: { kind: 'failed', error: errorText(driven.error) }, error: driven.error }
            case 'broken':
                return { outcome: { kind: 'failed', error: driven.error.message }, error: driven.error }
            case 'suspended':
                return { outcome: { kind: 'waiting', wakeAt: driven.wakeAt }, error: null }
        }
    }

    /** The error of a check replay that did not make the same `run.*` calls as the advance, or null. */
    #difference(workflow: AnyWorkflow, first: DriveResult, second: DriveResult): WorkflowReplayError | null {
        const ending = (result: DriveResult) =>
            result.driven.kind === 'returned' ? 'returned' : result.driven.kind === 'threw' ? 'threw' : 'waited'
        const shown = (result: DriveResult) => [...result.calls, ending(result)].join(', ')
        const same =
            first.calls.length === second.calls.length &&
            first.calls.every((call, index) => call === second.calls[index]) &&
            ending(first) === ending(second)
        if (same) return null
        return new WorkflowReplayError(
            'E_WORKFLOW_NONDETERMINISTIC',
            `The workflow "${workflow.name}" made different run.* calls when it was replayed, so its code outside steps is not deterministic.\n` +
                `  Advanced: ${shown(first)}\n` +
                `  Replayed: ${shown(second)}\n` +
                'Code outside steps may decide only from the input and from what run.* calls return. Move Math.random(), reads of the system clock and state that changes into a step, or use run.random() and run.now().',
        )
    }

    /** Saves how the advance ended and gives up the lease, then queues the next advance of a waiting run. */
    async #release(claimed: Claimed, outcome: Outcome, error: unknown): Promise<Advanced> {
        const { run, lease, store, wokeFor } = claimed
        if (outcome.kind === 'completed') await this.#notifyParent(run, { status: 'completed', output: decodePlainData(outcome.output) })
        if (outcome.kind === 'failed') await this.#notifyParent(run, { status: 'failed', error: outcome.error })
        const now = this.#options.clock.now()
        const released = await store.release(run.id, lease, outcome, now)
        if (released.kind === 'lost') return { outcome: 'lost', error: null }
        if (outcome.kind === 'failed') {
            const failure = error ?? new MimarError('E_WORKFLOW_FAILED', outcome.error)
            this.#options.app.report(failure, { workflow: run.name, run: run.id })
            return { outcome: 'failed', error: failure }
        }
        if (outcome.kind === 'completed') return { outcome: 'completed', error: null }
        // An advance that was not the wake-up for its time, and waits for the same time as before, already has its next
        // advance queued: the one an earlier advance queued for that time. The store gives the time it saved, which is now
        // when a value the run waits for arrived during the advance.
        const wakeAt = released.wakeAt
        if (wakeAt === null) return { outcome: 'waiting', error: null }
        const queued =
            run.wakeAt?.equals(wakeAt) === true && Temporal.Instant.compare(wakeAt, now) > 0 && !(wokeFor?.equals(wakeAt) ?? false)
        if (!queued) await this.#schedule(run, wakeAt, now)
        return { outcome: 'waiting', error: null }
    }

    /**
     * Runs the workflow's `failed` hook, then dispatches RunFailed, in a scope with the run's context. Their errors are
     * reported, never thrown. No hook runs when the application does not register the workflow.
     */
    async #failed(
        workflow: AnyWorkflow | null,
        run: RunRecord,
        context: { values: [ContextKey<unknown>, unknown][]; hidden: [ContextKey<unknown>, unknown][] },
        failure: unknown,
    ): Promise<void> {
        const error = failure instanceof Error ? failure : new MimarError('E_WORKFLOW_FAILED', errorText(failure))
        const handle = openScope(this.#options.app, 'workflow', context)
        try {
            await handle.run(async () => {
                if (workflow?.failed != null) {
                    try {
                        await workflow.failed(decodePlainData(run.input), error)
                    } catch (hookError) {
                        this.#options.app.report(hookError, { during: `the failed() hook of the workflow "${workflow.name}"` })
                    }
                }
                await this.#announce(RunFailed.name, () =>
                    RunFailed.dispatch({ runId: run.id, workflow: run.name, error: errorText(error) }),
                )
            })
        } finally {
            await handle.finish()
        }
    }

    /** Dispatches an event of a run that ended in an advance, which has no caller to throw to: its errors are reported. */
    async #announce(event: string, dispatch: () => Promise<void>): Promise<void> {
        try {
            await dispatch()
        } catch (error) {
            this.#options.app.report(error, { during: `the listeners of the event "${event}"` })
        }
    }

    // ── inspecting ───────────────────────────────────────────────────────────────────────────────────────────────────

    /** The run with this id, with its steps, or null. */
    async find(id: string): Promise<RunInfo | null> {
        const store = this.store()
        const run = await store.find(id)
        if (run === null) return null
        const entries = await store.entries(id)
        const read = (text: string | null) => (text === null ? undefined : decodePlainData(text))
        return Object.freeze({
            ...summary(run),
            input: read(run.input),
            output: read(run.output),
            steps: entries
                .filter((entry): entry is Entry & { kind: StepRecord['kind'] } => stepKinds.includes(entry.kind))
                .map((entry) =>
                    Object.freeze({
                        kind: entry.kind,
                        name: entry.name,
                        status: entry.status,
                        tries: entry.tries,
                        output: read(entry.output),
                        error: entry.error,
                        wakeAt: entry.wakeAt,
                        startedAt: entry.startedAt,
                        finishedAt: entry.finishedAt,
                    }),
                ),
            waitingFor: [
                ...new Set(
                    entries
                        .filter((entry) => entry.status === 'pending' && (entry.kind === 'wait' || entry.kind === 'inbox'))
                        .map((entry) => (entry.kind === 'wait' ? entry.name : entry.name.replace(/ #\d+$/, ''))),
                ),
            ],
        })
    }
}

/** The journal entries `workflow.find()` lists as steps. */
const stepKinds: readonly EntryKind[] = ['step', 'sleep', 'wait', 'inbox', 'child']

/** The run that started a child run, from the child's context, or null. */
function parentOf(context: string): ParentLink | null {
    const stored = decodePlainData(context) as { parent?: ParentLink | null }
    return stored.parent ?? null
}

/** A run as `workflow.list()` gives it. */
function summary(run: RunRecord): RunSummary {
    return Object.freeze({
        id: run.id,
        name: run.name,
        status: run.status,
        error: run.error,
        attributes: run.attributes,
        attempt: run.attempt,
        wakeAt: run.wakeAt,
        startedAt: run.createdAt,
        finishedAt: run.finishedAt,
    })
}
