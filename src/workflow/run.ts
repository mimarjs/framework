// The replay engine: one drive of a workflow's handler, from the top, against the run's journal.
//
// `run.step(name, fn)` gives a recorded result at once and runs `fn` only for a step with none. When the run must stop
// (a step failed and waits for its next try, a sleep has not ended, a wait has no value yet), the call returns a promise
// that never settles: the handler is abandoned where it stands and garbage-collected, and the drive ends as suspended.
// It is never a thrown sentinel, which a `try/catch` in the handler could swallow.
//
// Sleeps and waits keep their wake times in the journal, on the application's clock, so they survive a restart: the
// next advance finds the time in the entry, not in a timer.
//
// The drive ends when the handler returns or throws, or when it is blocked: no step function runs and, after the
// microtasks have run, it has made no new `run.*` call. Blocked on a suspended call, the run waits; blocked on anything
// else (a timer, I/O the guard cannot see), the run fails, because that wait would not survive a replay.
//
// The handler runs with the scope's workflow replay slot set, so framework I/O outside a step throws; a step's function
// runs with the step named in it, where I/O is allowed. The engine's own reads and writes run in the advance's scope,
// outside the slot.
//
// A child run (`run.child()`) is a journal entry that keeps the child's id, written before the child is saved, so a
// replay never starts a second one. The parent claims a token named after the child, and the child resumes it with how
// it ended; the parent waits for that value as it waits for any other.
import diagnostics from 'node:diagnostics_channel'
import { randomBytes } from 'node:crypto'
import { runInScope, type Scope, workflowReplaySlot } from '../scope/index.ts'
import { ulid } from '../str/index.ts'
import { type Clock, type DurationInput, decodePlainData, encodePlainData, NotPlainDataError } from '../support/index.ts'
import { milliseconds } from '../time/index.ts'
import {
    ChildWorkflowError,
    InvalidWorkflowError,
    PermanentFailure,
    StepFailedError,
    StepResultError,
    StepTimeoutError,
    TokenTakenError,
    WorkflowAttributeError,
    WorkflowInputError,
    WorkflowReplayError,
} from './errors.ts'
import type { Entry, EntryKind, RunAttributes, RunRecord, Waited, WorkflowStore } from './store.ts'
import { type TokenLike, tokenKey } from './token.ts'
import { type AnyWorkflow, isWorkflow, type Workflow } from './workflow.ts'

type TemporalValue =
    | Temporal.Instant
    | Temporal.ZonedDateTime
    | Temporal.PlainDate
    | Temporal.PlainTime
    | Temporal.PlainDateTime
    | Temporal.PlainYearMonth
    | Temporal.PlainMonthDay
    | Temporal.Duration

/**
 * What a step may return: plain data (JSON values and Temporal values), or nothing. A model instance, a Date, a Map or
 * anything else with methods is a type error: the result is stored and given back as plain data on every replay. A
 * value typed `unknown`, such as a column of a database row, is checked when it is stored.
 */
export type Storable<T> = unknown extends T
    ? T
    : T extends string | number | boolean | null | undefined | void | TemporalValue
      ? T
      : T extends (...args: never[]) => unknown
        ? never
        : { [K in keyof T]: Storable<T[K]> }

/**
 * Refuses, as a type error, a step whose result is not plain data. `unknown` passes: it is also what TypeScript tries
 * first, before it reads the function's return type.
 */
export type StorableCheck<T> = unknown extends T
    ? unknown
    : [T] extends [Storable<T>]
      ? unknown
      : {
            readonly 'a step returns plain data: JSON values and Temporal values, not a model, a Date, a Map or an object with methods': never
        }

/** What a step's function receives. */
export interface StepInfo {
    readonly name: string
    /** This attempt's number, from 1. */
    readonly attempt: number
    readonly runId: string
    /** `<run id>:<step name>`: the same on every attempt, for idempotency keys sent to payment gateways and APIs. */
    readonly key: string
    /** Aborted at the step's timeout and when the worker stops. Pass it to work that can be cancelled. */
    readonly signal: AbortSignal
}

export interface StepOptions {
    /** Attempts in all. Default 3. */
    readonly tries?: number
    /** The wait before each retry: one duration, or one per retry (the last repeats). Default `['10s', '1 minute']`. */
    readonly backoff?: DurationInput | readonly DurationInput[]
    /** How long an attempt may run. Default 60 seconds. */
    readonly timeout?: DurationInput
}

export interface WaitOptions {
    /** How long to wait: past it, the wait gives null. */
    readonly timeout?: DurationInput
}

/** A token that takes many values, read in the order they arrived: `run.inbox(token)`. */
export interface Inbox<T> {
    /** The token's key. */
    readonly token: string
    /**
     * Suspends the run until the next value arrives, and gives it; with `timeout`, null when the time passes first. A
     * value that arrives after a read timed out goes to the next read.
     */
    next(): Promise<T>
    next(options: WaitOptions): Promise<T | null>
}

/** The arguments of `run.child()` after the workflow: the input, which may be left out when it takes none, then the name. */
export type ChildArgs<Input> = undefined extends Input
    ? [input?: Input, name?: string]
    : null extends Input
      ? [input?: Input, name?: string]
      : [input: Input, name?: string]

