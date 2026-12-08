import { MimarError } from '../errors/index.ts';
import { NotPlainDataError } from '../support/index.ts';
/** A job to dispatch later, stored: a chain's next job, or a batch's callback. */
export interface StoredCall {
    readonly name: string;
    readonly payload: unknown;
    /** Where it goes; null for the job's own queue and connection. */
    readonly queue: string | null;
    readonly connection: string | null;
}
/** The rest of a chain, carried by the job that runs before it. */
export interface StoredChain {
    /** The jobs still to run, in order; the first is dispatched when this job is done. */
    readonly next: readonly StoredCall[];
    /** Dispatched when a job of the chain fails for good; the rest of the chain does not run. */
    readonly catchJob: StoredCall | null;
}
export interface Envelope {
    /** The id `dispatch` returned: a UUID, the same on every attempt. */
    readonly id: string;
    /** The job's name, by which a worker finds its definition. */
    readonly name: string;
    readonly payload: unknown;
    /** Errors thrown by earlier attempts, for `maxExceptions`. */
    readonly exceptions: number;
    /** Attempts cut short by a stopping worker, which do not count against `tries`. */
    readonly interrupted: number;
    /** The dispatching scope's context values, by name. */
    readonly context: Readonly<Record<string, unknown>>;
    /** Its hidden context values, encrypted with APP_KEY; null when there were none. */
    readonly hidden: string | null;
    /** The dispatching trace, as a W3C traceparent; null without tracing. */
    readonly traceparent: string | null;
    /** Epoch milliseconds, from the dispatching application's clock. */
    readonly dispatchedAt: number;
    /** The definition's options when the job was dispatched, for `queue:failed`. A worker uses its own definition's. */
    readonly maxTries: number;
    readonly backoff: readonly number[];
    readonly timeout: number;
    readonly retryUntil: number | null;
    /** The lock of a unique job (`uniqueFor`), freed when it is done or fails for good. */
    readonly unique?: {
        readonly key: string;
        readonly owner: string;
    };
    /** The chain this job is a link of: what runs after it. */
    readonly chain?: StoredChain;
    /** The id of the batch this job belongs to. */
    readonly batch?: string;
    /** The id of the batch this job is a callback of (`then`, `catch`, `finally`): `job.batchId`, though the batch does not count it. */
    readonly batchCallback?: string;
}
/** Thrown at dispatch when a payload is not plain data, naming where. */
export declare class JobPayloadError extends MimarError {
    constructor(job: string, problem: NotPlainDataError);
    static message(job: string, problem: NotPlainDataError): string;
}
/** Encodes a payload, or throws JobPayloadError naming where it is not plain data. */
export declare function checkPayload(job: string, payload: unknown): void;
export declare function encodeEnvelope(envelope: Envelope): string;
/**
 * The most a stored job may take, in bytes of its envelope: 16 MB, well under MySQL's default `max_allowed_packet` of
 * 64 MB, so that one dispatch cannot fill the queue's store.
 */
export declare const maxJobBytes: number;
/** Thrown at dispatch when a job would be stored larger than `maxJobBytes`. */
export declare class JobTooLargeError extends MimarError {
    constructor(job: string, bytes: number);
}
/** Encodes an envelope for a driver to store, or throws JobTooLargeError when it is larger than `maxJobBytes`. */
export declare function encodeStoredEnvelope(envelope: Envelope): string;
/** Thrown when a stored job cannot be read: it was not written by this framework, or was changed. */
export declare class UnreadableJobError extends MimarError {
    constructor(detail: string);
}
export declare function decodeEnvelope(text: string): Envelope;
