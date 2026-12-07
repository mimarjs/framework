// The `tracing` helper: spans of the application's own, and the current trace's ids. `tracing.span()` publishes on the
// `mimar:tracing.span` channel like the framework's own work, so it costs nothing when nothing traces.
import diagnostics from 'node:diagnostics_channel'
import { activeSpan } from '../scope/index.ts'
import { currentTraceparent } from './context.ts'
import { type AttributeValue, noSpan, Span, type SpanHandle } from './span.ts'

/** What `tracing.span()` publishes. */
export interface TracingSpanEvent {
    readonly name: string
    readonly attributes: Readonly<Record<string, AttributeValue | null | undefined>>
}

/** Traces each `tracing.span()`: subscribe with `diagnostics.tracingChannel('mimar:tracing.span')`. */
export const tracingSpanChannel = diagnostics.tracingChannel<TracingSpanEvent>('mimar:tracing.span')

type Work<T> = (span: SpanHandle) => T | Promise<T>

function span<T>(name: string, work: Work<T>): Promise<T>
function span<T>(name: string, attributes: Readonly<Record<string, AttributeValue | null | undefined>>, work: Work<T>): Promise<T>
function span<T>(
    name: string,
    attributesOrWork: Readonly<Record<string, AttributeValue | null | undefined>> | Work<T>,
    maybeWork?: Work<T>,
): Promise<T> {
    const work = (typeof attributesOrWork === 'function' ? attributesOrWork : maybeWork) as Work<T>
    const attributes = typeof attributesOrWork === 'function' ? {} : attributesOrWork
    if (!tracingSpanChannel.hasSubscribers) return (async () => work(noSpan))()
    const outer = activeSpan()
    return tracingSpanChannel.tracePromise(
        async () => {
            const inner = activeSpan()
            return work(inner !== outer && inner instanceof Span ? inner : noSpan)
        },
        { name, attributes },
    )
}

export const tracing = Object.freeze({
    /**
     * Runs `work` in a span of its own, a child of the current span: the queries and calls it makes are the span's
     * children. Outside a trace it starts one. The span records only the attributes it is given and set on it.
     *
     *     await tracing.span('import rows', { rows: rows.length }, async (span) => { … })
     */
    span,
    /** The current trace's ids, or null outside a trace. */
    current(): { readonly traceId: string; readonly spanId: string; readonly sampled: boolean } | null {
        const current = activeSpan()
        return current === undefined ? null : { traceId: current.traceId, spanId: current.spanId, sampled: current.sampled }
    },
    /** The current span's W3C `traceparent`, to pass the trace to a process the framework does not call; null outside a trace. */
    traceparent(): string | null {
        return currentTraceparent()
    },
})
