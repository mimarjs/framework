import { type AwsCredentials } from '../aws/index.ts';
import type { Cache } from '../cache/index.ts';
import type { QueueConnectionConfig } from '../config/index.ts';
import { MimarError } from '../errors/index.ts';
import type { Clock } from '../support/index.ts';
import type { PopOptions, QueueDriver, ReservedJob } from './driver.ts';
/** An error SQS answered with. */
export declare class SqsError extends MimarError {
    /** SQS's name for it, such as `QueueDoesNotExist` or `ReceiptHandleIsInvalid`. */
    readonly awsCode: string;
    constructor(action: string, queue: string, type: string, message: string);
}
export interface SqsQueueDriverOptions {
    /** The URL a queue's name is put after: `https://sqs.us-east-1.amazonaws.com/123456789012`. */
    readonly prefix: string;
    /** Put after a queue's name, before `.fifo`. */
    readonly suffix?: string;
    readonly region: string;
    readonly credentials: AwsCredentials;
    readonly clock: Clock;
    /** Milliseconds a received message stays hidden from other workers: QUEUE_RETRY_AFTER. */
    readonly retryAfter: number;
    /** Milliseconds a worker that works one queue waits on SQS for a message (long polling); at most 20 seconds. */
    readonly wait?: number;
    /** The shared cache that holds envelopes too long for a message. */
    readonly cache: () => Cache;
    /** The fetch the requests go through. */
    readonly fetch?: typeof fetch;
}
export declare class SqsQueueDriver implements QueueDriver {
    #private;
    constructor(options: SqsQueueDriverOptions);
    /** The driver of a configured connection: the SQS_ and AWS_ variables. */
    static fromConfig(name: string, config: QueueConnectionConfig, context: {
        clock: Clock;
        retryAfter: number;
        cache: () => Cache;
        fetch?: typeof fetch;
    }): SqsQueueDriver;
    /** What keeps connection `name` from working, or null. */
    static problem(name: string, config: QueueConnectionConfig): string | null;
    /** The URL of `queue`: the prefix, the name and the suffix; a name that is a URL already is used as it is. */
    url(queue: string): string;
    /** Creates `queue` if it does not exist, as SQS emulators need in development. Production queues are made with the rest of the infrastructure. */
    createQueue(queue: string): Promise<void>;
    push(queue: string, envelope: string, delay: number): Promise<void>;
    pushMany(queue: string, envelopes: readonly string[]): Promise<void>;
    pop(queues: readonly string[], count: number, options?: PopOptions): Promise<ReservedJob[]>;
    ack(job: ReservedJob): Promise<void>;
    release(job: ReservedJob, delay: number, envelope: string): Promise<void>;
    /** SQS's own count, which may lag a few seconds behind. */
    size(queue: string): Promise<number>;
    /**
     * Purges the queue: SQS deletes every message, the ones workers hold included, and allows one purge a minute.
     * Returns how many were waiting.
     */
    clear(queue: string): Promise<number>;
}
