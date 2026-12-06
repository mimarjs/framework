/** One event of a `text/event-stream` response: `for await (const event of response.events())`. */
export declare class ServerSentEvent {
    /** The event's type: its `event:` field, or `message`. */
    readonly event: string;
    /** The `data:` lines, joined with line feeds. */
    readonly data: string;
    /** The last `id:` the stream sent, or null. */
    readonly id: string | null;
    constructor(event: string, data: string, id: string | null);
    /** The data parsed as JSON. The type parameter is what the stream sends; it is not checked. */
    json<T = unknown>(): T;
}
/** Reads the events of an event stream body. */
export declare function parseEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<ServerSentEvent>;
