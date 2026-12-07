// The checks the health route runs: `routing.health('/up', [check.database(), check.cache(), check.queue({ maxSize: 1000 }),
// check('billing', () => resolve(Billing).ping())])`. A check throws when what it checks is unwell; the kernel runs
// them concurrently, each within its timeout, and answers 503 with the names of those that failed.
import { randomUUID } from 'node:crypto'
import { cache } from '../cache/index.ts'
import { db, sql } from '../db/index.ts'
import { MimarError } from '../errors/index.ts'
import type { HealthCheck } from '../http/index.ts'
import { queue } from '../queue/index.ts'
import { redis } from '../redis/index.ts'
import type { DurationInput } from '../support/index.ts'
import { milliseconds } from '../time/index.ts'

export interface HealthCheckOptions {
    /** The name the health route lists when the check fails; each built-in check has its own. */
    name?: string
    /** How long the check may take before it fails: `'2s'` by default. */
    timeout?: DurationInput
}

/** Thrown by a check that found what it checks unwell. Its message goes to the log, never to the caller. */
export class HealthCheckFailedError extends MimarError {
    constructor(message: string) {
        super('E_HEALTH_CHECK_FAILED', message)
    }
}

function define(name: string, options: HealthCheckOptions, run: (signal: AbortSignal) => Promise<void>): HealthCheck {
    return Object.freeze({
        name: options.name ?? name,
        ...(options.timeout === undefined ? {} : { timeout: milliseconds(options.timeout) }),
        run,
    })
}

/** `database`, or `database:<connection>` when one is named. */
function named(kind: string, ...parts: (string | undefined)[]): string {
    const given = parts.filter((part) => part !== undefined)
    return given.length === 0 ? kind : `${kind}:${given.join('/')}`
}

/**
 * A check of your own: `check('billing', () => resolve(Billing).ping())`. It fails when the function throws or
 * returns `false`.
 */
function custom(name: string, run: (signal: AbortSignal) => unknown, options: Omit<HealthCheckOptions, 'name'> = {}): HealthCheck {
    if (typeof name !== 'string' || name.trim() === '' || typeof run !== 'function') {
        throw new MimarError(
            'E_INVALID_HEALTH_CHECK',
            "check() needs a name and a function: check('billing', () => resolve(Billing).ping()).",
        )
    }
    return define(name, options, async (signal) => {
        if ((await run(signal)) === false) throw new HealthCheckFailedError(`The health check "${name}" returned false.`)
    })
}

export const check = Object.freeze(
    Object.assign(custom, {
        /** Runs `select 1` on the default connection, or on `connection`. */
        database(options: HealthCheckOptions & { connection?: string } = {}): HealthCheck {
            const { connection } = options
            return define(named('database', connection), options, async () => {
                const ping = () => db.select(sql`select 1`)
                await (connection === undefined ? ping() : db.usingConnection(connection, ping))
            })
        },

        /** Stores a value in the default cache store, or in `store`, reads it back and forgets it. */
        cache(options: HealthCheckOptions & { store?: string } = {}): HealthCheck {
            const { store } = options
            return define(named('cache', store), options, async () => {
                const target = store === undefined ? cache : cache.store(store)
                const key = `health-check:${randomUUID()}`
                const value = randomUUID()
                await target.put(key, value, '1m')
                try {
                    if ((await target.get(key)) !== value) {
                        throw new HealthCheckFailedError(
                            `The cache store${store === undefined ? '' : ` "${store}"`} did not give back the value it was given.`,
                        )
                    }
                } finally {
                    await target.forget(key)
                }
            })
        },

        /**
         * Counts the jobs on the default queue, or on `queue` of `connection`: it fails when the queue cannot be read, or
         * holds more than `maxSize` jobs.
         */
        queue(options: HealthCheckOptions & { connection?: string; queue?: string; maxSize?: number } = {}): HealthCheck {
            const { connection, queue: name, maxSize } = options
            return define(named('queue', connection, name), options, async () => {
                const size = await queue.size(name, connection)
                if (maxSize !== undefined && size > maxSize) {
                    const which = name === undefined ? 'The queue' : `The queue "${name}"`
                    throw new HealthCheckFailedError(`${which} holds ${size} jobs, more than ${maxSize}.`)
                }
            })
        },

        /** Sends PING on the default Redis connection, or on `connection`. */
        redis(options: HealthCheckOptions & { connection?: string } = {}): HealthCheck {
            const { connection } = options
            return define(named('redis', connection), options, async (signal) => {
                // A PING sent while Redis is unreachable waits for it; the signal takes it back at the timeout.
                await redis.connection(connection).withAbortSignal(signal).ping()
            })
        },
    }),
)
