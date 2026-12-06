// The Pusher HTTP API, which Pusher Channels, Laravel Reverb and other compatible servers answer: publishing events,
// in batches, and asking about channels and their users. Requests are signed with the app's secret; a refusal says
// whether trying again can help.
import { MimarError } from '../errors/index.ts'
import { http } from '../http-client/index.ts'
import type { DurationInput } from '../support/index.ts'
import { signedQuery } from './signature.ts'

/** Where a Pusher-compatible server is, and the app it publishes for. */
export interface PusherClientOptions {
    readonly appId: string
    readonly key: string
    readonly secret: string
    /** `https://api-mt1.pusher.com`, `http://localhost:8080`: scheme, host and port. */
    readonly url: string
    /** How long a request may take. Default 10 seconds. */
    readonly timeout?: DurationInput
    /** Seconds since the epoch, for the signature. */
    readonly now: () => number
}

/** One event of a batch: `client.triggerBatch([{ channel, name, data }])`. */
export interface PusherBatchEvent {
    readonly channel: string
    readonly name: string
    /** The data, as the JSON text subscribers receive. */
    readonly data: string
    readonly socketId?: string
}

/** What the server knows of a channel. */
export interface PusherChannelInfo {
    readonly occupied?: boolean
    readonly user_count?: number
    readonly subscription_count?: number
}

/** Thrown when the server refuses a request; `permanent` says whether trying again cannot help. */
export class BroadcastRejectedError extends MimarError {
    override readonly status: number
    readonly body: string
    /** A refusal of the request itself (a 4xx but 429), which another attempt would get again. */
    readonly permanent: boolean

    constructor(host: string, status: number, body: string) {
        const reason = body.trim() === '' ? '' : `: ${body.trim().slice(0, 300)}`
        super('E_BROADCAST_REJECTED', `The broadcasting server at ${host} refused the request with HTTP ${status}${reason}`)
        this.status = status
        this.body = body
        this.permanent = status >= 400 && status < 500 && status !== 429
    }
}

/** The most channels one event goes to in one request, and the most events in one batch. */
const channelsPerEvent = 100
const eventsPerBatch = 10

function chunks<T>(items: readonly T[], size: number): T[][] {
    const out: T[][] = []
    for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size))
    return out
}

/** A client of the Pusher HTTP API, for one app. */
export class PusherClient {
    readonly #options: PusherClientOptions
    readonly #base: URL

    constructor(options: PusherClientOptions) {
        this.#options = options
        this.#base = new URL(options.url)
    }

    /** The app's key, which browsers connect with. */
    get key(): string {
        return this.#options.key
    }

    /** Publishes one event on channels, leaving out `socketId`; more than 100 channels go in several requests. */
    async trigger(
        channels: readonly string[],
        name: string,
        data: string,
        options: { readonly socketId?: string | null } = {},
    ): Promise<void> {
        for (const some of chunks(channels, channelsPerEvent)) {
            const body: Record<string, unknown> = { name, channels: some, data }
            if (options.socketId != null) body.socket_id = options.socketId
            await this.#request('POST', 'events', JSON.stringify(body))
        }
    }

    /** Publishes several events, ten to a request. */
    async triggerBatch(events: readonly PusherBatchEvent[]): Promise<void> {
        for (const some of chunks(events, eventsPerBatch)) {
            const batch = some.map((event) => ({
                channel: event.channel,
                name: event.name,
                data: event.data,
                ...(event.socketId === undefined ? {} : { socket_id: event.socketId }),
            }))
            await this.#request('POST', 'batch_events', JSON.stringify({ batch }))
        }
    }

    /** The occupied channels, by name: all, or those starting with `prefix`; `info: ['user_count']` for presence channels. */
    async channels(
        options: { readonly prefix?: string; readonly info?: readonly string[] } = {},
    ): Promise<Record<string, PusherChannelInfo>> {
        const params: Record<string, string> = {}
        if (options.prefix !== undefined) params.filter_by_prefix = options.prefix
        if (options.info !== undefined && options.info.length > 0) params.info = options.info.join(',')
        const answer = (await this.#request('GET', 'channels', null, params)) as { channels?: Record<string, PusherChannelInfo> }
        return answer.channels ?? {}
    }

    /** One channel: whether it is occupied, and with `info`, its user and subscription counts. */
    async channel(name: string, info: readonly string[] = []): Promise<PusherChannelInfo> {
        const params: Record<string, string> = info.length > 0 ? { info: info.join(',') } : {}
        return (await this.#request('GET', `channels/${encodeURIComponent(name)}`, null, params)) as PusherChannelInfo
    }

    /** The users on a presence channel. */
    async users(name: string): Promise<readonly { readonly id: string }[]> {
        const answer = (await this.#request('GET', `channels/${encodeURIComponent(name)}/users`, null)) as { users?: { id: string }[] }
        return answer.users ?? []
    }

    async #request(method: 'GET' | 'POST', resource: string, body: string | null, params: Record<string, string> = {}): Promise<unknown> {
        const base = this.#base.pathname.replace(/\/+$/, '')
        const path = `${base}/apps/${encodeURIComponent(this.#options.appId)}/${resource}`
        const query = signedQuery({
            method,
            path,
            key: this.#options.key,
            secret: this.#options.secret,
            body,
            timestamp: this.#options.now(),
            params,
        })
        const url = `${this.#base.origin}${path}?${query}`
        const client = http.timeout(this.#options.timeout ?? '10 seconds')
        const response =
            body === null
                ? await client.get(url, { headers: { accept: 'application/json' } })
                : await client.post(url, { body, contentType: 'application/json', headers: { accept: 'application/json' } })
        const text = await response.text()
        if (response.status >= 400) throw new BroadcastRejectedError(this.#base.host, response.status, text)
        if (text.trim() === '') return {}
        try {
            return JSON.parse(text) as unknown
        } catch {
            return {}
        }
    }
}
