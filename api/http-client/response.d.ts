import { type ServerSentEvent } from './events.ts';
import type { TransportResponse } from './transport.ts';
/** How a response tells its request that the body is finished, or turns a failed read into the request's error. */
export interface BodyLifecycle {
    /** The body was read to the end, cancelled or failed: the attempt's timer stops. */
    done(): void;
    /** The body is about to be streamed: the total timeout becomes a wait between pieces. Returns what each piece calls. */
    streaming(): () => void;
    /** The error a failed read becomes: the timeout, the end of the unit of work, or a broken connection. */
    failure(error: unknown): Error;
}
/** Ends a response's body without reading it, so its connection is freed: used before a retry. */
export declare const discardBody: unique symbol;
interface ResponseInternals {
    readonly method: string;
    readonly lifecycle: BodyLifecycle;
    /** The most bytes the body may have (`http.safe()`), or null. */
    readonly limit: number | null;
}
/** The response to an outgoing request: `const user = await response.json<GitHubUser>()`. */
export declare class HttpResponse {
    #private;
    /** The status code: `200`, `404`. */
    readonly status: number;
    /** The status text the server sent, which may be empty. */
    readonly statusText: string;
    /** Whether the status is 2xx. */
    readonly ok: boolean;
    readonly headers: Headers;
    /** The URL that answered, after any redirects. */
    readonly url: string;
    constructor(response: TransportResponse, internals: ResponseInternals);
    /** The body as bytes. */
    bytes(): Promise<Uint8Array>;
    /** The body as text, decoded as UTF-8. */
    text(): Promise<string>;
    /** The body parsed as JSON. The type parameter says what the service sends; it is not checked. */
    json<T = unknown>(): Promise<T>;
    /**
     * The body as a stream, for a large download or a reply that arrives in pieces. While it streams, the timeout is the
     * longest wait for the next piece rather than for the whole body.
     */
    stream(): ReadableStream<Uint8Array>;
    /**
     * The server-sent events of a `text/event-stream` body, each once it is complete:
     * `for await (const event of response.events()) { … }`.
     */
    events(): AsyncIterable<ServerSentEvent>;
    /** Throws `HttpClientError` when the status is 4xx or 5xx; otherwise returns the response. */
    throw(): this;
    [discardBody](): Promise<void>;
}
export {};
