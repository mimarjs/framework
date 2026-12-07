import type { SpanProcessor } from './exporter.ts';
import type { Attributes } from './span.ts';
/** A span of the OpenTelemetry SDK, as the bridge uses it. */
export interface OpenTelemetrySpan {
    spanContext(): {
        readonly traceId: string;
        readonly spanId: string;
    };
    setAttributes(attributes: Attributes): unknown;
    setStatus(status: {
        code: number;
        message?: string;
    }): unknown;
    updateName(name: string): unknown;
    end(endTime?: number): void;
}
/** An OpenTelemetry tracer, as the bridge uses it. `Context` is the API's context type. */
export interface OpenTelemetryTracer<Context = unknown> {
    startSpan(name: string, options?: {
        kind?: number;
        startTime?: number;
        attributes?: Attributes;
        root?: boolean;
    }, context?: Context): OpenTelemetrySpan;
}
/** The parts of `@opentelemetry/api` the bridge uses. */
export interface OpenTelemetryApi<Context = unknown> {
    readonly ROOT_CONTEXT: Context;
    readonly trace: {
        getTracer(name: string, version?: string): OpenTelemetryTracer<Context>;
        setSpan(context: Context, span: OpenTelemetrySpan): Context;
        setSpanContext(context: Context, spanContext: {
            traceId: string;
            spanId: string;
            traceFlags: number;
            isRemote?: boolean;
            traceState?: unknown;
        }): Context;
    };
}
/**
 * A span processor that hands the framework's spans to the OpenTelemetry SDK. Each span becomes a span of `tracer`
 * (by default `api.trace.getTracer('mimarjs')`), the child of its parent's; the framework's span takes the SDK span's
 * ids, so traces pass on to other services, and into log lines, with the ids the SDK exports.
 */
export declare function openTelemetry<Context>(api: OpenTelemetryApi<Context>, tracer?: OpenTelemetryTracer<Context>): SpanProcessor;