/** What a workflow's handler receives: its run. Every `run.*` call is recorded, so a replay gives the same answers. */
export interface Run {
    readonly id: string
    /** The workflow's name. */
    readonly name: string
    readonly startedAt: Temporal.Instant
    /** How many times the run has been started, from 1: retrying a failed run adds one. */
    readonly attempt: number
    /**
     * Runs `work` once and records what it returns; on every later advance gives the recorded result without running it.
     * A failing attempt is tried again after the backoff, on a later advance. Throw PermanentFailure to skip the
     * remaining tries. When the tries run out, throws StepFailedError, now and on every replay.
     */
    step<T>(name: string, work: ((step: StepInfo) => Promise<T> | T) & StorableCheck<NoInfer<T>>, options?: StepOptions): Promise<T>
    /**
     * Suspends the run for `duration`, on the application's clock. No worker holds the run meanwhile, and the sleep
     * survives a restart. Unnamed sleeps are numbered in the order the run reaches them; name a sleep that runs beside
     * other calls, or one you may move: `run.sleep('3 days', 'cooling off')`.
     */
    sleep(duration: DurationInput, name?: string): Promise<void>
    /** Suspends the run until `time`. A time that has passed goes on at once. */
    sleepUntil(time: Temporal.Instant | Temporal.ZonedDateTime, name?: string): Promise<void>
    /**
     * Suspends the run until `workflow.resume()` gives the token a value, and gives the value. The wait claims the
     * token: the run owns it until it ends, and a token another unfinished run owns fails the run. A run waits for each
     * token once; read several values with `run.inbox()`. With `timeout`, gives null when the time passes first.
     */
    waitFor<T = unknown>(token: TokenLike<T>): Promise<T>
    waitFor<T = unknown>(token: TokenLike<T>, options: WaitOptions): Promise<T | null>
    /** A token that takes many values, such as votes or replies: `const vote = await votes.next({ timeout: '5 days' })`. */
    inbox<T = unknown>(token: TokenLike<T>): Inbox<T>
    /**
     * Starts a run of another workflow, on that workflow's queue, and suspends this run until the child ends; gives what
     * the child returned. A child that fails or is cancelled throws ChildWorkflowError, now and on every replay. The child
     * starts once: a replay finds it in the journal. A child is named by its workflow; name the call when a run starts
     * one workflow more than once: `run.child(ShipParcel, { parcelId }, \`ship parcel ${parcelId}\`)`.
     */
    child<I, O>(workflow: Workflow<I, O>, ...args: ChildArgs<I>): Promise<O>
    /** The time, read once and recorded. */
    now(): Promise<Temporal.Instant>
    /** A random number from 0 up to 1, made once and recorded. */
    random(): Promise<number>
    /** A version 4 UUID, made once and recorded. */
    uuid(): Promise<string>
    /** Sets searchable labels on the run, merged with those it has. */
    setAttributes(attributes: RunAttributes): Promise<void>
}

/** What `mimar:workflow.step` publishes for each attempt of a step. */
export interface WorkflowStepEvent {
    readonly run: string
    readonly workflow: string
    readonly step: string
    readonly attempt: number
    /** How the attempt ended, set before the trace ends. */
    outcome?: 'completed' | 'retrying' | 'failed'
}

/** Traces every step attempt: subscribe with `diagnostics.tracingChannel('mimar:workflow.step')`. */
export const workflowStepChannel = diagnostics.tracingChannel<WorkflowStepEvent>('mimar:workflow.step')

/** How a drive ended. */
export type Driven =
    | { readonly kind: 'returned'; readonly output: unknown }
    | { readonly kind: 'threw'; readonly error: unknown }
    /** Blocked on suspended calls; the earliest wake time among them, or null when only a resume moves it on. */
    | { readonly kind: 'suspended'; readonly wakeAt: Temporal.Instant | null }
    /** The workflow broke a rule of replay, or waited for a token another run owns. */
    | { readonly kind: 'broken'; readonly error: WorkflowReplayError | TokenTakenError }
    /** A write under the lease was refused: the lease ran out, or the run was cancelled. */
    | { readonly kind: 'lost' }
    /** The store failed. */
    | { readonly kind: 'store'; readonly error: unknown }

/** The run that started a child, and the token the child resumes when it ends. */
export interface ParentLink {
    readonly run: string
    readonly token: string
}

/** How a child run ended: the value it resumes its parent's token with. */
export type ChildEnded =
    | { readonly status: 'completed'; readonly output: unknown }
    | { readonly status: 'failed'; readonly error: string }
    | { readonly status: 'cancelled'; readonly reason: string | null }

/** The token a parent run waits on for its child's end. */
export function childToken(run: string): string {
    return `mimar:child:${run}`
}

/** What a drive needs from the manager to start child runs. */
export interface ChildRuns {
    /** Throws when the application does not register the workflow. */
    check(workflow: AnyWorkflow): void
    /** Saves the child run with this id and queues its first advance. */
    start(child: {
        readonly workflow: AnyWorkflow
        readonly input: unknown
        readonly id: string
        readonly parent: ParentLink
    }): Promise<void>
}

export interface DriveOptions {
    readonly workflow: AnyWorkflow
    readonly record: RunRecord
    /** The run's journal by kind and name, updated as the drive records. */
    readonly journal: Map<string, Entry>
    readonly input: unknown
    readonly store: WorkflowStore
    readonly lease: string
    readonly clock: Clock
    /** The advance's scope, where the engine reads and writes. */
    readonly scope: Scope
    /** A check replay: no step function runs and nothing is written; a call with no recorded result suspends. */
    readonly check: boolean
    /** Aborted when the worker stops: given to step functions. */
    readonly signal: AbortSignal
    /** Starts child runs. */
    readonly children: ChildRuns
    /** Results a test gave for steps, by name: such a step is recorded as completed after no tries, and never runs. */
    readonly stubs?: ReadonlyMap<string, unknown> | undefined
}

export interface DriveResult {
    readonly driven: Driven
    /** The `run.*` calls in the order they were made, for the determinism check: `step "send welcome email"`. */
    readonly calls: readonly string[]
}

export const entryKey = (kind: EntryKind, name: string): string => `${kind}\u0000${name}`

const stepDefaults = { tries: 3, backoff: ['10s', '1 minute'] as readonly DurationInput[], timeout: '60s' as DurationInput }

/** A promise that never settles: what a suspended call gives the handler. */
function never<T>(): Promise<T> {
    return new Promise<T>(() => {})
}

/** The text an error is stored as. */
export function errorText(error: unknown): string {
    if (error instanceof Error) return error.message === '' ? error.name : error.message
    return String(error)
}

/** What a step function or the handler returned, as stored text; undefined is stored as null and read back as undefined. */
function storedValue(value: unknown): string | null {
    return value === undefined ? null : encodePlainData(value)
}

