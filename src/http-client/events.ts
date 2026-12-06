// Server-sent events, read from a response body as the HTML standard's event stream parser does: lines end in CR, LF
// or CRLF, a blank line dispatches the event, `:` starts a comment, and an event cut off by the end of the stream is
// dropped.
import { MimarError } from '../errors/index.ts'

/** One event of a `text/event-stream` response: `for await (const event of response.events())`. */
export class ServerSentEvent {
    /** The event's type: its `event:` field, or `message`. */
    readonly event: string
    /** The `data:` lines, joined with line feeds. */
    readonly data: string
    /** The last `id:` the stream sent, or null. */
    readonly id: string | null

    constructor(event: string, data: string, id: string | null) {
        this.event = event
        this.data = data
        this.id = id
    }

    /** The data parsed as JSON. The type parameter is what the stream sends; it is not checked. */
    json<T = unknown>(): T {
        try {
            return JSON.parse(this.data) as T
        } catch (error) {
            throw new MimarError('E_HTTP_CLIENT_INVALID_JSON', `The ${this.event} event's data is not JSON: ${(error as Error).message}`)
        }
    }
}

/** Reads the events of an event stream body. */
export async function* parseEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<ServerSentEvent> {
    const decoder = new TextDecoder('utf-8', { ignoreBOM: false })
    let pending = ''
    let type = ''
    let data: string[] = []
    let lastId: string | null = null
    // A CR at the end of one chunk may be the first half of a CRLF split across two chunks.
    let skipLineFeed = false

    const line = (text: string): ServerSentEvent | null => {
        if (text === '') {
            const event = data.length === 0 ? null : new ServerSentEvent(type === '' ? 'message' : type, data.join('\n'), lastId)
            type = ''
            data = []
            return event
        }
        if (text.startsWith(':')) return null
        const colon = text.indexOf(':')
        const field = colon === -1 ? text : text.slice(0, colon)
        let value = colon === -1 ? '' : text.slice(colon + 1)
        if (value.startsWith(' ')) value = value.slice(1)
        if (field === 'event') type = value
        else if (field === 'data') data.push(value)
        else if (field === 'id' && !value.includes('\0')) lastId = value
        return null
    }

    for await (const chunk of body) {
        pending += decoder.decode(chunk, { stream: true })
        if (skipLineFeed && pending.startsWith('\n')) pending = pending.slice(1)
        skipLineFeed = false
        for (;;) {
            const end = pending.search(/[\r\n]/)
            if (end === -1) break
            const text = pending.slice(0, end)
            if (pending[end] === '\r') {
                if (end + 1 === pending.length) {
                    skipLineFeed = true
                    pending = ''
                } else pending = pending.slice(pending[end + 1] === '\n' ? end + 2 : end + 1)
            } else pending = pending.slice(end + 1)
            const event = line(text)
            if (event !== null) yield event
        }
    }
}
