import type { ActiveSpan } from '../scope/index.ts';
/** What a span stands for, as OpenTelemetry names it: a request served, a call to another service, a job run, … */
export type SpanKind = 'internal' | 'server' | 'client' | 'producer' | 'consumer';
export type AttributeValue = string | number | boolean | readonly string[] | readonly number[] | readonly boolean[];
export type Attributes = Readonly<Record<string, AttributeValue>>;
/** How a span ended: `error` with a short description that holds no data, or `unset`. */
export interface SpanStatus {
    readonly code: 'unset' | 'error';
    readonly message: string | null;
}
/** A span as span processors read it. */
export interface ReadableSpan extends ActiveSpan {
    readonly name: string;
    readonly kind: SpanKind;
    /** The parent's span id, or null for the first span of the trace in this service. */
    readonly parentSpanId: string | null;
    /** Whether the parent is in another process: the caller of a request, or the code that dispatched a job. */
    readonly remoteParent: boolean;
    /** Epoch milliseconds, with fractions. */
    readonly startTime: number;
    /** Epoch milliseconds, with fractions; null while the span is open. */
    readonly endTime: number | null;
    readonly attributes: Attributes;
    readonly status: SpanStatus;
}
/** The span `tracing.span()` gives its work: to add attributes as the work learns them. */
export interface SpanHandle {
    readonly traceId: string;
    readonly spanId: string;
    setAttribute(key: string, value: AttributeValue | null | undefined): SpanHandle;
    setAttributes(attributes: Readonly<Record<string, AttributeValue | null | undefined>>): SpanHandle;
}
/** The time on the real clock, in epoch milliseconds with fractions: spans measure real time, not a test's clock. */
export declare function spanClock(): number;
/** A span the tracer made. Processors read it as a ReadableSpan; `tracing.span()` hands it on as a SpanHandle. */
export declare class Span implements ReadableSpan, SpanHandle {
    #private;
    readonly sampled: boolean;
    readonly traceState: string | null;
    readonly kind: SpanKind;
    readonly parentSpanId: string | null;
    readonly remoteParent: boolean;
    readonly startTime: number;
    constructor(init: {
        readonly name: string;
        readonly kind: SpanKind;
        readonly traceId: string;
        readonly spanId: string;
        readonly sampled: boolean;
        readonly traceState: string | null;
        readonly parentSpanId: string | null;
        readonly remoteParent: boolean;
        readonly attributes?: Readonly<Record<string, AttributeValue | null | undefined>>;
    });
    get traceId(): string;
    get spanId(): string;
    get name(): string;
    /**
     * Takes the ids another tracing library gave its own span for this one, before the span's work runs: the trace
     * then passes on to other services with the ids that library exports.
     */
    adopt(ids: {
        readonly traceId: string;
        readonly spanId: string;
    }): void;
    get endTime(): number | null;
    get attributes(): Attributes;
    get status(): SpanStatus;
    get ended(): boolean;
    /** Sets an attribute. Null and undefined leave it unset; values that are not attribute values are ignored. */
    setAttribute(key: string, value: AttributeValue | null | undefined): this;
    setAttributes(attributes: Readonly<Record<string, AttributeValue | null | undefined>>): this;
    /** Renames the span: a request's span takes its route's name once the route is known. */
    rename(name: string): this;
    /** Marks the span failed, with a short description and the kind of failure (`error.type`). */
    fail(message: string, type: string): this;
    /** Ends the span now. Later calls change nothing. */
    end(): void;
}
/** The span `tracing.span()` gives its work when nothing traces: it records nothing. */
export declare const noSpan: SpanHandle;
