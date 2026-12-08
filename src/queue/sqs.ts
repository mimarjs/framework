// The `sqs` driver: Amazon SQS over fetch, in SQS's JSON protocol, each request signed with SigV4. A reserved job is a
// received message, hidden from other workers for QUEUE_RETRY_AFTER (its visibility timeout); acknowledging deletes it.
//
// SQS keeps its own time and its own limits, so the driver works around them:
// - Releasing a job sends it again, rewritten, and deletes the message it was: SQS cannot change a message's body.
//   The attempts so far travel in a message attribute, added to SQS's receive count.
// - A delay over SQS's 15 minutes is spent in hops: the message carries when it is due, and a worker that receives it
//   early sends it on again, with the time that is left, without counting an attempt.
// - A FIFO queue (a name ending in `.fifo`) keeps one order for the queue: one message group, the queue's name. It
//   cannot delay one message, so a dispatch with a delay is refused, and a retry does not wait for its backoff.
// - A message over 256 KB spills its envelope into the cache, which every worker shares; the message carries the key.
import { randomUUID } from 'node:crypto'
import { type AwsCredentials, signAwsRequest } from '../aws/index.ts'
import type { Cache } from '../cache/index.ts'
import type { QueueConnectionConfig } from '../config/index.ts'
import { MimarError } from '../errors/index.ts'
import type { Clock } from '../support/index.ts'
import type { PopOptions, QueueDriver, ReservedJob } from './driver.ts'

/** SQS's longest delay for one message: 15 minutes. */
const maxDelaySeconds = 900
/** Envelopes longer than this, in bytes, spill into the cache. */
const spillAbove = 256 * 1024 - 4096
const attemptsAttribute = 'mimar_attempts'
const dueAttribute = 'mimar_due'
const spilledAttribute = 'mimar_spilled'
/** The cache keys envelopes spill into: `#message` writes `mimar:queue:sqs:` and a random UUID. */
const spilledKey = /^mimar:queue:sqs:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** An error SQS answered with. */
export class SqsError extends MimarError {
    /** SQS's name for it, such as `QueueDoesNotExist` or `ReceiptHandleIsInvalid`. */
    readonly awsCode: string

    constructor(action: string, queue: string, type: string, message: string) {
        const advice =
            type === 'QueueDoesNotExist' || type === 'NonExistentQueue'
                ? ' Create the queue, or check SQS_PREFIX, SQS_QUEUE and SQS_SUFFIX.'
                : type === 'InvalidClientTokenId' || type === 'SignatureDoesNotMatch' || type === 'UnrecognizedClientException'
                  ? ' Check AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY and AWS_DEFAULT_REGION.'
                  : ''
        super('E_SQS', `SQS refused ${action} on ${queue}: ${type}: ${message}${advice}`)
        this.awsCode = type
    }
}

export interface SqsQueueDriverOptions {
    /** The URL a queue's name is put after: `https://sqs.us-east-1.amazonaws.com/123456789012`. */
    readonly prefix: string
    /** Put after a queue's name, before `.fifo`. */
    readonly suffix?: string
    readonly region: string
    readonly credentials: AwsCredentials
    readonly clock: Clock
    /** Milliseconds a received message stays hidden from other workers: QUEUE_RETRY_AFTER. */
    readonly retryAfter: number
    /** Milliseconds a worker that works one queue waits on SQS for a message (long polling); at most 20 seconds. */
    readonly wait?: number
    /** The shared cache that holds envelopes too long for a message. */
    readonly cache: () => Cache
    /** The fetch the requests go through. */
    readonly fetch?: typeof fetch
}

interface SqsMessage {
    MessageId: string
    ReceiptHandle: string
    Body: string
    Attributes?: Record<string, string>
    MessageAttributes?: Record<string, { StringValue?: string; DataType: string }>
}

/** What a reserved job's message needs to be deleted or sent again. */
interface Receipt {
    readonly url: string
    readonly handle: string
    readonly spilled: string | null
}

function seconds(ms: number): number {
    return Math.max(0, Math.ceil(ms / 1000))
}

function isFifo(url: string): boolean {
    return url.endsWith('.fifo')
}

export class SqsQueueDriver implements QueueDriver {
    readonly #options: SqsQueueDriverOptions
    readonly #fetch: typeof fetch
    readonly #receipts = new WeakMap<ReservedJob, Receipt>()

    constructor(options: SqsQueueDriverOptions) {
        this.#options = options
        this.#fetch = options.fetch ?? fetch
    }

