import { type ActiveSpan } from '../scope/index.ts';
/** A trace's position in another process: an incoming request's `traceparent`, or a queued job's. */
export interface RemoteContext {
    readonly traceId: string;
    readonly spanId: string;
    readonly sampled: boolean;
    readonly traceState: string | null;
}
/** A new trace id: 32 lowercase hex characters, never all zeros. */
export declare function newTraceId(): string;
/** A new span id: 16 lowercase hex characters, never all zeros. */
export declare function newSpanId(): string;
/** The `traceparent` header of a span: `00-<trace id>-<span id>-<01 when sampled, else 00>`. */
export declare function formatTraceparent(span: ActiveSpan): string;
/**
 * Reads a `traceparent` header, with its `tracestate`. Null when there is none or it is not valid: version `ff`, ids of
 * zeros, upper case, or a version 00 header with more parts. A later version's extra parts are ignored.
 */
export declare function parseTraceparent(header: string | null | undefined, traceState?: string | null): RemoteContext | null;
/** The current span's `traceparent`, to pass a trace on to another process; null outside a trace. */
export declare function currentTraceparent(): string | null;
