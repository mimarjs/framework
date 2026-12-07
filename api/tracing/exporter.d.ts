import type { Attributes, ReadableSpan } from './span.ts';
/**
 * Receives spans as they start and end: the OTLP exporter, or a bridge that hands them to another tracing library.
 * Register one with `app.tracing().processor(…)`.
 */
export interface SpanProcessor {
    /**
     * Called when a sampled span starts, before its work runs. A processor that makes spans of its own, such as the
     * OpenTelemetry bridge, may return their ids: the span takes them, so the ids that pass to other services and into
     * log lines are the ones that library exports.
     */
    onStart?(span: ReadableSpan): void | {
        readonly traceId: string;
        readonly spanId: string;
    };
    /** Called when a sampled span ends. */
    onEnd(span: ReadableSpan): void;
    /** Sends what it holds. Called before the application closes, and by `tracing.flush()`. */
    flush?(): Promise<void>;
    /** Sends what it holds and stops. Called when the application closes. */
    close?(): Promise<void>;
}
export interface OtlpExporterOptions {
    /** The collector's traces URL: `http://localhost:4318/v1/traces`. */
    readonly endpoint: string;
    readonly headers?: Readonly<Record<string, string>>;
    /** The service's attributes: `service.name` and the rest. */
    readonly resource: Attributes;
    /** The instrumentation scope named in each export. */
    readonly scope: {
        readonly name: string;
        readonly version: string;
    };
    /** Milliseconds between exports. */
    readonly delay?: number;
    /** Spans kept while they wait; past it the oldest are dropped. */
    readonly maxQueue?: number;
    /** Spans per export. */
    readonly maxBatch?: number;
    /** Milliseconds an export may take. */
    readonly timeout?: number;
    /** Told when exports start failing and when spans start being dropped, once until things are well again. */
    readonly warn?: (message: string, context: Record<string, unknown>) => void;
    /** The fetch to send with: tests pass their own. */
    readonly fetch?: typeof fetch;
}
/** The OTLP/JSON body of an export: one resource, one instrumentation scope, the spans. */
export declare function encodeSpans(resource: Attributes, scope: {
    readonly name: string;
    readonly version: string;
}, spans: readonly ReadableSpan[]): object;
/** Sends ended spans to an OTLP/HTTP collector, as JSON, in batches. */
export declare class OtlpExporter implements SpanProcessor {
    #private;
    constructor(options: OtlpExporterOptions);
    /** Spans dropped because the queue was full. */
    get dropped(): number;
    /** Spans the collector accepted. */
    get exported(): number;
    /** Spans waiting for an export. */
    get waiting(): number;
    onEnd(span: ReadableSpan): void;
    /** Sends every waiting span, in batches, and resolves when the collector has answered. */
    flush(): Promise<void>;
    close(): Promise<void>;
}