    /** The driver of a configured connection: the SQS_ and AWS_ variables. */
    static fromConfig(
        name: string,
        config: QueueConnectionConfig,
        context: { clock: Clock; retryAfter: number; cache: () => Cache; fetch?: typeof fetch },
    ): SqsQueueDriver {
        const problem = SqsQueueDriver.problem(name, config)
        if (problem !== null) throw new MimarError('E_QUEUE_CONFIG', problem)
        return new SqsQueueDriver({
            prefix: config.prefix!,
            suffix: config.suffix ?? '',
            region: config.region ?? 'us-east-1',
            credentials: { accessKeyId: config.key!, secretAccessKey: config.secret!, sessionToken: config.token ?? null },
            clock: context.clock,
            retryAfter: context.retryAfter,
            wait: config.wait === undefined ? 20_000 : config.wait.total('milliseconds'),
            cache: context.cache,
            ...(context.fetch === undefined ? {} : { fetch: context.fetch }),
        })
    }

    /** What keeps connection `name` from working, or null. */
    static problem(name: string, config: QueueConnectionConfig): string | null {
        if (config.prefix === undefined || config.prefix === '') {
            return `The queue connection "${name}" uses SQS, but SQS_PREFIX is not set. Set it to the URL of your account's queues, such as https://sqs.us-east-1.amazonaws.com/123456789012.`
        }
        if (!/^https?:\/\//.test(config.prefix)) {
            return `SQS_PREFIX is "${config.prefix}", which is not a URL. Set it to the URL of your account's queues, such as https://sqs.us-east-1.amazonaws.com/123456789012.`
        }
        if (config.key == null || config.secret == null) {
            return `The queue connection "${name}" uses SQS, but AWS_ACCESS_KEY_ID or AWS_SECRET_ACCESS_KEY is not set.`
        }
        return null
    }

