import { MimarError } from '../errors/index.ts';
import { type ContextKey, type Deferred, type ScopeKind } from './scope.ts';
/**
 * A typed key for a context value. The name appears in logs and in job payloads, so keep it short and stable. Keys are
 * one per name: `contextKey('team')` returns the same key wherever it is called, which is how a queued job finds the
 * values its dispatcher set.
 */
export declare function contextKey<T>(name: string): ContextKey<T>;
/** Values attached to the current unit of work: logged with every line, and copied into jobs dispatched from it. */
export declare const context: Readonly<{
    get<T>(key: ContextKey<T>): T | undefined;
    getOrFail<T>(key: ContextKey<T>): T;
    set<T>(key: ContextKey<T>, value: T): void;
    /** Like `set`, but the value is never logged. It still travels with jobs. */
    setHidden<T>(key: ContextKey<T>, value: T): void;
    has(key: ContextKey<unknown>): boolean;
    forget(key: ContextKey<unknown>): void;
    /** Runs `work` with `key` set to `value`; outside `work` the previous value is back. */
    with<T, R>(key: ContextKey<T>, value: T, work: () => R): R;
    /** The logged values, by name. */
    all(): Record<string, unknown>;
    /** Aborted when the unit of work ends, times out or the client goes away. */
    readonly signal: AbortSignal;
    readonly kind: ScopeKind;
}>;
/** Thrown when a `once()` computation waits for its own result. */
export declare class OnceCycleError extends MimarError {
    constructor(name: string);
}
type OnceArgument = string | number | boolean | null;
/**
 * Returns a function whose result is remembered for the current unit of work, per argument list. Concurrent callers
 * share one computation; a failed computation is forgotten, so the next call tries again.
 */
export declare function once<A extends readonly OnceArgument[], T>(compute: (...args: A) => T | Promise<T>): (...args: A) => Promise<T>;
/** Runs `work` after the response is sent, or after the command or job finishes. Failures are reported, never retried. */
export declare function defer(work: Deferred): void;
export {};
