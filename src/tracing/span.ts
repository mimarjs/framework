// A span: one timed piece of a trace, with a name, a kind, attributes and a status. The tracer makes one for each call
// traced on a framework channel and for each `tracing.span()`; span processors, such as the OTLP exporter, receive
// them as they start and end.
import type { ActiveSpan } from '../scope/index.ts'

/** What a span stands for, as OpenTelemetry names it: a request served, a call to another service, a job run, … */
export type SpanKind = 'internal' | 'server' | 'client' | 'producer' | 'consumer'

export type AttributeValue = string | number | boolean | readonly string[] | readonly number[] | readonly boolean[]

export type Attributes = Readonly<Record<string, AttributeValue>>

/** How a span ended: `error` with a short description that holds no data, or `unset`. */
export interface SpanStatus {
    readonly code: 'unset' | 'error'
    readonly message: string | null
}

/** A span as span processors read it. */
export interface ReadableSpan extends ActiveSpan {
    readonly name: string
    readonly kind: SpanKind
    /** The parent's span id, or null for the first span of the trace in this service. */
    readonly parentSpanId: string | null
    /** Whether the parent is in another process: the caller of a request, or the code that dispatched a job. */
    readonly remoteParent: boolean
    /** Epoch milliseconds, with fractions. */
    readonly startTime: number
    /** Epoch milliseconds, with fractions; null while the span is open. */
    readonly endTime: number | null
    readonly attributes: Attributes
    readonly status: SpanStatus
}

/** The span `tracing.span()` gives its work: to add attributes as the work learns them. */
export interface SpanHandle {
    readonly traceId: string
    readonly spanId: string
    setAttribute(key: string, value: AttributeValue | null | undefined): SpanHandle
    setAttributes(attributes: Readonly<Record<string, AttributeValue | null | undefined>>): SpanHandle
}

/** The time on the real clock, in epoch milliseconds with fractions: spans measure real time, not a test's clock. */
export function spanClock(): number {
    return performance.timeOrigin + performance.now()
}

function valid(value: unknown): value is AttributeValue {
    if (typeof value === 'string' || typeof value === 'boolean') return true
    if (typeof value === 'number') return Number.isFinite(value)
    if (!Array.isArray(value)) return false
    const kind = typeof value[0]
    return value.every((item) => typeof item === kind && (kind !== 'number' || Number.isFinite(item)))
}

/** A span the tracer made. Processors read it as a ReadableSpan; `tracing.span()` hands it on as a SpanHandle. */
export class Span implements ReadableSpan, SpanHandle {
    #traceId: string
    #spanId: string
    readonly sampled: boolean
    readonly traceState: string | null
    readonly kind: SpanKind
    readonly parentSpanId: string | null
    readonly remoteParent: boolean
    readonly startTime: number
    #name: string
    #endTime: number | null = null
    readonly #attributes: Record<string, AttributeValue> = {}
    #status: SpanStatus = { code: 'unset', message: null }

    constructor(init: {
        readonly name: string
        readonly kind: SpanKind
        readonly traceId: string
        readonly spanId: string
        readonly sampled: boolean
        readonly traceState: string | null
        readonly parentSpanId: string | null
        readonly remoteParent: boolean
        readonly attributes?: Readonly<Record<string, AttributeValue | null | undefined>>
    }) {
        this.#name = init.name
        this.kind = init.kind
        this.#traceId = init.traceId
        this.#spanId = init.spanId
        this.sampled = init.sampled
        this.traceState = init.traceState
        this.parentSpanId = init.parentSpanId
        this.remoteParent = init.remoteParent
        this.startTime = spanClock()
        if (init.attributes !== undefined) this.setAttributes(init.attributes)
    }

    get traceId(): string {
        return this.#traceId
    }

    get spanId(): string {
        return this.#spanId
    }

    get name(): string {
        return this.#name
    }

    /**
     * Takes the ids another tracing library gave its own span for this one, before the span's work runs: the trace
     * then passes on to other services with the ids that library exports.
     */
    adopt(ids: { readonly traceId: string; readonly spanId: string }): void {
        if (/^[0-9a-f]{32}$/.test(ids.traceId) && /^[0-9a-f]{16}$/.test(ids.spanId)) {
            this.#traceId = ids.traceId
            this.#spanId = ids.spanId
        }
    }

    get endTime(): number | null {
        return this.#endTime
    }

    get attributes(): Attributes {
        return this.#attributes
    }

    get status(): SpanStatus {
        return this.#status
    }

    get ended(): boolean {
        return this.#endTime !== null
    }

    /** Sets an attribute. Null and undefined leave it unset; values that are not attribute values are ignored. */
    setAttribute(key: string, value: AttributeValue | null | undefined): this {
        if (this.#endTime === null && value !== null && value !== undefined && valid(value)) this.#attributes[key] = value
        return this
    }

    setAttributes(attributes: Readonly<Record<string, AttributeValue | null | undefined>>): this {
        for (const [key, value] of Object.entries(attributes)) this.setAttribute(key, value)
        return this
    }

    /** Renames the span: a request's span takes its route's name once the route is known. */
    rename(name: string): this {
        if (this.#endTime === null) this.#name = name
        return this
    }

    /** Marks the span failed, with a short description and the kind of failure (`error.type`). */
    fail(message: string, type: string): this {
        if (this.#endTime !== null) return this
        this.#status = { code: 'error', message }
        this.#attributes['error.type'] = type
        return this
    }

    /** Ends the span now. Later calls change nothing. */
    end(): void {
        if (this.#endTime === null) this.#endTime = spanClock()
    }
}

/** The span `tracing.span()` gives its work when nothing traces: it records nothing. */
export const noSpan: SpanHandle = Object.freeze({
    traceId: '00000000000000000000000000000000',
    spanId: '0000000000000000',
    setAttribute: () => noSpan,
    setAttributes: () => noSpan,
})
