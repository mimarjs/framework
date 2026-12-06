import type { RedisClient } from '../redis/index.ts';
import type { Clock } from '../support/index.ts';
import type { PopOptions, QueueDriver, ReservedJob } from './driver.ts';
export interface RedisQueueDriverOptions {
    /** The Redis client, looked up on every call, so the connection is made on first use. */
    readonly client: () => RedisClient;
    /** Put before each queue's name in its keys: `myapp-queues:` gives `myapp-queues:default`. */
    readonly prefix: string;
    readonly clock: Clock;
    /** Milliseconds after which a reserved job is due again. */
    readonly retryAfter: number;
    /** Milliseconds a worker that found no job waits on Redis for one to arrive, or 0 to return at once. */
    readonly blockFor?: number;
}
export declare class RedisQueueDriver implements QueueDriver {
    #private;
    constructor(options: RedisQueueDriverOptions);
    push(queue: string, envelope: string, delay: number): Promise<void>;
    pushMany(queue: string, envelopes: readonly string[]): Promise<void>;
    pop(queues: readonly string[], count: number, options?: PopOptions): Promise<ReservedJob[]>;
    ack(job: ReservedJob): Promise<void>;
    release(job: ReservedJob, delay: number, envelope: string): Promise<void>;
    size(queue: string): Promise<number>;
    clear(queue: string): Promise<number>;
    close(): Promise<void>;
}
