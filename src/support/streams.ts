// The body of a fetch response, handed on without the response.

/**
 * The body of `response`, as a stream that keeps `response` reachable until the body is read. Fetch cancels the unread
 * body of a `Response` that is garbage collected, so a body handed on without its `Response` can read as empty or cut
 * short. A body that is already being read, or was read, is given as it is: fetch leaves it alone.
 */
export function responseBody(response: Response): ReadableStream<Uint8Array> | null {
    const body = response.body
    if (body === null || body.locked || response.bodyUsed) return body
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null
    return new ReadableStream<Uint8Array>(
        {
            // Both read `response`, not `body`: that keeps the Response reachable for as long as this stream is.
            async pull(controller) {
                reader ??= response.body!.getReader()
                const { done, value } = await reader.read()
                if (done) controller.close()
                else controller.enqueue(value)
            },
            cancel: (reason) => (reader === null ? response.body!.cancel(reason) : reader.cancel(reason)),
        },
        // Nothing is read before it is asked for, so a stream that is dropped unread still lets fetch cancel the body.
        { highWaterMark: 0 },
    )
}
