import type { Cache } from '../../cache/index.ts';
import type { QueueConnectionConfig } from '../../config/index.ts';
import type { DatabaseConnection } from '../../db/index.ts';
import type { QueueDriverFactory } from '../../queue/index.ts';
import type { RedisClient } from '../../redis/index.ts';
export interface QueueConformanceOptions {
    /**
     * Runs each test inside a unit of work of an application, for a driver that needs one (the database driver:
     * `{ scope: (work) => app.scope(work) }`).
     */
    scope?: (work: () => Promise<void>) => Promise<void>;
    /** The connection configuration the driver's context holds. */
    config?: Partial<QueueConnectionConfig>;
    /** The database connections the driver's context gives, for a driver that keeps its jobs in a database. */
    database?: (name: string | null) => DatabaseConnection;
    /** The Redis connections the driver's context gives, for a driver that keeps its jobs in Redis. */
    redis?: (name: string) => RedisClient;
    /** The cache the driver's context gives. */
    cache?: () => Cache;
    /** The driver's service keeps its own time: wait for delays instead of moving the clock. */
    realTime?: boolean;
    /** Jobs of one queue may come out in any order. Earlier queues still go first. */
    unordered?: boolean;
    /** clear() removes the reserved jobs too (SQS purges a whole queue). */
    clearRemovesReserved?: boolean;
}
/** Runs the queue driver conformance suite: `testQueueDriver('rabbitmq', (context) => new RabbitQueueDriver(…))`. */
export declare function testQueueDriver(name: string, factory: QueueDriverFactory, options?: QueueConformanceOptions): void;
