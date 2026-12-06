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
    serverError: { code: 4200, message: 'Server error' },
    pongNotReceived: { code: 4201, message: 'Pong reply not received in time' },
    rateLimited: { code: 4301, message: 'Rate limit exceeded' },
    clientEvents: { code: 4301, message: 'Client events are accepted on private and presence channels only' },
    clientEventsDisabled: { code: 4301, message: 'The app does not have client messaging enabled.' },
    notAMember: { code: 4009, message: 'The client is not a member of the specified channel.' },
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

/**
 * A client event for the channel's other subscribers. Its data stays JSON rather than a string, as browsers sent it,
 * with the sender's `user_id` on a presence channel, which the server sets so a member cannot speak for another.
 */
export function clientEventFrame(event: string, channel: string, data: unknown, userId: unknown): string {
    const message: Record<string, unknown> = { event, channel, data: data ?? null }
    if (userId !== null && userId !== undefined) message.user_id = userId
    return JSON.stringify(message)
}

/** Who a presence subscription's `channel_data` says subscribes. */
export interface Member {
    /** The `user_id` as the application signed it, a string or a number; null when it names none. */
    readonly id: unknown
    /** The id as text, so the number 1 and the string "1" are one user; null when it names none. */
    readonly key: string | null
    /** The `user_info`, or null. */
    readonly info: unknown
}

/** What a message from a browser asks for. */
export type ClientMessage =
    | { readonly kind: 'ping' }
    | { readonly kind: 'pong' }
    | {
          readonly kind: 'subscribe'
          readonly channel: string
          readonly auth: string | null
          /** The `channel_data` exactly as sent, which the signature covers. */
          readonly channelData: string | null
          /** Who `channelData` says subscribes, or null without it. */
          readonly member: Member | null
      }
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

/** A `user_id` as text, so the number 1 and the string "1" are one user; null when there is none. */
function userKey(id: unknown): string | null {
    if (id === null || id === undefined) return null
    return typeof id === 'string' ? id : JSON.stringify(id)
}

/** The member a subscription's `channel_data` names; undefined when it is not a JSON object. */
function parseMember(channelData: string): Member | undefined {
    let data: unknown
    try {
        data = JSON.parse(channelData)
    } catch {
        return undefined
    }
    if (!isObject(data)) return undefined
    const id = data.user_id ?? null
    return { id, key: userKey(id), info: data.user_info ?? null }
}

/**
 * The presence change a message for subscribers announces: the user who joined (pusher_internal:member_added) or left
 * (pusher_internal:member_removed), by key. Null for any other message, and for a member without a user id.
 */
export function memberChange(text: string): { readonly added: boolean; readonly key: string } | null {
    if (!text.includes('"pusher_internal:member_')) return null
    try {
        const message = JSON.parse(text) as { event?: unknown; data?: unknown }
        const added = message.event === 'pusher_internal:member_added'
        if (!added && message.event !== 'pusher_internal:member_removed') return null
        const data = decoded(message.data)
        const key = isObject(data) ? userKey(data.user_id) : null
        return key === null ? null : { added, key }
    } catch {
        return null
    }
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
                const member = channelData === null ? null : parseMember(channelData)
                if (member === undefined) return invalid
                return { kind: 'subscribe', channel: fields.channel, auth, channelData, member }
            }
            default:
                return invalid
        }
    }
    if (typeof message.channel !== 'string') return invalid
    if (!event.startsWith('client-')) return { kind: 'ignored' }
    return { kind: 'client', event, channel: message.channel, data }
}

/**
 * Who may subscribe to a channel, by its name's prefix: anyone to a public channel; a connection the application
 * signed for to a private one (`private-`, `private-encrypted-` included, whose data the server passes on unread); a
 * signed member to a presence one (`presence-`).
 */
export type ChannelKind = 'public' | 'private' | 'presence'

export function channelKind(name: string): ChannelKind {
    if (name.startsWith('private-')) return 'private'
    if (name.startsWith('presence-')) return 'presence'
    return 'public'
}

/** Whether a channel replays its latest event to each new subscriber: `cache-`, `private-cache-`, `presence-cache-`. */
export function channelCaches(name: string): boolean {
    return /^(?:private-(?:encrypted-)?|presence-)?cache-/.test(name)
}

/** The longest channel name a connection may subscribe to, Pusher's limit. */
export const maxChannelName = 164
