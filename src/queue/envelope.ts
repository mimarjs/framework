// The envelope: a queued job as it is stored. The payload is plain data (JSON plus Temporal values); the dispatching
// scope's context values travel with it, its hidden values encrypted.
import { MimarError } from '../errors/index.ts'
import { decodePlainData, encodePlainData, NotPlainDataError } from '../support/index.ts'

/** A job to dispatch later, stored: a chain's next job, or a batch's callback. */
export interface StoredCall {
    readonly name: string
    readonly payload: unknown
    /** Where it goes; null for the job's own queue and connection. */
    readonly queue: string | null
    readonly connection: string | null
}

/** The rest of a chain, carried by the job that runs before it. */
export interface StoredChain {
    /** The jobs still to run, in order; the first is dispatched when this job is done. */
    readonly next: readonly StoredCall[]
    /** Dispatched when a job of the chain fails for good; the rest of the chain does not run. */
    readonly catchJob: StoredCall | null
}

export interface Envelope {
    /** The id `dispatch` returned: a UUID, the same on every attempt. */
    readonly id: string
    /** The job's name, by which a worker finds its definition. */
    readonly name: string
    readonly payload: unknown
    /** Errors thrown by earlier attempts, for `maxExceptions`. */
    readonly exceptions: number
    /** Attempts cut short by a stopping worker, which do not count against `tries`. */
    readonly interrupted: number
    /** The dispatching scope's context values, by name. */
    readonly context: Readonly<Record<string, unknown>>
    /** Its hidden context values, encrypted with APP_KEY; null when there were none. */
    readonly hidden: string | null
    /** The dispatching trace, as a W3C traceparent; null without tracing. */
    readonly traceparent: string | null
    /** Epoch milliseconds, from the dispatching application's clock. */
    readonly dispatchedAt: number
    /** The definition's options when the job was dispatched, for `queue:failed`. A worker uses its own definition's. */
    readonly maxTries: number
    readonly backoff: readonly number[]
    readonly timeout: number
    readonly retryUntil: number | null
    /** The lock of a unique job (`uniqueFor`), freed when it is done or fails for good. */
    readonly unique?: { readonly key: string; readonly owner: string }
    /** The chain this job is a link of: what runs after it. */
    readonly chain?: StoredChain
    /** The id of the batch this job belongs to. */
    readonly batch?: string
    /** The id of the batch this job is a callback of (`then`, `catch`, `finally`): `job.batchId`, though the batch does not count it. */
    readonly batchCallback?: string
}

/** Thrown at dispatch when a payload is not plain data, naming where. */
export class JobPayloadError extends MimarError {
    constructor(job: string, problem: NotPlainDataError) {
        super('E_JOB_PAYLOAD', JobPayloadError.message(job, problem))
    }

    static message(job: string, problem: NotPlainDataError): string {
        const where = problem.path === '' ? 'The payload' : `\`${problem.path}\``
        const intro = `The payload of the job "${job}" is not plain data: ${where} is ${problem.found}.`
        if (problem.model !== null) {
            const holder = problem.path === '' ? `${problem.model.charAt(0).toLowerCase()}${problem.model.slice(1)}` : problem.path
            return `${intro} Job payloads must be plain data. Pass \`${holder}.id\` and load the model inside the job.`
        }
        if (problem.found === 'a function') {
            return `${intro} Job payloads must be plain data, which a worker can rebuild: a function cannot travel to it. Define the work in the job's handle().`
        }
        const instance = /^an? ([A-Z]\w*)$/.exec(problem.found)
        if (instance !== null) {
            return `${intro} Job payloads must be plain data: JSON values and Temporal values. Pass what the job needs to build the ${instance[1]} inside the job.`
        }
        return `${intro} Job payloads must be plain data: JSON values and Temporal values.`
    }
}

/** Encodes a payload, or throws JobPayloadError naming where it is not plain data. */
export function checkPayload(job: string, payload: unknown): void {
    try {
        encodePlainData(payload)
    } catch (error) {
        if (error instanceof NotPlainDataError) throw new JobPayloadError(job, error)
        throw error
    }
}

