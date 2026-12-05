// The driver contract: where a queue connection keeps its jobs. The worker owns retries, timeouts, backoff and
// failure records, so a driver only stores, reserves, acknowledges and releases.
import type { Cache } from '../cache/index.ts'
import type { QueueConnectionConfig } from '../config/index.ts'
import type { DatabaseConnection } from '../db/index.ts'
import type { RedisClient } from '../redis/index.ts'
import type { Clock } from '../support/index.ts'

/** A job a worker has reserved. */
export interface ReservedJob {
    /** The driver's own id for the stored job. */
    readonly id: string
    readonly queue: string
    /** The envelope as it was pushed, or as the last `release` rewrote it. */
    readonly envelope: string
    /** Reservations so far, this one included. */
    readonly attempts: number
}

export interface PopOptions {
    /**
     * Whether the driver may wait on its service for a job to arrive when there is none (Redis's blocking pop, SQS's
     * long polling). The worker asks for it only when it has nothing running. Default false: return at once.
     */
    readonly wait?: boolean
    /** Aborts when the worker stops: a driver that is waiting stops waiting and returns no job. */
    readonly signal?: AbortSignal
}

export interface QueueDriver {
    /** Stores a job on `queue`, to be reserved no sooner than `delay` milliseconds from now. */
    push(queue: string, envelope: string, delay: number): Promise<void>
    /** Stores several jobs on `queue` at once. */
    pushMany(queue: string, envelopes: readonly string[]): Promise<void>
    /**
     * Reserves up to `count` jobs that are due, taking `queues` in order, so earlier queues go first. A job is
     * reserved by one caller only, and is due again if it is not acknowledged or released within the retry-after
     * time (a worker that died).
     */
    pop(queues: readonly string[], count: number, options?: PopOptions): Promise<ReservedJob[]>
    /** Removes a reserved job: it is done, or has failed for good. Does nothing if the reservation was lost. */
    ack(job: ReservedJob): Promise<void>
    /** Puts a reserved job back, due after `delay` milliseconds, with `envelope` as its new stored form. */
    release(job: ReservedJob, delay: number, envelope: string): Promise<void>
    /** Jobs on `queue`, due or not, reserved included. */
    size(queue: string): Promise<number>
    /** Removes every job on `queue` that is not reserved; returns how many. */
    clear(queue: string): Promise<number>
    close?(): Promise<void>
}

/** What a driver is made from. */
export interface QueueDriverContext {
    /** The connection's name, as QUEUE_CONNECTION gives it. */
    readonly name: string
    readonly config: QueueConnectionConfig
    readonly clock: Clock
    /** Milliseconds after which a reserved job is taken to be lost (QUEUE_RETRY_AFTER). */
    readonly retryAfter: number
    /** The application's database connections: null for the default one. */
    readonly database: (name: string | null) => DatabaseConnection
    /** The application's Redis connections, by name. */
    readonly redis: (name: string) => RedisClient
    /** The cache every worker shares. */
    readonly cache: () => Cache
}

export type QueueDriverFactory = (context: QueueDriverContext) => QueueDriver

/** The `null` driver: every job is discarded. */
export class NullQueueDriver implements QueueDriver {
    async push(): Promise<void> {}
    async pushMany(): Promise<void> {}
    async pop(): Promise<ReservedJob[]> {
        return []
    }
    async ack(): Promise<void> {}
    async release(): Promise<void> {}
    async size(): Promise<number> {
        return 0
    }
    async clear(): Promise<number> {
        return 0
    }
}