function readValue(text: string | null): unknown {
    return text === null ? undefined : decodePlainData(text)
}

function stepOptions(workflow: string, step: string, options: StepOptions): { tries: number; backoff: number[]; timeout: number } {
    const problem = (detail: string) => new InvalidWorkflowError(`The step "${step}" of the workflow "${workflow}" ${detail}`)
    const tries = options.tries ?? stepDefaults.tries
    if (!Number.isInteger(tries) || tries < 1) throw problem(`has tries: ${tries}. Use a whole number of at least 1.`)
    const duration = (option: string, value: DurationInput) => {
        let ms: number
        try {
            ms = milliseconds(value)
        } catch (error) {
            throw problem(`has ${option} ${JSON.stringify(String(value))}, which is not a duration: ${(error as Error).message}`)
        }
        if (!(ms >= 0)) throw problem(`has a negative ${option}.`)
        return ms
    }
    const backoffInput = options.backoff ?? stepDefaults.backoff
    const backoff = (Array.isArray(backoffInput) ? backoffInput : [backoffInput]).map((item) => duration('backoff', item as DurationInput))
    if (backoff.length === 0) throw problem('has an empty backoff list. Give at least one duration.')
    const timeout = duration('timeout', options.timeout ?? stepDefaults.timeout)
    if (timeout === 0) throw problem("has a timeout of zero. Give it time to run: timeout: '60s'.")
    return { tries, backoff, timeout }
}

/** A duration a sleep or wait was given, in milliseconds: never negative. */
function durationOf(workflow: string, call: string, value: DurationInput): number {
    let ms: number
    try {
        ms = milliseconds(value)
    } catch (error) {
        throw new InvalidWorkflowError(
            `${call} of the workflow "${workflow}" was given ${JSON.stringify(String(value))}, which is not a duration: ${(error as Error).message}`,
        )
    }
    if (!(ms >= 0)) throw new InvalidWorkflowError(`${call} of the workflow "${workflow}" was given a negative duration.`)
    return ms
}

/** Checks attributes a store can keep: keys of up to 64 characters, values strings, finite numbers or booleans. */
export function checkAttributes(attributes: unknown): RunAttributes {
    if (attributes === null || typeof attributes !== 'object' || Array.isArray(attributes)) {
        throw new WorkflowAttributeError('Attributes are an object of labels: { plan: "pro", userId: 42 }.')
    }
    for (const [key, value] of Object.entries(attributes)) {
        if (key === '' || key.length > 64) {
            throw new WorkflowAttributeError(`The attribute ${JSON.stringify(key)} needs a name of 1 to 64 characters.`)
        }
        const kind = typeof value
        if (!(kind === 'string' || kind === 'boolean' || (kind === 'number' && Number.isFinite(value)))) {
            throw new WorkflowAttributeError(
                `The attribute "${key}" is ${value === null ? 'null' : kind}. Attributes are strings, finite numbers or booleans.`,
            )
        }
        if (JSON.stringify(value).length > 255) {
            throw new WorkflowAttributeError(
                `The attribute "${key}" is longer than 255 characters. Attributes are short labels to search by.`,
            )
        }
    }
    return Object.freeze({ ...(attributes as RunAttributes) })
}

/** The error a child entry that failed replays. */
function childError(entry: Entry): ChildWorkflowError {
    const stored = readValue(entry.output) as { run: string; workflow: string; status: 'failed' | 'cancelled'; reason: string | null }
    return new ChildWorkflowError(stored.workflow, stored.run, stored.status, stored.reason)
}

/** One drive of the handler. */
class Drive {
    readonly #options: DriveOptions
    readonly #workflow: string
    readonly calls: string[] = []
    /** The kinds and names reached in this drive, to refuse a name used twice. */
    readonly #reached = new Set<string>()
    readonly #counters = { now: 0, random: 0, uuid: 0, sleep: 0 }
    /** Calls handed to the handler that have not settled, by description: running and suspended ones. */
    readonly #pending = new Map<number, string>()
    #nextCall = 0
    /** Step functions and engine writes in progress. */
    #busy = 0
    /** Stops each step function in progress: aborts its signal and gives up waiting for it. */
    readonly #stops = new Set<(reason: unknown) => void>()
    /** The wake times of suspended calls; null for one that only a resume moves on. */
    readonly #suspended: (Temporal.Instant | null)[] = []
    #returned = false
    #ending: Driven | null = null
    #checking = false
    #attributes: RunAttributes
    #lastPassed: string | null = null
    #resolve: ((result: DriveResult) => void) | null = null

    constructor(options: DriveOptions) {
        this.#options = options
        this.#workflow = options.workflow.name
        this.#attributes = options.record.attributes
    }

