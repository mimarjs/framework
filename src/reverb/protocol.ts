// The Pusher protocol's messages, as the WebSocket server reads and writes them. Every message is a JSON object with an
// `event`; the server's own messages carry their `data` as JSON encoded in a string, which is how pusher-js reads it.

/** A protocol error the server reports with `pusher:error`. 4000–4099 tell clients not to reconnect; 4200–4299 to reconnect. */
export interface PusherError {
    readonly code: number
    readonly message: string
}

export const pusherErrors = Object.freeze({
    unknownApp: { code: 4001, message: 'Application does not exist' },
    overQuota: { code: 4004, message: 'Application is over connection quota' },
    originNotAllowed: { code: 4009, message: 'Origin not allowed' },
    unauthorized: { code: 4009, message: 'Connection is unauthorized' },
    invalidMessage: { code: 4200, message: 'Invalid message format' },
    shuttingDown: { code: 4200, message: 'Server is shutting down' },
    pongNotReceived: { code: 4201, message: 'Pong reply not received in time' },
    rateLimited: { code: 4301, message: 'Rate limit exceeded' },
    clientEvents: { code: 4301, message: 'Client events are accepted on private and presence channels only' },
} satisfies Record<string, PusherError>)

/** A message for a connection: `{"event":…,"data":"…","channel":…}`, with `data` encoded as a string. */
export function frame(event: string, data?: string | object, channel?: string): string {
    const message: Record<string, unknown> = { event }
    if (data !== undefined) message.data = typeof data === 'string' ? data : JSON.stringify(data)
    if (channel !== undefined) message.channel = channel
    return JSON.stringify(message)
}

export function errorFrame(error: PusherError): string {
    return frame('pusher:error', { code: error.code, message: error.message })
}

/** What a message from a browser asks for. */
export type ClientMessage =
    | { readonly kind: 'ping' }
    | { readonly kind: 'pong' }
    | { readonly kind: 'subscribe'; readonly channel: string; readonly auth: string | null; readonly channelData: string | null }
    | { readonly kind: 'unsubscribe'; readonly channel: string }
    | { readonly kind: 'client'; readonly event: string; readonly channel: string; readonly data: unknown }
    | { readonly kind: 'ignored' }
    | { readonly kind: 'invalid' }

const invalid: ClientMessage = Object.freeze({ kind: 'invalid' })

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** `data` as sent: an object, or JSON encoded in a string, as pusher-js sends it. */
function decoded(data: unknown): unknown {
    if (typeof data !== 'string') return data
    try {
        return JSON.parse(data) as unknown
    } catch {
        return data
    }
}

function optionalString(value: unknown): string | null | undefined {
    if (value === undefined || value === null) return null
    return typeof value === 'string' ? value : undefined
}

/** Reads one message from a browser. */
export function parseMessage(text: string): ClientMessage {
    let message: unknown
    try {
        message = JSON.parse(text)
    } catch {
        return invalid
    }
    if (!isObject(message) || typeof message.event !== 'string') return invalid
    const event = message.event
    const data = decoded(message.data)
    if (event.startsWith('pusher:')) {
        if (data !== undefined && data !== null && !isObject(data)) return invalid
        switch (event) {
            case 'pusher:ping':
                return { kind: 'ping' }
            case 'pusher:pong':
                return { kind: 'pong' }
            case 'pusher:subscribe':
            case 'pusher:unsubscribe': {
                const fields = isObject(data) ? data : {}
                if (typeof fields.channel !== 'string') return invalid
                if (event === 'pusher:unsubscribe') return { kind: 'unsubscribe', channel: fields.channel }
                const auth = optionalString(fields.auth)
                const channelData = optionalString(fields.channel_data)
                if (auth === undefined || channelData === undefined) return invalid
                return { kind: 'subscribe', channel: fields.channel, auth, channelData }
            }
            default:
                return invalid
        }
    }
    if (typeof message.channel !== 'string') return invalid
    if (!event.startsWith('client-')) return { kind: 'ignored' }
    return { kind: 'client', event, channel: message.channel, data }
}

/** Who may subscribe to a channel, by its name's prefix. */
export type ChannelKind = 'public' | 'private' | 'presence'

export function channelKind(name: string): ChannelKind {
    if (name.startsWith('private-')) return 'private'
    if (name.startsWith('presence-')) return 'presence'
    return 'public'
}

/** The longest channel name a connection may subscribe to, Pusher's limit. */
export const maxChannelName = 164
