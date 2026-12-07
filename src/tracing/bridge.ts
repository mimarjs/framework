// The OpenTelemetry bridge: a span processor that makes a span of the OpenTelemetry SDK for each of the framework's,
// for a team that already runs the SDK and its exporters. It is typed against the parts of `@opentelemetry/api` it
// uses, so the framework does not depend on the package: pass the package itself.
//
//     import * as otel from '@opentelemetry/api'
//     app.tracing().processor(openTelemetry(otel))
import type { SpanProcessor } from './exporter.ts'
import type { Attributes, ReadableSpan, SpanKind } from './span.ts'

/** A span of the OpenTelemetry SDK, as the bridge uses it. */
export interface OpenTelemetrySpan {
    spanContext(): { readonly traceId: string; readonly spanId: string }
    setAttributes(attributes: Attributes): unknown
    setStatus(status: { code: number; message?: string }): unknown
    updateName(name: string): unknown
    end(endTime?: number): void
}

/** An OpenTelemetry tracer, as the bridge uses it. `Context` is the API's context type. */
export interface OpenTelemetryTracer<Context = unknown> {
    startSpan(
        name: string,
        options?: { kind?: number; startTime?: number; attributes?: Attributes; root?: boolean },
        context?: Context,
    ): OpenTelemetrySpan
}

/** The parts of `@opentelemetry/api` the bridge uses. */
export interface OpenTelemetryApi<Context = unknown> {
    readonly ROOT_CONTEXT: Context
    readonly trace: {
        getTracer(name: string, version?: string): OpenTelemetryTracer<Context>
        setSpan(context: Context, span: OpenTelemetrySpan): Context
        setSpanContext(
            context: Context,
            spanContext: { traceId: string; spanId: string; traceFlags: number; isRemote?: boolean; traceState?: unknown },
        ): Context
    }
}

/** `@opentelemetry/api`'s SpanKind: its numbers, which are not OTLP's. */
const kinds: Record<SpanKind, number> = { internal: 0, server: 1, client: 2, producer: 3, consumer: 4 }

/**
 * A span processor that hands the framework's spans to the OpenTelemetry SDK. Each span becomes a span of `tracer`
 * (by default `api.trace.getTracer('mimarjs')`), the child of its parent's; the framework's span takes the SDK span's
 * ids, so traces pass on to other services, and into log lines, with the ids the SDK exports.
 */
export function openTelemetry<Context>(
    api: OpenTelemetryApi<Context>,
    tracer: OpenTelemetryTracer<Context> = api.trace.getTracer('mimarjs'),
): SpanProcessor {
    const open = new Map<string, OpenTelemetrySpan>()
    return {
        onStart(span: ReadableSpan) {
            const parent = span.parentSpanId === null ? undefined : open.get(span.parentSpanId)
            const context =
                parent !== undefined
                    ? api.trace.setSpan(api.ROOT_CONTEXT, parent)
                    : span.parentSpanId !== null
                      ? api.trace.setSpanContext(api.ROOT_CONTEXT, {
                            traceId: span.traceId,
                            spanId: span.parentSpanId,
                            traceFlags: 1,
                            isRemote: span.remoteParent,
                        })
                      : api.ROOT_CONTEXT
            const created = tracer.startSpan(
                span.name,
                { kind: kinds[span.kind], startTime: span.startTime, attributes: span.attributes, root: context === api.ROOT_CONTEXT },
                context,
            )
            const ids = created.spanContext()
            open.set(ids.spanId, created)
            return { traceId: ids.traceId, spanId: ids.spanId }
        },
        onEnd(span: ReadableSpan) {
            const created = open.get(span.spanId)
            if (created === undefined) return
            open.delete(span.spanId)
            created.updateName(span.name)
            created.setAttributes(span.attributes)
            if (span.status.code === 'error')
                created.setStatus({ code: 2, ...(span.status.message === null ? {} : { message: span.status.message }) })
            created.end(span.endTime ?? undefined)
        },
    }
}
