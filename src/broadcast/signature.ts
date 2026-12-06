// The Pusher protocol's two signatures: the `auth` a browser's subscription to a private or presence channel carries,
// and the signed query string of every HTTP API request. Both are HMAC-SHA256 with the app's secret, in hex.
import { createHash, createHmac } from 'node:crypto'

/** HMAC-SHA256 of `text` with `secret`, in hex. */
export function pusherHmac(secret: string, text: string): string {
    return createHmac('sha256', secret).update(text).digest('hex')
}

/** What the auth endpoint answers a subscription with, and what the WebSocket server checks. */
export interface ChannelAuth {
    /** `key:HMAC-SHA256(socket_id:channel[:channel_data], secret)`. */
    readonly auth: string
    /** A presence channel's member: `{"user_id":1,"user_info":{…}}`, exactly as signed. */
    readonly channel_data?: string
}

/** Signs a subscription to a private or presence channel. */
export function signChannel(key: string, secret: string, socketId: string, channel: string, channelData?: string): ChannelAuth {
    const signed = channelData === undefined ? `${socketId}:${channel}` : `${socketId}:${channel}:${channelData}`
    const auth = `${key}:${pusherHmac(secret, signed)}`
    return channelData === undefined ? { auth } : { auth, channel_data: channelData }
}

/** What a signed HTTP API request is made of. */
export interface SignRequest {
    readonly method: string
    /** The path, from `/apps/`: `/apps/3/events`. */
    readonly path: string
    readonly key: string
    readonly secret: string
    /** The body as sent, or null for a request without one. */
    readonly body: string | null
    /** Seconds since the epoch. */
    readonly timestamp: number
    /** The request's own parameters, such as `info` or `filter_by_prefix`. */
    readonly params?: Readonly<Record<string, string>>
}

/**
 * The query string of a signed HTTP API request: the parameters with `auth_key`, `auth_timestamp`, `auth_version` and
 * (with a body) `body_md5`, sorted by name and not escaped, then `auth_signature`, the HMAC of the method, the path and
 * that string, one per line.
 */
export function signedQuery(request: SignRequest): string {
    const params: Record<string, string> = {
        ...request.params,
        auth_key: request.key,
        auth_timestamp: String(request.timestamp),
        auth_version: '1.0',
    }
    if (request.body !== null) params.body_md5 = createHash('md5').update(request.body).digest('hex')
    const query = Object.keys(params)
        .sort()
        .map((name) => `${name}=${params[name]}`)
        .join('&')
    const signature = pusherHmac(request.secret, `${request.method.toUpperCase()}\n${request.path}\n${query}`)
    return `${query}&auth_signature=${signature}`
}
