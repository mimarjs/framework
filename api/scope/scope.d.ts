import { MimarError } from '../errors/index.ts';
import type { Clock, Key } from '../support/index.ts';
export type ScopeKind = 'request' | 'command' | 'job' | 'listener' | 'schedule' | 'workflow' | 'test' | 'boot';
/**
 * What the lower layers need from the application. The foundation's `Application` implements it; modules below the
 * foundation see only this.
 */
export interface ScopeApplication {
    /** APP_ENV: `local`, `testing`, `production`, … Development aids (checks that cost time) run in `local` and `testing`. */
    readonly environment: string;
    readonly clock: Clock;
    /** The default zone for `today()` and display helpers (APP_TIMEZONE). Storage is always UTC. */
    readonly timeZone: string;
    resolve<T>(key: Key<T>): T;
    /** Records an error without failing the unit of work: logs it with the scope's context and runs report hooks. */
    report(error: unknown, context?: Record<string, unknown>): void;
}
declare const valueType: unique symbol;
/** A typed key for a context value: `const currentTeam = contextKey<Team>('team')`. */
export interface ContextKey<T> {
    readonly name: string;
    /** Carries `T` for the type checker only; never set. */
    readonly [valueType]?: T;
}
export type Deferred = () => void | Promise<void>;
export interface Scope {
    readonly app: ScopeApplication;
    readonly kind: ScopeKind;
    readonly signal: AbortSignal;
    /** Context values: logged, and copied into jobs dispatched from this scope. */
    readonly values: Map<ContextKey<unknown>, unknown>;
    /** Context values that travel with jobs but are never logged. */
    readonly hidden: Map<ContextKey<unknown>, unknown>;
    /** `once()` results for this unit of work. */
    readonly memo: Map<string, Promise<unknown>>;
    /** Work to run after the unit of work finishes (`defer()`). */
    readonly deferred: Deferred[];
    /** Per-scope fields owned by other modules (the request, the user, the transaction), keyed by `scopeSlot`. */
    readonly slots: ReadonlyMap<symbol, unknown>;
    /** The `once()` computations running in this chain of calls, to detect a computation that waits for itself. */
    readonly computing: ReadonlySet<string>;
}
/** The context key named `name`: the same key for every call with that name. */
export declare function contextKeyNamed<T>(name: string): ContextKey<T>;
/** Thrown when a helper that needs an application runs outside any scope. */
export declare class OutsideScopeError extends MimarError {
    constructor(helper: string);
}
/** The current scope, or an error naming `helper` when there is none. */
export declare function scope(helper?: string): Scope;
/** The current scope, or `undefined`. */
export declare function currentScope(): Scope | undefined;
export interface OpenScopeOptions {
    /** Aborts the scope's signal from outside: a client disconnect, a route timeout, shutdown. */
    signal?: AbortSignal;
    /** Context values carried in from elsewhere (a queued job restores the values of the scope that dispatched it). */
    values?: Iterable<[ContextKey<unknown>, unknown]>;
    hidden?: Iterable<[ContextKey<unknown>, unknown]>;
    slots?: Iterable<[symbol, unknown]>;
}
/** A unit of work's scope and the means to run inside it and to finish it. */
export interface ScopeHandle {
    readonly scope: Scope;
    /** Runs `work` inside the scope. */
    run<T>(work: () => T): T;
    /**
     * Ends the unit of work: runs the deferred work in order (each failure is reported, none stops the others), then
     * aborts the signal. Returns once the deferred work has settled.
     */
    finish(): Promise<void>;
}
/** Opens a new root scope for one unit of work of `app`. The kernels, the worker and the test harness call this. */
export declare function openScope(app: ScopeApplication, kind: ScopeKind, options?: OpenScopeOptions): ScopeHandle;
/** Runs `work` in a child of the current scope with some fields replaced. Unchanged fields are shared with the parent. */
export declare function withChildScope<T>(changes: Partial<Pick<Scope, 'values' | 'hidden' | 'deferred' | 'slots' | 'computing'>>, work: () => T): T;
/** Runs `work` inside `target` (a scope captured earlier). Used to restore a scope in a callback registered elsewhere. */
export declare function runInScope<T>(target: Scope, work: () => T): T;
/**
 * Captures the current scope and returns a function that runs `fn` inside it: for a callback registered on a long-lived
 * emitter created outside the scope.
 */