    run(): Promise<DriveResult> {
        return new Promise<DriveResult>((resolve) => {
            this.#resolve = resolve
            const handle = this.#facade()
            const { workflow, input, scope } = this.#options
            const handled = runInScope(scope, () =>
                workflowReplaySlot.with({ workflow: this.#workflow, run: this.#options.record.id, step: null }, () =>
                    Promise.resolve().then(() => workflow.handler(handle, input)),
                ),
            )
            handled.then(
                (output) => {
                    this.#returned = true
                    const left = this.#pending.values().next()
                    if (!left.done) {
                        this.#end({
                            kind: 'broken',
                            error: new WorkflowReplayError(
                                'E_WORKFLOW_RACE',
                                `The workflow "${this.#workflow}" returned while ${left.value} had not finished. Await every run.* call; to run steps side by side, await Promise.all([...]), not Promise.race().`,
                            ),
                        })
                    } else {
                        this.#end({ kind: 'returned', output })
                    }
                },
                (error: unknown) => {
                    this.#returned = true
                    this.#end({ kind: 'threw', error })
                },
            )
            this.#idle()
        })
    }

    /** Ends the drive with `ending` (the first one counts), once no step function or write is in progress. */
    #end(ending: Driven): void {
        this.#ending ??= ending
        // A broken drive stops its step functions: one may wait on a run.* call made inside it, which never settles.
        if (this.#ending.kind === 'broken') for (const stop of this.#stops) stop(this.#ending.error)
        this.#finish()
    }

    #finish(): void {
        if (this.#ending === null || this.#busy > 0 || this.#resolve === null) return
        const resolve = this.#resolve
        this.#resolve = null
        resolve({ driven: this.#ending, calls: this.calls })
    }

    get #done(): boolean {
        return this.#ending !== null
    }

    /**
     * Looks, after the microtasks have run, whether the handler is blocked: no step function or write in progress, not
     * returned, and no new call. Then it waits on suspended calls, or on something that is not a `run.*` call.
     */
    #idle(): void {
        if (this.#checking || this.#done) return
        this.#checking = true
        setImmediate(() => {
            this.#checking = false
            if (this.#done || this.#busy > 0 || this.#returned) return
            if (this.#suspended.length > 0) {
                const times = this.#suspended.filter((time): time is Temporal.Instant => time !== null)
                const wakeAt =
                    times.length === 0
                        ? null
                        : times.reduce((earliest, time) => (Temporal.Instant.compare(time, earliest) < 0 ? time : earliest))
                this.#end({ kind: 'suspended', wakeAt })
                return
            }
            const after = this.#lastPassed === null ? 'before its first run.* call' : `after ${this.#lastPassed}`
            this.#end({
                kind: 'broken',
                error: new WorkflowReplayError(
                    'E_WORKFLOW_AWAITED_OUTSIDE',
                    `The workflow "${this.#workflow}" awaited something that is not a run.* call, ${after}. Code outside steps runs again on every advance and cannot wait for timers or I/O: move the work into run.step('name', () => ...).`,
                ),
            })
        })
    }

    /** Marks a call handed to the handler as unsettled until `promise` settles; gives `promise`. */
    #track<T>(description: string, promise: Promise<T>): Promise<T> {
        const call = this.#nextCall++
        this.#pending.set(call, description)
        const settle = () => {
            this.#pending.delete(call)
            this.#lastPassed = description
        }
        return promise.then(
            (value) => {
                settle()
                return value
            },
            (error: unknown) => {
                settle()
                throw error
            },
        )
    }

    /** Suspends the handler where it stands: the call never settles, and the drive waits until `wakeAt`. */
    #suspend<T>(description: string, wakeAt: Temporal.Instant | null): Promise<T> {
        this.#pending.set(this.#nextCall++, description)
        this.#suspended.push(wakeAt)
        this.#idle()
        return never()
    }

    /** Breaks the run with a rule of replay; the call never settles, so the handler cannot catch it. */
    #break<T>(code: string, message: string): Promise<T> {
        this.#end({ kind: 'broken', error: new WorkflowReplayError(code, message) })
        return never()
    }

    /** Runs engine work in the advance's scope, counted as in progress. */
    async #busyWith<T>(work: () => Promise<T>): Promise<T> {
        this.#busy += 1
        try {
            return await runInScope(this.#options.scope, work)
        } finally {
            this.#busy -= 1
            if (this.#done) this.#finish()
            else this.#idle()
        }
    }

    /** Records an entry under the lease. False ends the drive: the lease was lost, or the store failed. */
    async #write(entry: Entry): Promise<boolean> {
        const { store, record, lease, journal } = this.#options
        let saved: boolean
        try {
            saved = await store.record(record.id, lease, entry)
        } catch (error) {
            this.#end({ kind: 'store', error })
            return false
        }
        if (!saved) {
            this.#end({ kind: 'lost' })
            return false
        }
        journal.set(entryKey(entry.kind, entry.name), entry)
        return true
    }

    #reach(kind: EntryKind, name: string, call: string): boolean {
        const key = entryKey(kind, name)
        this.calls.push(call)
        if (this.#reached.has(key)) return false
        this.#reached.add(key)
        return true
    }

    /** Refuses a `run.*` call from inside a step's function. */
    #nested(call: string): string | null {
        const step = workflowReplaySlot.get()?.step ?? null
        return step === null
            ? null
            : `The workflow "${this.#workflow}" called ${call} inside the step "${step}". Steps cannot be nested: make every run.* call from the workflow's own code.`
    }

    step<T>(name: string, work: (step: StepInfo) => Promise<T> | T, options: StepOptions = {}): Promise<T> {
        if (typeof name !== 'string' || name === '' || name.length > 255) {
            throw new InvalidWorkflowError(
                `A step of the workflow "${this.#workflow}" needs a name of 1 to 255 characters: run.step('send welcome email', () => …), not ${JSON.stringify(name)}.`,
            )
        }
        if (typeof work !== 'function') {
            throw new InvalidWorkflowError(
                `The step "${name}" of the workflow "${this.#workflow}" has no function: run.step('${name}', () => …).`,
            )
        }
        const settings = stepOptions(this.#workflow, name, options)
        const nested = this.#nested(`run.step('${name}')`)
        if (nested !== null) return this.#break('E_WORKFLOW_NESTED_STEP', nested)
        if (this.#done) return never()
        const description = `run.step('${name}')`
        if (!this.#reach('step', name, `step "${name}"`)) {
            return this.#break(
                'E_WORKFLOW_DUPLICATE_STEP',
                `The workflow "${this.#workflow}" reached the step "${name}" twice. A step's name is the identity of its stored result, so each step needs its own name.`,
            )
        }
        const entry = this.#options.journal.get(entryKey('step', name))
        if (entry?.status === 'completed') return this.#track(description, Promise.resolve(readValue(entry.output) as T))
        if (entry?.status === 'failed') {
            return this.#track(description, Promise.reject(new StepFailedError(name, entry.tries, entry.error ?? '')))
        }
        if (this.#options.check) return this.#suspend(description, null)
        const stubs = this.#options.stubs
        if (entry === undefined && stubs?.has(name) === true) return this.#stubbed(name, description, stubs.get(name)) as Promise<T>
        const now = this.#options.clock.now()
        if (entry?.status === 'pending' && entry.wakeAt !== null && Temporal.Instant.compare(entry.wakeAt, now) > 0) {
            return this.#suspend(description, entry.wakeAt)
        }
        // The worker is stopping: no new attempt starts, and the next advance takes the step up.
        if (this.#options.signal.aborted) return this.#suspend(description, now)
        const call = this.#nextCall++
        this.#pending.set(call, description)
        return this.#busyWith(() => this.#attempt(name, work, settings, entry ?? null)).then((result) => {
            if (result.kind === 'suspend') {
                this.#suspended.push(result.wakeAt)
                return never<T>()
            }
            if (result.kind === 'stopped') return never<T>()
            this.#pending.delete(call)
            this.#lastPassed = description
            if (result.kind === 'failed') throw result.error
            return result.value as T
        })
    }

    /** A step a test gave a result for: recorded as completed after no tries, without running its function. */
    #stubbed(name: string, description: string, value: unknown): Promise<unknown> {
        const now = this.#options.clock.now()
        const output = storedValue(value)
        const call = this.#nextCall++
        this.#pending.set(call, description)
        const entry: Entry = {
            kind: 'step',
            name,
            status: 'completed',
            tries: 0,
            output,
            error: null,
            wakeAt: null,
            startedAt: now,
            finishedAt: now,
        }
        return this.#busyWith(() => this.#write(entry)).then((saved) => {
            if (!saved) return never<unknown>()
            this.#pending.delete(call)
            this.#lastPassed = description
            return readValue(output)
        })
    }

    async #attempt(
        name: string,
        work: (step: StepInfo) => unknown,
        settings: { tries: number; backoff: number[]; timeout: number },
        entry: Entry | null,
    ): Promise<
        | { kind: 'value'; value: unknown }
        | { kind: 'failed'; error: StepFailedError }
        | { kind: 'suspend'; wakeAt: Temporal.Instant }
        | { kind: 'stopped' }
    > {
        const { record, clock } = this.#options
        const tries = (entry?.tries ?? 0) + 1
        const startedAt = entry?.startedAt ?? clock.now()
        const event: WorkflowStepEvent = { run: record.id, workflow: this.#workflow, step: name, attempt: tries }
        const attempt = async () => {
            const result = await this.#call(name, work, tries, settings.timeout)
            if (this.#ending?.kind === 'broken') return { kind: 'stopped' as const }
            if (result.ok) {
                let output: string | null
                try {
                    output = storedValue(result.value)
                } catch (error) {
                    if (!(error instanceof NotPlainDataError)) throw error
                    return this.#failure(event, name, tries, settings, startedAt, new StepResultError(this.#workflow, name, error), true)
                }
                event.outcome = 'completed'
                const saved = await this.#write({
                    kind: 'step',
                    name,
                    status: 'completed',
                    tries,
                    output,
                    error: null,
                    wakeAt: null,
                    startedAt,
                    finishedAt: clock.now(),
                })
                // The value as a replay gives it, so the first run and every replay see the same thing.
                return saved ? { kind: 'value' as const, value: readValue(output) } : { kind: 'stopped' as const }
            }
            return this.#failure(event, name, tries, settings, startedAt, result.error, result.error instanceof PermanentFailure)
        }
        return workflowStepChannel.hasSubscribers ? workflowStepChannel.tracePromise(attempt, event) : attempt()
    }

    async #failure(
        event: WorkflowStepEvent,
        name: string,
        tries: number,
        settings: { tries: number; backoff: number[] },
        startedAt: Temporal.Instant,
        error: unknown,
        permanent: boolean,
    ): Promise<{ kind: 'failed'; error: StepFailedError } | { kind: 'suspend'; wakeAt: Temporal.Instant } | { kind: 'stopped' }> {
        const { clock } = this.#options
        const reason = errorText(error)
        const now = clock.now()
        if (permanent || tries >= settings.tries) {
            event.outcome = 'failed'
            const saved = await this.#write({
                kind: 'step',
                name,
                status: 'failed',
                tries,
                output: null,
                error: reason,
                wakeAt: null,
                startedAt,
                finishedAt: now,
            })
            return saved ? { kind: 'failed', error: new StepFailedError(name, tries, reason) } : { kind: 'stopped' }
        }
        event.outcome = 'retrying'
        const wait = settings.backoff[Math.min(tries - 1, settings.backoff.length - 1)] ?? 0
        const wakeAt = now.add({ milliseconds: wait })
        const saved = await this.#write({
            kind: 'step',
            name,
            status: 'pending',
            tries,
            output: null,
            error: reason,
            wakeAt,
            startedAt,
            finishedAt: null,
        })
        return saved ? { kind: 'suspend', wakeAt } : { kind: 'stopped' }
    }

    /** Calls a step's function once, within its timeout, in the advance's scope with the step named in the replay slot. */
    async #call(
        name: string,
        work: (step: StepInfo) => unknown,
        tries: number,
        timeout: number,
    ): Promise<{ ok: true; value: unknown } | { ok: false; error: unknown }> {
        const { record, signal } = this.#options
        const controller = new AbortController()
        const onStop = () => controller.abort(signal.reason)
        if (signal.aborted) controller.abort(signal.reason)
        else signal.addEventListener('abort', onStop, { once: true })
        const info: StepInfo = Object.freeze({
            name,
            attempt: tries,
            runId: record.id,
            key: `${record.id}:${name}`,
            signal: controller.signal,
        })
        let timer: ReturnType<typeof setTimeout> | undefined
        let stop: (reason: unknown) => void = () => {}
        const late = new Promise<{ ok: false; error: unknown }>((resolve) => {
            stop = (reason) => {
                controller.abort(reason)
                resolve({ ok: false, error: reason })
            }
            timer = setTimeout(() => stop(new StepTimeoutError(name, timeout)), timeout)
        })
        this.#stops.add(stop)
        const called = workflowReplaySlot
            .with({ workflow: this.#workflow, run: record.id, step: name }, () => Promise.resolve().then(() => work(info)))
            .then(
                (value) => ({ ok: true as const, value }),
                (error: unknown) => ({ ok: false as const, error }),
            )
        try {
            return await Promise.race([called, late])
        } finally {
            clearTimeout(timer)
            this.#stops.delete(stop)
            signal.removeEventListener('abort', onStop)
        }
    }

    /** `run.sleep()` and `run.sleepUntil()`: `wake` gives the wake time from the time the sleep is first reached. */
    sleep(call: string, wake: (now: Temporal.Instant) => Temporal.Instant, given: string | undefined): Promise<void> {
        if (given !== undefined && (typeof given !== 'string' || given === '' || given.length > 255)) {
            throw new InvalidWorkflowError(
                `A sleep of the workflow "${this.#workflow}" needs a name of 1 to 255 characters: ${call.slice(0, -1)}'3 days', 'cooling off'), not ${JSON.stringify(given)}.`,
            )
        }
        const nested = this.#nested(call)
        if (nested !== null) return this.#break('E_WORKFLOW_NESTED_STEP', nested)
        if (this.#done) return never()
        const name = given ?? String(++this.#counters.sleep)
        const description = given === undefined ? `${call} #${name}` : `${call} "${name}"`
        if (!this.#reach('sleep', name, `sleep "${name}"`)) {
            return this.#break(
                'E_WORKFLOW_DUPLICATE_SLEEP',
                `The workflow "${this.#workflow}" reached the sleep "${name}" twice. A sleep's name is the identity of its stored wake time, so each named sleep needs its own name.`,
            )
        }
        const { journal, clock, check } = this.#options
        const entry = journal.get(entryKey('sleep', name))
        if (entry?.status === 'completed') return this.#track(description, Promise.resolve())
        if (check) return this.#suspend(description, null)
        const now = clock.now()
        const wakeAt = entry?.wakeAt ?? wake(now)
        const due = Temporal.Instant.compare(wakeAt, now) <= 0
        // A sleep reached before keeps the wake time it was first given; only its end is written.
        if (entry !== undefined && !due) return this.#suspend(description, wakeAt)
        const sleeping = this.#nextCall++
        this.#pending.set(sleeping, description)
        const written: Entry = {
            kind: 'sleep',
            name,
            status: due ? 'completed' : 'pending',
            tries: 1,
            output: null,
            error: null,
            wakeAt,
            startedAt: entry?.startedAt ?? now,
            finishedAt: due ? now : null,
        }
        return this.#busyWith(() => this.#write(written)).then((saved) => {
            if (!saved) return never<void>()
            if (!due) {
                this.#suspended.push(wakeAt)
                return never<void>()
            }
            this.#pending.delete(sleeping)
            this.#lastPassed = description
        })
    }

    /**
     * A wait for a token's value: `run.waitFor()` (kind `wait`, named by the token, reading value 1) or one read of an
     * inbox (kind `inbox`, named by the token and the read's number, reading the value after those it received).
     */
    wait(
        kind: 'wait' | 'inbox',
        name: string,
        token: string,
        number: number,
        timeout: number | null,
        description: string,
    ): Promise<unknown> {
        const nested = this.#nested(description)
        if (nested !== null) return this.#break('E_WORKFLOW_NESTED_STEP', nested)
        if (this.#done) return never()
        if (!this.#reach(kind, name, `${kind} "${name}"`)) {
            return this.#break(
                'E_WORKFLOW_DUPLICATE_WAIT',
                kind === 'wait'
                    ? `The workflow "${this.#workflow}" waited for the token "${token}" twice. A run waits for each token once: read several values with run.inbox(token).`
                    : `The workflow "${this.#workflow}" read the inbox "${token}" from two inboxes. Open each token's inbox once, and read it with next().`,
            )
        }
        const entry = this.#options.journal.get(entryKey(kind, name))
        if (entry?.status === 'completed') {
            return this.#track(description, Promise.resolve(entry.output === null ? null : readValue(entry.output)))
        }
        if (this.#options.check) return this.#suspend(description, null)
        const call = this.#nextCall++
        this.#pending.set(call, description)
        return this.#busyWith(() => this.#waitOnce(kind, name, token, number, timeout, entry ?? null)).then((result) => {
            if (result.kind === 'suspend') {
                this.#suspended.push(result.wakeAt)
                return never<unknown>()
            }
            if (result.kind === 'stopped') return never<unknown>()
            this.#pending.delete(call)
            this.#lastPassed = description
            return result.value
        })
    }

    async #waitOnce(
        kind: 'wait' | 'inbox',
        name: string,
        token: string,
        number: number,
        timeout: number | null,
        entry: Entry | null,
    ): Promise<{ kind: 'value'; value: unknown } | { kind: 'suspend'; wakeAt: Temporal.Instant | null } | { kind: 'stopped' }> {
        const { store, record, lease, clock } = this.#options
        const now = clock.now()
        // The deadline is set when the wait is first reached, and kept in its entry.
        const pending: Entry = entry ?? {
            kind,
            name,
            status: 'pending',
            tries: 1,
            output: null,
            error: null,
            wakeAt: timeout === null ? null : now.add({ milliseconds: timeout }),
            startedAt: now,
            finishedAt: null,
        }
        if (entry === null && !(await this.#write(pending))) return { kind: 'stopped' }
        let waited: Waited
        try {
            waited = await store.wait(record.id, lease, token, number)
        } catch (error) {
            this.#end({ kind: 'store', error })
            return { kind: 'stopped' }
        }
        if (waited.kind === 'lost') {
            this.#end({ kind: 'lost' })
            return { kind: 'stopped' }
        }
        if (waited.kind === 'taken') {
            this.#end({ kind: 'broken', error: new TokenTakenError(this.#workflow, 'waits for', token, waited.owner) })
            return { kind: 'stopped' }
        }
        let output: string | null = null
        if (waited.kind === 'value') {
            output = waited.value
        } else {
            if (pending.wakeAt === null || Temporal.Instant.compare(pending.wakeAt, now) > 0)
                return { kind: 'suspend', wakeAt: pending.wakeAt }
            // The time passed first: the run stops waiting, and a value that arrives later goes to the next read.
            let stopped: boolean
            try {
                stopped = await store.stopWaiting(record.id, lease, token)
            } catch (error) {
                this.#end({ kind: 'store', error })
                return { kind: 'stopped' }
            }
            if (!stopped) {
                this.#end({ kind: 'lost' })
                return { kind: 'stopped' }
            }
        }
        const saved = await this.#write({ ...pending, status: 'completed', output, finishedAt: clock.now() })
        return saved ? { kind: 'value', value: output === null ? null : readValue(output) } : { kind: 'stopped' }
    }

    /** `run.child()`: the child starts once, its id kept in the journal, and the run waits for its end through a token. */
    child(workflow: AnyWorkflow, input: unknown, given: string | undefined): Promise<unknown> {
        if (!isWorkflow(workflow)) {
            throw new InvalidWorkflowError(
                `run.child() of the workflow "${this.#workflow}" takes a workflow made by defineWorkflow(): run.child(ShipOrder, { orderId }).`,
            )
        }
        const name = given ?? workflow.name
        if (typeof name !== 'string' || name === '' || name.length > 255) {
            throw new InvalidWorkflowError(
                `A child of the workflow "${this.#workflow}" needs a name of 1 to 255 characters: run.child(ShipOrder, { orderId }, 'ship order'), not ${JSON.stringify(name)}.`,
            )
        }
        try {
            encodePlainData(input ?? null)
        } catch (error) {
            if (error instanceof NotPlainDataError) throw new WorkflowInputError(workflow.name, error)
            throw error
        }
        this.#options.children.check(workflow)
        const description = `run.child('${name}')`
        const nested = this.#nested(description)
        if (nested !== null) return this.#break('E_WORKFLOW_NESTED_STEP', nested)
        if (this.#done) return never()
        if (!this.#reach('child', name, `child "${name}"`)) {
            return this.#break(
                'E_WORKFLOW_DUPLICATE_CHILD',
                `The workflow "${this.#workflow}" reached the child "${name}" twice. A child's name is the identity of its run in the journal, so a run that starts one workflow more than once names each call: run.child(${workflow.name}, input, 'a name of its own').`,
            )
        }
        const entry = this.#options.journal.get(entryKey('child', name))
        if (entry?.status === 'completed') {
            return this.#track(description, Promise.resolve((readValue(entry.output) as { output?: unknown }).output ?? null))
        }
        if (entry?.status === 'failed') return this.#track(description, Promise.reject(childError(entry)))
        if (this.#options.check) return this.#suspend(description, null)
        const call = this.#nextCall++
        this.#pending.set(call, description)
        return this.#busyWith(() => this.#childOnce(workflow, input, name, entry ?? null)).then((result) => {
            if (result.kind === 'suspend') {
                this.#suspended.push(null)
                return never<unknown>()
            }
            if (result.kind === 'stopped') return never<unknown>()
            this.#pending.delete(call)
            this.#lastPassed = description
            if (result.kind === 'failed') throw result.error
            return result.value
        })
    }

    async #childOnce(
        workflow: AnyWorkflow,
        input: unknown,
        name: string,
        entry: Entry | null,
    ): Promise<
        { kind: 'value'; value: unknown } | { kind: 'failed'; error: ChildWorkflowError } | { kind: 'suspend' } | { kind: 'stopped' }
    > {
        const { store, record, lease, clock } = this.#options
        const now = clock.now()
        // The child's id is saved before the child, so a replay never starts a second one; an advance that stopped
        // between the two saves the child on the next advance.
        const pending: Entry = entry ?? {
            kind: 'child',
            name,
            status: 'pending',
            tries: 1,
            output: encodePlainData({ run: ulid(now.epochMilliseconds), workflow: workflow.name }),
            error: null,
            wakeAt: null,
            startedAt: now,
            finishedAt: null,
        }
        if (entry === null && !(await this.#write(pending))) return { kind: 'stopped' }
        const child = readValue(pending.output) as { run: string; workflow: string }
        const token = childToken(child.run)
        // The run claims the child's token before the child exists, so the child's end cannot come before the run owns it.
        let waited: Waited
        try {
            waited = await store.wait(record.id, lease, token, 1)
        } catch (error) {
            this.#end({ kind: 'store', error })
            return { kind: 'stopped' }
        }
        if (waited.kind === 'lost') {
            this.#end({ kind: 'lost' })
            return { kind: 'stopped' }
        }
        if (waited.kind === 'taken') {
            this.#end({ kind: 'broken', error: new TokenTakenError(this.#workflow, 'waits for', token, waited.owner) })
            return { kind: 'stopped' }
        }
        if (waited.kind === 'waiting') {
            try {
                if ((await store.find(child.run)) === null) {
                    await this.#options.children.start({ workflow, input, id: child.run, parent: { run: record.id, token } })
                }
            } catch (error) {
                this.#end({ kind: 'store', error })
                return { kind: 'stopped' }
            }
            return { kind: 'suspend' }
        }
        const ended = decodePlainData(waited.value) as ChildEnded
        const finishedAt = clock.now()
        if (ended.status === 'completed') {
            const output = encodePlainData({ ...child, output: ended.output ?? null })
            const saved = await this.#write({ ...pending, status: 'completed', output, finishedAt })
            return saved ? { kind: 'value', value: ended.output ?? null } : { kind: 'stopped' }
        }
        const reason = ended.status === 'failed' ? ended.error : ended.reason
        const failed: Entry = {
            ...pending,
            status: 'failed',
            output: encodePlainData({ ...child, status: ended.status, reason }),
            error: new ChildWorkflowError(child.workflow, child.run, ended.status, reason).message,
            finishedAt,
        }
        const saved = await this.#write(failed)
        return saved ? { kind: 'failed', error: childError(failed) } : { kind: 'stopped' }
    }

    /** `run.inbox(token)`: reads numbered in order, each reading the value after those the reads before it received. */
    inbox(token: string): Inbox<unknown> {
        const state = { reads: 0, received: 0, reading: false }
        const next = (options?: WaitOptions): Promise<unknown> => {
            const call = `run.inbox('${token}').next()`
            const timeout = options?.timeout === undefined ? null : durationOf(this.#workflow, call, options.timeout)
            if (state.reading) {
                return this.#break(
                    'E_WORKFLOW_INBOX_READ',
                    `The workflow "${this.#workflow}" read the inbox "${token}" again before its last read finished. Await each next() before the next one.`,
                )
            }
            if (state.reads > 0) {
                const previous = this.#options.journal.get(entryKey('inbox', `${token} #${state.reads}`))
                if (previous?.status === 'completed' && previous.output !== null) state.received += 1
            }
            state.reads += 1
            state.reading = true
            const name = `${token} #${state.reads}`
            return this.wait('inbox', name, token, state.received + 1, timeout, `${call} #${state.reads}`).then((value) => {
                state.reading = false
                return value
            })
        }
        return Object.freeze({ token, next }) as Inbox<unknown>
    }

    /** A value made once and recorded: `run.now()`, `run.random()`, `run.uuid()`. */
    #remember<T>(kind: 'now' | 'random' | 'uuid', make: () => T, read: (stored: unknown) => T): Promise<T> {
        const nested = this.#nested(`run.${kind}()`)
        if (nested !== null) return this.#break('E_WORKFLOW_NESTED_STEP', nested)
        if (this.#done) return never()
        this.#counters[kind] += 1
        const name = String(this.#counters[kind])
        const description = `run.${kind}() #${name}`
        this.#reach(kind, name, description)
        const entry = this.#options.journal.get(entryKey(kind, name))
        if (entry?.status === 'completed') return this.#track(description, Promise.resolve(read(readValue(entry.output))))
        if (this.#options.check) return this.#suspend(description, null)
        const value = make()
        const now = this.#options.clock.now()
        const call = this.#nextCall++
        this.#pending.set(call, description)
        return this.#busyWith(() =>
            this.#write({
                kind,
                name,
                status: 'completed',
                tries: 1,
                output: storedValue(value),
                error: null,
                wakeAt: null,
                startedAt: now,
                finishedAt: now,
            }),
        ).then((saved) => {
            if (!saved) return never<T>()
            this.#pending.delete(call)
            this.#lastPassed = description
            return value
        })
    }

    setAttributes(attributes: RunAttributes): Promise<void> {
        const nested = this.#nested('run.setAttributes()')
        if (nested !== null) return this.#break('E_WORKFLOW_NESTED_STEP', nested)
        if (this.#done) return never()
        const checked = checkAttributes(attributes)
        this.calls.push('run.setAttributes()')
        const merged = { ...this.#attributes, ...checked }
        const same =
            Object.keys(merged).length === Object.keys(this.#attributes).length &&
            Object.entries(merged).every(([key, value]) => this.#attributes[key] === value)
        if (same || this.#options.check) return this.#track('run.setAttributes()', Promise.resolve())
        this.#attributes = merged
        const { store, record, lease } = this.#options
        const call = this.#nextCall++
        this.#pending.set(call, 'run.setAttributes()')
        return this.#busyWith(async () => {
            try {
                if (await store.setAttributes(record.id, lease, merged)) return true
                this.#end({ kind: 'lost' })
            } catch (error) {
                this.#end({ kind: 'store', error })
            }
            return false
        }).then((saved) => {
            if (!saved) return never<void>()
            this.#pending.delete(call)
            this.#lastPassed = 'run.setAttributes()'
        })
    }

    /** The `run` the handler receives. */
    #facade(): Run {
        const { record } = this.#options
        return Object.freeze({
            id: record.id,
            name: record.name,
            startedAt: record.createdAt,
            attempt: record.attempt,
            step: <T>(name: string, work: (step: StepInfo) => Promise<T> | T, options?: StepOptions) => this.step(name, work, options),
            sleep: (duration: DurationInput, name?: string) => {
                const ms = durationOf(this.#workflow, 'run.sleep()', duration)
                return this.sleep('run.sleep()', (now) => now.add({ milliseconds: ms }), name)
            },
            sleepUntil: (time: Temporal.Instant | Temporal.ZonedDateTime, name?: string) => {
                if (!(time instanceof Temporal.Instant || time instanceof Temporal.ZonedDateTime)) {
                    throw new InvalidWorkflowError(
                        `run.sleepUntil() of the workflow "${this.#workflow}" takes a Temporal.Instant or a Temporal.ZonedDateTime.`,
                    )
                }
                const until = time instanceof Temporal.ZonedDateTime ? time.toInstant() : time
                return this.sleep('run.sleepUntil()', () => until, name)
            },
            waitFor: (token: TokenLike<unknown>, options?: WaitOptions) => {
                const key = tokenKey(token, `run.waitFor() of the workflow "${this.#workflow}"`)
                const call = `run.waitFor('${key}')`
                const timeout = options?.timeout === undefined ? null : durationOf(this.#workflow, call, options.timeout)
                return this.wait('wait', key, key, 1, timeout, call)
            },
            inbox: (token: TokenLike<unknown>) => this.inbox(tokenKey(token, `run.inbox() of the workflow "${this.#workflow}"`)),
            child: (workflow: AnyWorkflow, input: unknown, name?: string) => this.child(workflow, input, name),
            now: () =>
                this.#remember(
                    'now',
                    () => this.#options.clock.now(),
                    (stored) => stored as Temporal.Instant,
                ),
            random: () =>
                this.#remember(
                    'random',
                    () => randomBytes(6).readUIntBE(0, 6) / 2 ** 48,
                    (stored) => stored as number,
                ),
            uuid: () =>
                this.#remember(
                    'uuid',
                    () => crypto.randomUUID(),
                    (stored) => stored as string,
                ),
            setAttributes: (attributes: RunAttributes) => this.setAttributes(attributes),
        }) as Run
    }
}

/** Drives a workflow's handler once against the run's journal. */
export function drive(options: DriveOptions): Promise<DriveResult> {
    return new Drive(options).run()
}
