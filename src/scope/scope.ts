// The scope: one per unit of work (a request, a command, a job, a test). It holds the current application and what
// belongs to this unit of work, and it is how helpers such as `config()`, `resolve()` and `auth.user()` find them.
//
// This file holds the framework's only module-level state: the AsyncLocalStorage instance and the context keys by name.
import { AsyncLocalStorage } from 'node:async_hooks'
import { MimarError } from '../errors/index.ts'
import type { Clock, Key } from '../support/index.ts'

export type ScopeKind = 'request' | 'command' | 'job' | 'listener' | 'schedule' | 'workflow' | 'test' | 'boot'

/**
 * What the lower layers need from the application. The foundation's `Application` implements it; modules below the
 * foundation see only this.
 */
export interface ScopeApplication {
    /** APP_ENV: `local`, `testing`, `production`, … Development aids (checks that cost time) run in `local` and `testing`. */
    readonly environment: string
    readonly clock: Clock
    /** The default zone for `today()` and display helpers (APP_TIMEZONE). Storage is always UTC. */
    readonly timeZone: string
    resolve<T>(key: Key<T>): T
    /** Records an error without failing the unit of work: logs it with the scope's context and runs report hooks. */
    report(error: unknown, context?: Record<string, unknown>): void
}

declare const valueType: unique symbol

/** A typed key for a context value: `const currentTeam = contextKey<Team>('team')`. */
export interface ContextKey<T> {
    readonly name: string
    /** Carries `T` for the type checker only; never set. */
    readonly [valueType]?: T
}

export type Deferred = () => void | Promise<void>

export interface Scope {
    readonly app: ScopeApplication
    readonly kind: ScopeKind
    readonly signal: AbortSignal
    /** Context values: logged, and copied into jobs dispatched from this scope. */
    readonly values: Map<ContextKey<unknown>, unknown>
    /** Context values that travel with jobs but are never logged. */
    readonly hidden: Map<ContextKey<unknown>, unknown>
    /** `once()` results for this unit of work. */
    readonly memo: Map<string, Promise<unknown>>
    /** Work to run after the unit of work finishes (`defer()`). */
    readonly deferred: Deferred[]
    /** Per-scope fields owned by other modules (the request, the user, the transaction), keyed by `scopeSlot`. */
    readonly slots: ReadonlyMap<symbol, unknown>
    /** The `once()` computations running in this chain of calls, to detect a computation that waits for itself. */
    readonly computing: ReadonlySet<string>
}

const storage = new AsyncLocalStorage<Scope>()

/** Context keys by name: one key per name, so a queued job's values, restored by name, are found by the same key. */
const contextKeys = new Map<string, ContextKey<unknown>>()

/** The context key named `name`: the same key for every call with that name. */
export function contextKeyNamed<T>(name: string): ContextKey<T> {
    let key = contextKeys.get(name)
    if (key === undefined) {
        key = Object.freeze({ name })
        contextKeys.set(name, key)
    }
    return key as ContextKey<T>
}

/**
 * The abort reason of a finished scope. One frozen value, not an Error per unit of work: building an Error captures a
 * stack trace, which costs more than the rest of finishing a request.
 */
const scopeFinished = Object.freeze({ name: 'ScopeFinished', code: 'E_SCOPE_FINISHED', message: 'The unit of work has finished.' })

/** Thrown when a helper that needs an application runs outside any scope. */
export class OutsideScopeError extends MimarError {
    constructor(helper: string) {
        super(
            'E_OUTSIDE_SCOPE',
            `${helper} was called outside an application scope. Call it inside a request, command, job or test, or wrap the call in app.scope(() => ...).`,
        )
    }
}

/** The current scope, or an error naming `helper` when there is none. */
export function scope(helper = 'This helper'): Scope {
    const current = storage.getStore()
    if (current === undefined) throw new OutsideScopeError(helper)
    return current
}

/** The current scope, or `undefined`. */
export function currentScope(): Scope | undefined {
    return storage.getStore()
}

export interface OpenScopeOptions {
    /** Aborts the scope's signal from outside: a client disconnect, a route timeout, shutdown. */
    signal?: AbortSignal
    /** Context values carried in from elsewhere (a queued job restores the values of the scope that dispatched it). */
    values?: Iterable<[ContextKey<unknown>, unknown]>
    hidden?: Iterable<[ContextKey<unknown>, unknown]>
    slots?: Iterable<[symbol, unknown]>
}

/** A unit of work's scope and the means to run inside it and to finish it. */
export interface ScopeHandle {
    readonly scope: Scope
    /** Runs `work` inside the scope. */
    run<T>(work: () => T): T
    /**
     * Ends the unit of work: runs the deferred work in order (each failure is reported, none stops the others), then
     * aborts the signal. Returns once the deferred work has settled.
     */
    finish(): Promise<void>
}

/** Opens a new root scope for one unit of work of `app`. The kernels, the worker and the test harness call this. */
export function openScope(app: ScopeApplication, kind: ScopeKind, options: OpenScopeOptions = {}): ScopeHandle {
    const controller = new AbortController()
    const outside = options.signal
    const onAbort = () => controller.abort(outside?.reason)
    if (outside?.aborted) controller.abort(outside.reason)
    else outside?.addEventListener('abort', onAbort, { once: true })

    const created: Scope = {
        app,
        kind,
        signal: controller.signal,
        values: new Map(options.values),
        hidden: new Map(options.hidden),
        memo: new Map(),
        deferred: [],
        slots: new Map(options.slots),
        computing: new Set(),
    }
    let finished = false
    return {
        scope: created,
        run: (work) => storage.run(created, work),
        async finish() {
            if (finished) return
            finished = true
            outside?.removeEventListener('abort', onAbort)
            while (created.deferred.length > 0) {
                const work = created.deferred.shift()!
                try {
                    await storage.run(created, work)
                } catch (error) {
                    app.report(error, { during: 'deferred work' })
                }
            }
            controller.abort(scopeFinished)
        },
    }
}