export declare function scopeBind<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R;
/** A typed per-scope field for another module: `const requestSlot = scopeSlot<HttpRequest>('request')`. */
export interface ScopeSlot<T> {
    readonly name: string;
    get(): T | undefined;
    /** The value, or an error naming `helper` when the scope does not have one. */
    require(helper: string, missing: string): T;
    /** Runs `work` in a child scope where this slot holds `value`. */
    with<R>(value: T, work: () => R): R;
    /** The slot's entry, for `openScope({ slots })`. */
    entry(value: T): [symbol, unknown];
}
export declare function scopeSlot<T>(name: string): ScopeSlot<T>;
/**
 * A workflow's handler as the engine replays it. Its code outside steps runs again on every advance, so framework I/O
 * there refuses to run: the engine sets `step` only while a step's function runs.
 */
export interface WorkflowReplay {
    /** The workflow's name, for the error. */
    readonly workflow: string;
    /** The id of the run being advanced. */
    readonly run: string;
    /** The step whose function runs, where I/O belongs; null in the workflow's own code. */
    readonly step: string | null;
}
/** The workflow replay the current code is part of, set by the workflow engine. */
export declare const workflowReplaySlot: ScopeSlot<WorkflowReplay>;
/** What a refused call did: I/O, reading the clock, or making a random value. */
export type ReplayRefusal = 'io' | 'clock' | 'random';
/** Thrown when a workflow's code outside a step does what only a step may do. */
export declare class WorkflowOutsideStepError extends MimarError {
    constructor(workflow: string, did: string, kind?: ReplayRefusal);
}
/**
 * Throws when the current code is a workflow's code outside a step: `did` completes the sentence, such as
 * `ran a database query`. Framework helpers that do I/O, read the clock or make random values call it first.
 */
export declare function refuseOutsideStep(did: string, kind?: ReplayRefusal): void;
/** The application of the current scope. */
export declare function currentApplication(helper?: string): ScopeApplication;
/**
 * Records an error without failing the unit of work. Inside a scope it goes to the application's reporter; outside
 * one it is written to standard error, so nothing is ever swallowed.
 */
export declare function report(error: unknown, context?: Record<string, unknown>): void;
/** The signed-in user, in a box the auth layer changes when someone signs in or out during the unit of work. */
export interface UserRef {
    current: unknown;
}
/** The signed-in user of the current unit of work, set by the auth layer. `authenticated` and `auth.user()` read it. */
export declare const userSlot: ScopeSlot<UserRef>;
/** The signed-in user of the current unit of work, or null: for modules below auth (throttling, input authorizers). */
export declare function currentUser(): unknown;
/**
 * The URL of the current request, set by the HTTP kernel. Code below the HTTP layer reads the query string and the
 * path from it: paginators take `?page=` and point their links at the path.
 */
export declare const requestUrlSlot: ScopeSlot<URL>;
/** The span a trace is in now, as log lines and the propagation of traces read it. The tracer (`mimarjs/tracing`) makes it. */
export interface ActiveSpan {
    /** 32 lowercase hex characters. */
    readonly traceId: string;
    /** 16 lowercase hex characters. */
    readonly spanId: string;
    /** Whether the trace is recorded and exported; an unsampled trace still passes its ids on. */
    readonly sampled: boolean;
    /** The W3C `tracestate` that came with the trace, or null. */
    readonly traceState: string | null;
}
/** Makes the spans of an application's traced work: its tracer. */
export interface SpanStarter {
    /** The span for a traced call on the tracing channel `channel`, or undefined to keep `parent` current. */
    start(channel: string, event: object, parent: ActiveSpan | undefined): ActiveSpan | undefined;
}
/** The span a trace is in now, or undefined outside a trace. */
export declare function activeSpan(): ActiveSpan | undefined;
/**
 * Starts tracing the work of `app` on these tracing channels: each call traced on one runs with the span `starter`
 * makes for it current, so the calls it makes in turn are its children. Calls made in another application's unit of
 * work are left to that application's tracer. Returns the function that stops; when no tracer is left, the channels
 * are unbound and cost nothing again.
 */
export declare function traceChannels(app: ScopeApplication, starter: SpanStarter, channels: readonly string[]): () => void;
export {};
