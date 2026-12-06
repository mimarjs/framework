// Context values, per-unit-of-work memoization, and deferred work: the scope as application code sees it.
import { randomUUID } from 'node:crypto'
import { MimarError } from '../errors/index.ts'
import { isJsonValue } from '../support/index.ts'
import { type ContextKey, contextKeyNamed, type Deferred, type ScopeKind, scope, withChildScope } from './scope.ts'

/**
 * A typed key for a context value. The name appears in logs and in job payloads, so keep it short and stable. Keys are
 * one per name: `contextKey('team')` returns the same key wherever it is called, which is how a queued job finds the
 * values its dispatcher set.
 */
export function contextKey<T>(name: string): ContextKey<T> {
    return contextKeyNamed<T>(name)
}

function serializable(key: ContextKey<unknown>, value: unknown): void {
    if (!isJsonValue(value)) {
        throw new MimarError(
            'E_CONTEXT_NOT_SERIALIZABLE',
            `The context value for \`${key.name}\` is not JSON data. Context values travel with queued jobs, so they must be plain objects, arrays, strings, numbers, booleans or null. Store an id instead of an object.`,
        )
    }
}

/** Values attached to the current unit of work: logged with every line, and copied into jobs dispatched from it. */
export const context = Object.freeze({
    get<T>(key: ContextKey<T>): T | undefined {
        const current = scope('context.get()')
        return (current.values.has(key) ? current.values.get(key) : current.hidden.get(key)) as T | undefined
    },
    getOrFail<T>(key: ContextKey<T>): T {
        const current = scope('context.getOrFail()')
        if (current.values.has(key)) return current.values.get(key) as T
        if (current.hidden.has(key)) return current.hidden.get(key) as T
        throw new MimarError(
            'E_CONTEXT_MISSING',
            `The context value \`${key.name}\` is not set in this ${current.kind}. Set it first with context.set().`,
        )
    },
    set<T>(key: ContextKey<T>, value: T): void {
        serializable(key, value)
        const current = scope('context.set()')
        current.hidden.delete(key)
        current.values.set(key, value)
    },
    /** Like `set`, but the value is never logged. It still travels with jobs. */
    setHidden<T>(key: ContextKey<T>, value: T): void {
        serializable(key, value)
        const current = scope('context.setHidden()')
        current.values.delete(key)
        current.hidden.set(key, value)
    },
    has(key: ContextKey<unknown>): boolean {
        const current = scope('context.has()')
        return current.values.has(key) || current.hidden.has(key)
    },
    forget(key: ContextKey<unknown>): void {
        const current = scope('context.forget()')
        current.values.delete(key)
        current.hidden.delete(key)
    },
    /** Runs `work` with `key` set to `value`; outside `work` the previous value is back. */
    with<T, R>(key: ContextKey<T>, value: T, work: () => R): R {
        serializable(key, value)
        const current = scope('context.with()')
        const values = new Map(current.values)
        values.set(key, value)
        return withChildScope({ values }, work)
    },
    /** The logged values, by name. */
    all(): Record<string, unknown> {
        return Object.fromEntries([...scope('context.all()').values].map(([key, value]) => [key.name, value]))
    },
    /** Aborted when the unit of work ends, times out or the client goes away. */
    get signal(): AbortSignal {
        return scope('context.signal').signal
    },
    get kind(): ScopeKind {
        return scope('context.kind').kind
    },
})

/** Thrown when a `once()` computation waits for its own result. */
export class OnceCycleError extends MimarError {
    constructor(name: string) {
        super(
            'E_ONCE_CYCLE',
            `${name} called itself with the same arguments while computing its result, which would wait forever. Break the cycle.`,
        )
    }
}

type OnceArgument = string | number | boolean | null

/**
 * Returns a function whose result is remembered for the current unit of work, per argument list. Concurrent callers
 * share one computation; a failed computation is forgotten, so the next call tries again.
 */
export function once<A extends readonly OnceArgument[], T>(compute: (...args: A) => T | Promise<T>): (...args: A) => Promise<T> {
    // Each once() function has its own id, so two functions never share results, whatever their names.
    const identity = randomUUID()
    const name = compute.name ? `once(${compute.name})` : 'A once() function'
    const remembered = (...args: A): Promise<T> => {
        const current = scope(name)
        const key = `${identity}:${JSON.stringify(args)}`
        if (current.computing.has(key)) return Promise.reject(new OnceCycleError(name))
        const existing = current.memo.get(key)
        if (existing !== undefined) return existing as Promise<T>
        const computing = new Set(current.computing)
        computing.add(key)
        const promise = withChildScope({ computing }, () => Promise.resolve().then(() => compute(...args)))
        current.memo.set(key, promise)
        promise.catch(() => {
            if (current.memo.get(key) === promise) current.memo.delete(key)
        })
        return promise
    }
    return remembered
}

/** Runs `work` after the response is sent, or after the command or job finishes. Failures are reported, never retried. */
export function defer(work: Deferred): void {
    scope('defer()').deferred.push(work)
}