/** Runs `work` in a child of the current scope with some fields replaced. Unchanged fields are shared with the parent. */
export function withChildScope<T>(
    changes: Partial<Pick<Scope, 'values' | 'hidden' | 'deferred' | 'slots' | 'computing'>>,
    work: () => T,
): T {
    const parent = scope()
    return storage.run({ ...parent, ...changes }, work)
}

/** Runs `work` inside `target` (a scope captured earlier). Used to restore a scope in a callback registered elsewhere. */
export function runInScope<T>(target: Scope, work: () => T): T {
    return storage.run(target, work)
}

/**
 * Captures the current scope and returns a function that runs `fn` inside it: for a callback registered on a long-lived
 * emitter created outside the scope.
 */
export function scopeBind<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
    const captured = scope('scopeBind()')
    return (...args: A) => storage.run(captured, () => fn(...args))
}

/** A typed per-scope field for another module: `const requestSlot = scopeSlot<HttpRequest>('request')`. */
export interface ScopeSlot<T> {
    readonly name: string
    get(): T | undefined
    /** The value, or an error naming `helper` when the scope does not have one. */
    require(helper: string, missing: string): T
    /** Runs `work` in a child scope where this slot holds `value`. */
    with<R>(value: T, work: () => R): R
    /** The slot's entry, for `openScope({ slots })`. */
    entry(value: T): [symbol, unknown]
}

export function scopeSlot<T>(name: string): ScopeSlot<T> {
    const id = Symbol(name)
    return Object.freeze({
        name,
        get: () => storage.getStore()?.slots.get(id) as T | undefined,
        require(helper: string, missing: string) {
            const value = scope(helper).slots.get(id)
            if (value === undefined) throw new MimarError('E_SCOPE_SLOT_MISSING', missing)
            return value as T
        },
        with<R>(value: T, work: () => R): R {
            const parent = scope()
            const slots = new Map(parent.slots)
            slots.set(id, value)
            return storage.run({ ...parent, slots }, work)
        },
        entry: (value: T): [symbol, unknown] => [id, value],
    })
}

/**
 * A workflow's handler as the engine replays it. Its code outside steps runs again on every advance, so framework I/O
 * there refuses to run: the engine sets `step` only while a step's function runs.
 */
export interface WorkflowReplay {
    /** The workflow's name, for the error. */
    readonly workflow: string
    /** The step whose function runs, where I/O belongs; null in the workflow's own code. */
    readonly step: string | null
}

/** The workflow replay the current code is part of, set by the workflow engine. */
export const workflowReplaySlot = scopeSlot<WorkflowReplay>('workflow replay')

/** What a refused call did: I/O, reading the clock, or making a random value. */
export type ReplayRefusal = 'io' | 'clock' | 'random'

/** Thrown when a workflow's code outside a step does what only a step may do. */
export class WorkflowOutsideStepError extends MimarError {
    constructor(workflow: string, did: string, kind: ReplayRefusal = 'io') {
        const why =
            kind === 'io'
                ? 'so it must not do I/O. Move it into'
                : kind === 'clock'
                  ? 'so it must not read the clock. Use await run.now(), which is recorded, or move it into'
                  : 'so it must not make random values. Use await run.random() or await run.uuid(), which are recorded, or move it into'
        super(
            'E_WORKFLOW_OUTSIDE_STEP',
            `Workflow \`${workflow}\` ${did} outside a step. Code outside steps is replayed on every advance, ${why} run.step('name', () => ...).`,
        )
    }
}

/**
 * Throws when the current code is a workflow's code outside a step: `did` completes the sentence, such as
 * `ran a database query`. Framework helpers that do I/O, read the clock or make random values call it first.
 */
export function refuseOutsideStep(did: string, kind: ReplayRefusal = 'io'): void {
    const replay = workflowReplaySlot.get()
    if (replay !== undefined && replay.step === null) throw new WorkflowOutsideStepError(replay.workflow, did, kind)
}

/** The application of the current scope. */
export function currentApplication(helper = 'application()'): ScopeApplication {
    return scope(helper).app
}

/**
 * Records an error without failing the unit of work. Inside a scope it goes to the application's reporter; outside
 * one it is written to standard error, so nothing is ever swallowed.
 */
export function report(error: unknown, context?: Record<string, unknown>): void {
    const current = storage.getStore()
    if (current !== undefined) {
        current.app.report(error, context)
        return
    }
    const text = error instanceof Error ? (error.stack ?? `${error.name}: ${error.message}`) : String(error)
    process.stderr.write(`${text}\n`)
}

/** The signed-in user, in a box the auth layer changes when someone signs in or out during the unit of work. */
export interface UserRef {
    current: unknown
}

/** The signed-in user of the current unit of work, set by the auth layer. `authenticated` and `auth.user()` read it. */
export const userSlot = scopeSlot<UserRef>('user')

/** The signed-in user of the current unit of work, or null: for modules below auth (throttling, input authorizers). */
export function currentUser(): unknown {
    return userSlot.get()?.current ?? null
}

/**
 * The URL of the current request, set by the HTTP kernel. Code below the HTTP layer reads the query string and the
 * path from it: paginators take `?page=` and point their links at the path.
 */
export const requestUrlSlot = scopeSlot<URL>('request URL')
