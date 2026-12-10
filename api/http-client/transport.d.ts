/** A request body as the transports take it. Every kind but a stream can be sent again (retries, 307 and 308 redirects). */
export type BodyValue = string | Uint8Array | Blob | FormData | URLSearchParams | ReadableStream<Uint8Array>;
/** One attempt of a request, ready to send. */
export interface TransportRequest {
    readonly method: string;
    readonly url: URL;
    readonly headers: Headers;
    readonly body: BodyValue | null;
    /** Aborts the attempt: its timeout, or the end of the unit of work. */
    readonly signal: AbortSignal;
}
/** The head of a response, and its body as a stream. */
export interface TransportResponse {
    readonly status: number;
    readonly statusText: string;
    readonly headers: Headers;
    /** The URL that answered, after any redirects. */
    readonly url: string;
    readonly body: ReadableStream<Uint8Array> | null;
    /**
     * What must stay reachable while the body waits to be read. Fetch cancels the unread body of a `Response` that is
     * garbage collected, which leaves an empty body to read later, so the fetch transport gives its `Response` here.
     */
    readonly owner?: object;
}
export type Transport = (request: TransportRequest) => Promise<TransportResponse>;
/**
 * Sends through the built-in fetch, which follows up to 20 redirects and decodes gzip, deflate, Brotli and Zstandard
 * bodies. Its connect timeout is undici's: 10 seconds.
 */
export declare const fetchTransport: Transport;
/** The underlying reason of a failure from fetch (`fetch failed` wraps it) or from a socket, for messages. */
export declare function failureReason(error: unknown): string;