export function encodeEnvelope(envelope: Envelope): string {
    return encodePlainData(envelope)
}

/**
 * The most a stored job may take, in bytes of its envelope: 16 MB, well under MySQL's default `max_allowed_packet` of
 * 64 MB, so that one dispatch cannot fill the queue's store.
 */
export const maxJobBytes = 16 * 1024 * 1024

/** Thrown at dispatch when a job would be stored larger than `maxJobBytes`. */
export class JobTooLargeError extends MimarError {
    constructor(job: string, bytes: number) {
        // Rounded up, so a job just over the limit does not read as 16.0 MB.
        const size = Math.ceil(bytes / 104_857.6) / 10
        super(
            'E_JOB_TOO_LARGE',
            `The job "${job}" would be stored as ${size.toFixed(1)} MB, more than the ${maxJobBytes / 1_048_576} MB a queued job may take. Pass ids in its payload and load the records inside the job, rather than the records themselves.`,
        )
    }
}

/** Encodes an envelope for a driver to store, or throws JobTooLargeError when it is larger than `maxJobBytes`. */
export function encodeStoredEnvelope(envelope: Envelope): string {
    const text = encodeEnvelope(envelope)
    // A UTF-16 unit is at most three UTF-8 bytes, so most envelopes need no count.
    if (text.length * 3 > maxJobBytes) {
        const bytes = Buffer.byteLength(text)
        if (bytes > maxJobBytes) throw new JobTooLargeError(envelope.name, bytes)
    }
    return text
}

/** Thrown when a stored job cannot be read: it was not written by this framework, or was changed. */
export class UnreadableJobError extends MimarError {
    constructor(detail: string) {
        super('E_UNREADABLE_JOB', `A queued job could not be read: ${detail}`)
    }
}

export function decodeEnvelope(text: string): Envelope {
    let value: unknown
    try {
        value = decodePlainData(text)
    } catch (error) {
        throw new UnreadableJobError(`it is not JSON (${(error as Error).message}).`)
    }
    const envelope = value as Partial<Envelope> | null
    if (envelope === null || typeof envelope !== 'object' || typeof envelope.id !== 'string' || typeof envelope.name !== 'string') {
        throw new UnreadableJobError('it has no id and name.')
    }
    return {
        id: envelope.id,
        name: envelope.name,
        payload: envelope.payload ?? null,
        exceptions: typeof envelope.exceptions === 'number' ? envelope.exceptions : 0,
        interrupted: typeof envelope.interrupted === 'number' ? envelope.interrupted : 0,
        context: typeof envelope.context === 'object' && envelope.context !== null ? envelope.context : {},
        hidden: typeof envelope.hidden === 'string' ? envelope.hidden : null,
        traceparent: typeof envelope.traceparent === 'string' ? envelope.traceparent : null,
        dispatchedAt: typeof envelope.dispatchedAt === 'number' ? envelope.dispatchedAt : 0,
        maxTries: typeof envelope.maxTries === 'number' ? envelope.maxTries : 1,
        backoff: Array.isArray(envelope.backoff) ? envelope.backoff : [0],
        timeout: typeof envelope.timeout === 'number' ? envelope.timeout : 60_000,
        retryUntil: typeof envelope.retryUntil === 'number' ? envelope.retryUntil : null,
        ...(typeof envelope.unique === 'object' && envelope.unique !== null ? { unique: envelope.unique } : {}),
        ...(typeof envelope.chain === 'object' && envelope.chain !== null && Array.isArray(envelope.chain.next)
            ? { chain: { next: envelope.chain.next, catchJob: envelope.chain.catchJob ?? null } }
            : {}),
        ...(typeof envelope.batch === 'string' ? { batch: envelope.batch } : {}),
        ...(typeof envelope.batchCallback === 'string' ? { batchCallback: envelope.batchCallback } : {}),
    }
}
