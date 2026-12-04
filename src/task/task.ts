// Helpers for concurrent and repeated work, and ticks: small repeating tasks inside the server or a worker.
import { setTimeout as wait } from 'node:timers/promises'
import { MimarError } from '../errors/index.ts'
import { currentScope, openScope, type ScopeApplication } from '../scope/index.ts'
import type { DurationInput } from '../support/index.ts'
import { milliseconds, TestClock } from '../time/index.ts'

export class TaskTimeoutError extends MimarError {
    constructor(limit: DurationInput) {
        super('E_TASK_TIMEOUT', `The work did not finish within ${typeof limit === 'string' ? limit : limit.toString()}.`)
    }
}

/**
 * Waits for `time`. Stops early, with the scope's abort reason, when the unit of work ends. Under a frozen test clock
 * it returns at once and moves that clock forward instead.
 */
export async function sleep(time: DurationInput): Promise<void> {
    const ms = milliseconds(time)
    const clock = currentScope()?.app.clock
    if (clock instanceof TestClock && clock.frozen) {
        clock.travel(time)
        return
    }
    const signal = currentScope()?.signal
    await wait(ms, undefined, signal === undefined ? undefined : { signal })
}

/**
 * Runs `work` for every item, at most `concurrency` at a time, and returns the results in the items' order. The first
 * failure stops new work from starting, aborts the signal given to the work already running, and is thrown.
 */
export async function map<T, R>(
    items: Iterable<T>,
    options: { concurrency: number },
    work: (item: T, signal: AbortSignal) => Promise<R>,
): Promise<R[]> {
    if (!Number.isInteger(options.concurrency) || options.concurrency < 1) {
        throw new MimarError('E_INVALID_CONCURRENCY', `task.map() needs a concurrency of at least 1, not ${options.concurrency}.`)
    }
    const list = [...items]
    const results = new Array<R>(list.length)
    const controller = new AbortController()
    let next = 0
    let failure: { error: unknown } | null = null
    const worker = async () => {
        while (failure === null && next < list.length) {
            const index = next++
            try {
                results[index] = await work(list[index]!, controller.signal)
            } catch (error) {
                if (failure === null) {
                    failure = { error }
                    controller.abort(error)
                }
            }
        }
    }
    await Promise.all(Array.from({ length: Math.min(options.concurrency, list.length) }, worker))
    if (failure !== null) throw (failure as { error: unknown }).error
    return results
}

export interface RetryOptions {
    /** How many attempts in all, the first included. */
    times: number
    /** Wait between attempts: one duration, or one per retry (the last repeats). */
    backoff?: DurationInput | readonly DurationInput[]
    /** Retry only errors for which this returns true. */
    when?: (error: unknown) => boolean
}

/** Runs `work` until it succeeds or `times` attempts have failed; the last error is thrown. */
export async function retry<T>(options: RetryOptions, work: (attempt: number) => Promise<T>): Promise<T> {
    if (!Number.isInteger(options.times) || options.times < 1) {
        throw new MimarError('E_INVALID_RETRY', `task.retry() needs times of at least 1, not ${options.times}.`)
    }
    for (let attempt = 1; ; attempt++) {
        try {
            return await work(attempt)
        } catch (error) {
            if (attempt >= options.times || (options.when !== undefined && !options.when(error))) throw error
            const backoff = options.backoff
            const delay = Array.isArray(backoff) ? backoff[Math.min(attempt - 1, backoff.length - 1)] : backoff
            if (delay !== undefined) await sleep(delay as DurationInput)
        }
    }
}

/** Runs `work` with a signal that aborts after `limit`; rejects with TaskTimeoutError if the work has not finished. */
export async function timeout<T>(limit: DurationInput, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController()
    const timer = new AbortController()
    const expired = wait(milliseconds(limit), undefined, { signal: timer.signal }).then(
        () => {
            const error = new TaskTimeoutError(limit)
            controller.abort(error)
            throw error
        },
        () => undefined as never,
    )
    try {
        return await Promise.race([work(controller.signal), expired])
    } finally {
        timer.abort()
    }
}

/** The task helpers as one object: `task.map`, `task.retry`, `task.timeout`, `task.sleep`. */
export const task = Object.freeze({ map, retry, timeout, sleep })

const tickBrand = Symbol.for('mimar.tick')

export interface TickOptions {
    /** Which processes run it. Default: both the server and workers. */
    on?: 'server' | 'worker' | 'all'
    /** Run once more during graceful shutdown (to flush buffered data). */
    runOnShutdown?: boolean
}

export interface TickDefinition {
    readonly [tickBrand]: true
    readonly name: string
    readonly interval: DurationInput
    readonly run: () => void | Promise<void>
    readonly on: 'server' | 'worker' | 'all'
    readonly runOnShutdown: boolean
}

/** A small repeating task, added in a provider: `app.add(tick('flush-metrics', '10s', flushMetrics))`. */
export function tick(name: string, interval: DurationInput, run: () => void | Promise<void>, options: TickOptions = {}): TickDefinition {
    milliseconds(interval) // checks the interval now, where the mistake is
    return Object.freeze({
        [tickBrand]: true as const,
        name,
        interval,
        run,
        on: options.on ?? 'all',
        runOnShutdown: options.runOnShutdown ?? false,
    })
}

export function isTick(value: unknown): value is TickDefinition {
    return typeof value === 'object' && value !== null && tickBrand in value
}

/**
 * Runs ticks for one application in one role. A tick never overlaps itself, runs in its own scope (kind `schedule`), and
 * a failure is reported without stopping the loop.
 */
export class TickRunner {
    readonly #app: ScopeApplication
    readonly #ticks: readonly TickDefinition[]
    readonly #timers = new Set<NodeJS.Timeout>()
    readonly #running = new Set<Promise<void>>()
    #stopped = false

    constructor(app: ScopeApplication, ticks: readonly TickDefinition[], role: 'server' | 'worker') {
        this.#app = app
        this.#ticks = ticks.filter((definition) => definition.on === 'all' || definition.on === role)
    }

    start(): void {
        for (const definition of this.#ticks) this.#schedule(definition)
    }

    /** Stops the loops, waits for running ticks, then runs the shutdown ticks once. */
    async stop(): Promise<void> {
        this.#stopped = true
        for (const timer of this.#timers) clearTimeout(timer)
        this.#timers.clear()
        await Promise.all(this.#running)
        for (const definition of this.#ticks.filter((one) => one.runOnShutdown)) await this.#run(definition)
    }

    #schedule(definition: TickDefinition): void {
        if (this.#stopped) return
        const timer = setTimeout(async () => {
            this.#timers.delete(timer)
            await this.#run(definition)
            this.#schedule(definition)
        }, milliseconds(definition.interval))
        timer.unref()
        this.#timers.add(timer)
    }

    async #run(definition: TickDefinition): Promise<void> {
        const handle = openScope(this.#app, 'schedule')
        const running = handle
            .run(async () => {
                await definition.run()
            })
            .catch((error: unknown) => this.#app.report(error, { tick: definition.name }))
            .finally(() => handle.finish())
        this.#running.add(running)
        await running
        this.#running.delete(running)
    }
}