    /** The URL of `queue`: the prefix, the name and the suffix; a name that is a URL already is used as it is. */
    url(queue: string): string {
        if (/^https?:\/\//.test(queue)) return queue
        const prefix = this.#options.prefix.replace(/\/+$/, '')
        const suffix = this.#options.suffix ?? ''
        const name = queue.endsWith('.fifo') ? `${queue.slice(0, -5)}${suffix}.fifo` : `${queue}${suffix}`
        return `${prefix}/${name}`
    }

    /** Creates `queue` if it does not exist, as SQS emulators need in development. Production queues are made with the rest of the infrastructure. */
    async createQueue(queue: string): Promise<void> {
        const name = this.url(queue).split('/').at(-1)!
        await this.#request('CreateQueue', queue, {
            QueueName: name,
            ...(isFifo(name) ? { Attributes: { FifoQueue: 'true', ContentBasedDeduplication: 'false' } } : {}),
        })
    }

    async #request<T>(action: string, queue: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
        const endpoint = `${new URL(this.#options.prefix).origin}/`
        const text = JSON.stringify(body)
        const headers = { 'content-type': 'application/x-amz-json-1.0', 'x-amz-target': `AmazonSQS.${action}` }
        // Signed by the real time: AWS refuses a signature five minutes from its own clock, whatever a test clock says.
        const signed = signAwsRequest(
            { method: 'POST', url: endpoint, headers, body: text },
            { region: this.#options.region, service: 'sqs', credentials: this.#options.credentials, at: Temporal.Now.instant() },
        )
        const timeout = AbortSignal.timeout(action === 'ReceiveMessage' ? (this.#options.wait ?? 0) + 30_000 : 30_000)
        const response = await this.#fetch(endpoint, {
            method: 'POST',
            headers: signed.headers,
            body: text,
            signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout]),
        })
        const answer = await response.text()
        if (response.ok) return (answer === '' ? {} : JSON.parse(answer)) as T
        let type = `HTTP ${response.status}`
        let message = answer.slice(0, 300)
        try {
            const error = JSON.parse(answer) as { __type?: string; message?: string; Message?: string }
            type = (error.__type ?? type).split('#').at(-1)!
            message = error.message ?? error.Message ?? ''
        } catch {}
        const query = response.headers.get('x-amzn-query-error')
        if (query !== null && type.startsWith('HTTP')) type = query.split(';')[0]!.replace(/^AWS\.SimpleQueueService\./, '')
        throw new SqsError(action, this.url(queue), type, message)
    }

    #now(): number {
        return this.#options.clock.now().epochMilliseconds
    }

    /** The message that carries `envelope`: its body, its attributes, and the cache key it spilled into. */
    async #message(envelope: string, attempts: number, due: number | null) {
        const attributes: Record<string, { DataType: string; StringValue: string }> = {}
        if (attempts > 0) attributes[attemptsAttribute] = { DataType: 'Number', StringValue: String(attempts) }
        if (due !== null) attributes[dueAttribute] = { DataType: 'Number', StringValue: String(due) }
        let body = envelope
        let spilled: string | null = null
        if (Buffer.byteLength(envelope) > spillAbove) {
            spilled = `mimar:queue:sqs:${randomUUID()}`
            await this.#options.cache().forever(spilled, envelope)
            attributes[spilledAttribute] = { DataType: 'String', StringValue: spilled }
            body = 'The envelope is in the cache.'
        }
        return { MessageBody: body, ...(Object.keys(attributes).length > 0 ? { MessageAttributes: attributes } : {}), spilled }
    }

    /** The send parameters of a message due after `delay` ms: SQS's delay, and the due time when it is longer. */
    #delay(url: string, delay: number, refuse: boolean): { DelaySeconds?: number; due: number | null } {
        if (delay <= 0) return { due: null }
        if (isFifo(url)) {
            if (refuse) {
                throw new MimarError(
                    'E_SQS_FIFO_DELAY',
                    `The SQS queue ${url} is a FIFO queue, which cannot delay one job. Dispatch it without delay(), or use a standard queue.`,
                )
            }
            return { due: null }
        }
        const wanted = seconds(delay)
        return wanted <= maxDelaySeconds ? { DelaySeconds: wanted, due: null } : { DelaySeconds: maxDelaySeconds, due: this.#now() + delay }
    }

    #fifo(url: string): Record<string, string> {
        if (!isFifo(url)) return {}
        return { MessageGroupId: url.split('/').at(-1)!, MessageDeduplicationId: randomUUID() }
    }

    async push(queue: string, envelope: string, delay: number): Promise<void> {
        const url = this.url(queue)
        const { due, ...wait } = this.#delay(url, delay, true)
        const { spilled: _spilled, ...message } = await this.#message(envelope, 0, due)
        await this.#request('SendMessage', queue, { QueueUrl: url, ...message, ...wait, ...this.#fifo(url) })
    }

    async pushMany(queue: string, envelopes: readonly string[]): Promise<void> {
        const url = this.url(queue)
        for (let start = 0; start < envelopes.length; start += 10) {
            const entries = []
            for (const [index, envelope] of envelopes.slice(start, start + 10).entries()) {
                const { spilled: _spilled, ...message } = await this.#message(envelope, 0, null)
                entries.push({ Id: String(index), ...message, ...this.#fifo(url) })
            }
            const result = await this.#request<{ Failed?: { Id: string; Code: string; Message?: string }[] }>('SendMessageBatch', queue, {
                QueueUrl: url,
                Entries: entries,
            })
            const failed = result.Failed ?? []
            if (failed.length > 0) throw new SqsError('SendMessageBatch', url, failed[0]!.Code, failed[0]!.Message ?? '')
        }
    }

    async pop(queues: readonly string[], count: number, options: PopOptions = {}): Promise<ReservedJob[]> {
        if (count < 1 || queues.length === 0) return []
        const reserved: ReservedJob[] = []
        // Long polling waits on one queue, so it is used only when there is one: several are polled in their order.
        const wait = options.wait === true && queues.length === 1 ? Math.min(20, Math.floor((this.#options.wait ?? 0) / 1000)) : 0
        for (const queue of queues) {
            const wanted = Math.min(10, count - reserved.length)
            if (wanted <= 0) break
            const url = this.url(queue)
            let messages: SqsMessage[]
            try {
                const result = await this.#request<{ Messages?: SqsMessage[] }>(
                    'ReceiveMessage',
                    queue,
                    {
                        QueueUrl: url,
                        MaxNumberOfMessages: wanted,
                        VisibilityTimeout: seconds(this.#options.retryAfter),
                        WaitTimeSeconds: wait,
                        AttributeNames: ['ApproximateReceiveCount'],
                        MessageAttributeNames: ['All'],
                    },
                    options.signal,
                )
                messages = result.Messages ?? []
            } catch (error) {
                if (options.signal?.aborted) return reserved
                throw error
            }
            for (const message of messages) {
                const job = await this.#reserve(queue, url, message)
                if (job !== null) reserved.push(job)
            }
        }
        return reserved
    }

    /** A received message as a reserved job; null when it is not due yet and was sent on. */
    async #reserve(queue: string, url: string, message: SqsMessage): Promise<ReservedJob | null> {
        const attribute = (name: string) => message.MessageAttributes?.[name]?.StringValue
        const due = attribute(dueAttribute)
        if (due !== undefined && Number(due) > this.#now()) {
            const attributes = Object.fromEntries(
                Object.entries(message.MessageAttributes ?? {}).map(([name, value]) => [
                    name,
                    { DataType: value.DataType, StringValue: value.StringValue ?? '' },
                ]),
            )
            await this.#request('SendMessage', queue, {
                QueueUrl: url,
                MessageBody: message.Body,
                MessageAttributes: attributes,
                DelaySeconds: Math.min(maxDelaySeconds, seconds(Number(due) - this.#now())),
            })
            await this.#request('DeleteMessage', queue, { QueueUrl: url, ReceiptHandle: message.ReceiptHandle })
            return null
        }
        // The attribute is the message's to say, and sending to a queue is a narrower right than using the cache: a key
        // this driver did not write is never read (and so never forgotten); its job is unreadable, like a key gone.
        const named = attribute(spilledAttribute) ?? null
        const spilled = named !== null && spilledKey.test(named) ? named : null
        let envelope = message.Body
        if (named !== null) envelope = spilled === null ? '' : ((await this.#options.cache().get<string>(spilled)) ?? '')
        const job: ReservedJob = {
            id: message.MessageId,
            queue,
            envelope,
            attempts: Number(attribute(attemptsAttribute) ?? 0) + Number(message.Attributes?.ApproximateReceiveCount ?? 1),
        }
        this.#receipts.set(job, { url, handle: message.ReceiptHandle, spilled })
        return job
    }

    /** Whether an SQS error says the reservation is no longer this worker's. */
    #lost(error: unknown): boolean {
        return error instanceof SqsError && /ReceiptHandleIsInvalid|MessageNotInflight|InvalidParameterValue/.test(error.awsCode)
    }

    async ack(job: ReservedJob): Promise<void> {
        const receipt = this.#receipts.get(job)
        if (receipt === undefined) return
        try {
            await this.#request('DeleteMessage', job.queue, { QueueUrl: receipt.url, ReceiptHandle: receipt.handle })
        } catch (error) {
            if (this.#lost(error)) return
            throw error
        }
        this.#receipts.delete(job)
        if (receipt.spilled !== null) await this.#options.cache().forget(receipt.spilled)
    }

    async release(job: ReservedJob, delay: number, envelope: string): Promise<void> {
        const receipt = this.#receipts.get(job)
        if (receipt === undefined) return
        // Still ours? A lost reservation's handle is refused, and then the job is left to the worker that has it.
        try {
            await this.#request('ChangeMessageVisibility', job.queue, {
                QueueUrl: receipt.url,
                ReceiptHandle: receipt.handle,
                VisibilityTimeout: seconds(this.#options.retryAfter),
            })
        } catch (error) {
            if (this.#lost(error)) return
            throw error
        }
        const { due, ...wait } = this.#delay(receipt.url, delay, false)
        const { spilled: _spilled, ...message } = await this.#message(envelope, job.attempts, due)
        await this.#request('SendMessage', job.queue, { QueueUrl: receipt.url, ...message, ...wait, ...this.#fifo(receipt.url) })
        await this.ack(job)
    }

    async #attributes(queue: string): Promise<Record<string, string>> {
        const result = await this.#request<{ Attributes?: Record<string, string> }>('GetQueueAttributes', queue, {
            QueueUrl: this.url(queue),
            AttributeNames: ['ApproximateNumberOfMessages', 'ApproximateNumberOfMessagesNotVisible', 'ApproximateNumberOfMessagesDelayed'],
        })
        return result.Attributes ?? {}
    }

    /** SQS's own count, which may lag a few seconds behind. */
    async size(queue: string): Promise<number> {
        const attributes = await this.#attributes(queue)
        return (
            Number(attributes.ApproximateNumberOfMessages ?? 0) +
            Number(attributes.ApproximateNumberOfMessagesNotVisible ?? 0) +
            Number(attributes.ApproximateNumberOfMessagesDelayed ?? 0)
        )
    }

    /**
     * Purges the queue: SQS deletes every message, the ones workers hold included, and allows one purge a minute.
     * Returns how many were waiting.
     */
    async clear(queue: string): Promise<number> {
        const attributes = await this.#attributes(queue)
        const waiting = Number(attributes.ApproximateNumberOfMessages ?? 0) + Number(attributes.ApproximateNumberOfMessagesDelayed ?? 0)
        if (waiting === 0) return 0
        await this.#request('PurgeQueue', queue, { QueueUrl: this.url(queue) })
        return waiting
    }
}
