// A small SQS for tests: the JSON protocol actions the sqs driver sends, served on a local port. Each queue runs on the
// clock the test gives it, so delays and visibility timeouts follow a test clock. Every request's SigV4 signature is
// checked, and a receipt handle is good only for the latest receive of its message, as SQS documents.
import { randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'
import { signAwsRequest } from '../../src/aws/index.ts'

export const sqsCredentials = { accessKeyId: 'AKIDTEST', secretAccessKey: 'test-secret' }
export const sqsRegion = 'eu-west-1'

interface Message {
    readonly id: string
    readonly body: string
    readonly attributes: Record<string, { DataType: string; StringValue: string }>
    readonly groupId: string | null
    visibleAt: number
    receives: number
    handle: string | null
}

interface Queue {
    readonly name: string
    readonly now: () => number
    readonly messages: Message[]
}

class SqsFault extends Error {
    readonly type: string

    constructor(type: string, message: string) {
        super(message)
        this.type = type
    }
}

const realNow = () => Temporal.Now.instant().epochMilliseconds

export class FakeSqs {
    readonly #server: Server
    readonly #queues = new Map<string, Queue>()
    /** Every request, in order: its action and its parsed body. */
    readonly requests: { action: string; body: Record<string, unknown> }[] = []
    origin = ''

    private constructor() {
        this.#server = createServer((request, response) => {
            let text = ''
            request.on('data', (chunk) => {
                text += String(chunk)
            })
            let gone = false
            response.on('close', () => {
                gone = true
            })
            request.on('end', () => {
                this.#handle(request.headers as Record<string, string>, text, () => gone)
                    .then((answer) => {
                        response.writeHead(200, { 'content-type': 'application/x-amz-json-1.0' })
                        response.end(JSON.stringify(answer))
                    })
                    .catch((error: unknown) => {
                        const fault = error instanceof SqsFault ? error : new SqsFault('InternalError', String(error))
                        response.writeHead(fault.type === 'SignatureDoesNotMatch' ? 403 : 400, {
                            'content-type': 'application/x-amz-json-1.0',
                        })
                        response.end(JSON.stringify({ __type: `com.amazonaws.sqs#${fault.type}`, message: fault.message }))
                    })
            })
        })
    }

    static async start(): Promise<FakeSqs> {
        const fake = new FakeSqs()
        await new Promise<void>((resolve) => fake.#server.listen(0, '127.0.0.1', resolve))
        fake.origin = `http://127.0.0.1:${(fake.#server.address() as AddressInfo).port}`
        return fake
    }

    /** The prefix of this fake's queue URLs, as SQS_PREFIX gives it. */
    get prefix(): string {
        return `${this.origin}/000000000000`
    }

    /** Makes a queue whose time is `now` (epoch milliseconds). */
    createQueue(name: string, now: () => number = realNow): string {
        const url = `${this.prefix}/${name}`
        if (!this.#queues.has(url)) this.#queues.set(url, { name, now, messages: [] })
        return url
    }

    /** The messages a queue holds, for assertions. */
    messages(name: string): readonly Message[] {
        return this.#queues.get(`${this.prefix}/${name}`)?.messages ?? []
    }

    async close(): Promise<void> {
        this.#server.closeAllConnections()
        await new Promise<void>((resolve) => this.#server.close(() => resolve()))
    }

    #check(headers: Record<string, string>, text: string) {
        const authorization = headers.authorization ?? ''
        const stamp = headers['x-amz-date'] ?? ''
        const at = Temporal.Instant.from(
            `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T${stamp.slice(9, 11)}:${stamp.slice(11, 13)}:${stamp.slice(13, 15)}Z`,
        )
        const expected = signAwsRequest(
            {
                method: 'POST',
                url: `http://${headers.host}/`,
                headers: { 'content-type': headers['content-type'] ?? '', 'x-amz-target': headers['x-amz-target'] ?? '' },
                body: text,
            },
            { region: sqsRegion, service: 'sqs', credentials: sqsCredentials, at },
        )
        if (authorization !== expected.headers.authorization) {
            throw new SqsFault('SignatureDoesNotMatch', 'The request signature we calculated does not match the signature you provided.')
        }
    }

    #queue(url: unknown): Queue {
        const queue = this.#queues.get(String(url))
        if (queue === undefined) throw new SqsFault('QueueDoesNotExist', 'The specified queue does not exist.')
        return queue
    }

    #byHandle(queue: Queue, handle: unknown): Message {
        const message = queue.messages.find((candidate) => candidate.handle !== null && candidate.handle === handle)
        if (message === undefined || message.visibleAt <= queue.now()) {
            throw new SqsFault('ReceiptHandleIsInvalid', `The receipt handle "${String(handle)}" is not valid.`)
        }
        return message
    }

    #send(queue: Queue, entry: Record<string, unknown>): string {
        const fifo = queue.name.endsWith('.fifo')
        if (fifo && entry.DelaySeconds !== undefined && entry.DelaySeconds !== 0) {
            throw new SqsFault('InvalidParameterValue', 'FIFO queues do not support per-message delays.')
        }
        if (fifo && entry.MessageGroupId === undefined) throw new SqsFault('MissingParameter', 'The request must contain MessageGroupId.')
        const id = randomUUID()
        queue.messages.push({
            id,
            body: String(entry.MessageBody),
            attributes: (entry.MessageAttributes ?? {}) as Message['attributes'],
            groupId: (entry.MessageGroupId as string | undefined) ?? null,
            visibleAt: queue.now() + Number(entry.DelaySeconds ?? 0) * 1000,
            receives: 0,
            handle: null,
        })
        return id
    }

    /** Answers one request; `gone` says the client hung up, which ends a long poll without receiving anything. */
    async #handle(headers: Record<string, string>, text: string, gone: () => boolean): Promise<unknown> {
        this.#check(headers, text)
        const action = String(headers['x-amz-target']).replace('AmazonSQS.', '')
        const body = JSON.parse(text) as Record<string, unknown>
        this.requests.push({ action, body })
        switch (action) {
            case 'CreateQueue':
                return { QueueUrl: this.createQueue(String(body.QueueName)) }
            case 'SendMessage': {
                return { MessageId: this.#send(this.#queue(body.QueueUrl), body) }
            }
            case 'SendMessageBatch': {
                const queue = this.#queue(body.QueueUrl)
                const entries = body.Entries as Record<string, unknown>[]
                return { Successful: entries.map((entry) => ({ Id: entry.Id, MessageId: this.#send(queue, entry) })), Failed: [] }
            }
            case 'ReceiveMessage': {
                const queue = this.#queue(body.QueueUrl)
                const until = realNow() + Number(body.WaitTimeSeconds ?? 0) * 1000
                for (;;) {
                    if (gone()) return {}
                    const taken = this.#receive(queue, Number(body.MaxNumberOfMessages ?? 1), Number(body.VisibilityTimeout ?? 30))
                    if (taken.length > 0 || realNow() >= until) return { Messages: taken }
                    await sleep(20)
                }
            }
            case 'DeleteMessage': {
                const queue = this.#queue(body.QueueUrl)
                const message = this.#byHandle(queue, body.ReceiptHandle)
                queue.messages.splice(queue.messages.indexOf(message), 1)
                return {}
            }
            case 'ChangeMessageVisibility': {
                const queue = this.#queue(body.QueueUrl)
                this.#byHandle(queue, body.ReceiptHandle).visibleAt = queue.now() + Number(body.VisibilityTimeout) * 1000
                return {}
            }
            case 'GetQueueAttributes': {
                const queue = this.#queue(body.QueueUrl)
                const now = queue.now()
                const count = (test: (message: Message) => boolean) => String(queue.messages.filter(test).length)
                return {
                    Attributes: {
                        ApproximateNumberOfMessages: count((message) => message.visibleAt <= now),
                        ApproximateNumberOfMessagesNotVisible: count((message) => message.visibleAt > now && message.receives > 0),
                        ApproximateNumberOfMessagesDelayed: count((message) => message.visibleAt > now && message.receives === 0),
                    },
                }
            }
            case 'PurgeQueue':
                this.#queue(body.QueueUrl).messages.length = 0
                return {}
            default:
                throw new SqsFault('InvalidAction', `The fake does not know ${action}.`)
        }
    }

    #receive(queue: Queue, max: number, visibility: number) {
        const now = queue.now()
        // A FIFO queue gives nothing from a message group while one of its messages is in flight.
        const busy = new Set(
            queue.messages.filter((message) => message.visibleAt > now && message.receives > 0).map((message) => message.groupId),
        )
        const taken = []
        for (const message of queue.messages) {
            if (taken.length >= max) break
            if (message.visibleAt > now) continue
            if (message.groupId !== null && busy.has(message.groupId)) continue
            message.receives++
            message.handle = randomUUID()
            message.visibleAt = now + visibility * 1000
            taken.push({
                MessageId: message.id,
                ReceiptHandle: message.handle,
                Body: message.body,
                Attributes: { ApproximateReceiveCount: String(message.receives) },
                ...(Object.keys(message.attributes).length > 0 ? { MessageAttributes: message.attributes } : {}),
            })
        }
        return taken
    }
}
