/**
 * The body of `response`, as a stream that keeps `response` reachable until the body is read. Fetch cancels the unread
 * body of a `Response` that is garbage collected, so a body handed on without its `Response` can read as empty or cut
 * short. A body that is already being read, or was read, is given as it is: fetch leaves it alone.
 */
export declare function responseBody(response: Response): ReadableStream<Uint8Array> | null;
