import diagnostics from 'node:diagnostics_channel';
import { type AttributeValue, type SpanHandle } from './span.ts';
/** What `tracing.span()` publishes. */
export interface TracingSpanEvent {
    readonly name: string;
    readonly attributes: Readonly<Record<string, AttributeValue | null | undefined>>;
}
/** Traces each `tracing.span()`: subscribe with `diagnostics.tracingChannel('mimar:tracing.span')`. */
export declare const tracingSpanChannel: diagnostics.TracingChannel<TracingSpanEvent, TracingSpanEvent>;
type Work<T> = (span: SpanHandle) => T | Promise<T>;
declare function span<T>(name: string, work: Work<T>): Promise<T>;
declare function span<T>(name: string, attributes: Readonly<Record<string, AttributeValue | null | undefined>>, work: Work<T>): Promise<T>;
export declare const tracing: Readonly<{
    /**
     * Runs `work` in a span of its own, a child of the current span: the queries and calls it makes are the span's
     * children. Outside a trace it starts one. The span records only the attributes it is given and set on it.
     *
     *     await tracing.span('import rows', { rows: rows.length }, async (span) => { … })
     */
    span: typeof span;
    /** The current trace's ids, or null outside a trace. */
    current(): {
        readonly traceId: string;
        readonly spanId: string;
        readonly sampled: boolean;
    } | null;
    /** The current span's W3C `traceparent`, to pass the trace to a process the framework does not call; null outside a trace. */
    traceparent(): string | null;
}>;
export {};
