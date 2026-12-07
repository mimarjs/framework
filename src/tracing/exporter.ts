// The OTLP exporter: span processors, and the one that sends ended spans to a collector as OTLP over HTTP with JSON, in
// batches, in the background. Its queue is bounded: when the collector is slow or down, the oldest spans are dropped
// and counted, and the application never waits for its tracing.
import type { Attributes, AttributeValue, ReadableSpan, SpanKind } from './span.ts'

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
    onStart?(span: ReadableSpan): void | { readonly traceId: string; readonly spanId: string }
    /** Called when a sampled span ends. */
    onEnd(span: ReadableSpan): void
    /** Sends what it holds. Called before the application closes, and by `tracing.flush()`. */
    flush?(): Promise<void>
    /** Sends what it holds and stops. Called when the application closes. */
    close?(): Promise<void>
}

export interface OtlpExporterOptions {
    /** The collector's traces URL: `http://localhost:4318/v1/traces`. */
    readonly endpoint: string
    readonly headers?: Readonly<Record<string, string>>
    /** The service's attributes: `service.name` and the rest. */
    readonly resource: Attributes
    /** The instrumentation scope named in each export. */
    readonly scope: { readonly name: string; readonly version: string }
    /** Milliseconds between exports. */
    readonly delay?: number
    /** Spans kept while they wait; past it the oldest are dropped. */
    readonly maxQueue?: number
    /** Spans per export. */
    readonly maxBatch?: number
    /** Milliseconds an export may take. */
    readonly timeout?: number
    /** Told when exports start failing and when spans start being dropped, once until things are well again. */
    readonly warn?: (message: string, context: Record<string, unknown>) => void
    /** The fetch to send with: tests pass their own. */
    readonly fetch?: typeof fetch
}

const kinds: Record<SpanKind, number> = { internal: 1, server: 2, client: 3, producer: 4, consumer: 5 }

/** Epoch milliseconds with fractions, as the decimal nanoseconds OTLP's JSON takes. */
function nanos(milliseconds: number): string {
    const whole = Math.floor(milliseconds)
    return (BigInt(whole) * 1_000_000n + BigInt(Math.round((milliseconds - whole) * 1_000_000))).toString()
}

function value(item: AttributeValue): Record<string, unknown> {
    if (typeof item === 'string') return { stringValue: item }
    if (typeof item === 'boolean') return { boolValue: item }
    if (typeof item === 'number') return Number.isInteger(item) ? { intValue: String(item) } : { doubleValue: item }
    return { arrayValue: { values: (item as readonly AttributeValue[]).map(value) } }
}

function attributes(from: Attributes): { key: string; value: Record<string, unknown> }[] {
    return Object.entries(from).map(([key, item]) => ({ key, value: value(item) }))
}

/** The OTLP/JSON body of an export: one resource, one instrumentation scope, the spans. */
export function encodeSpans(
    resource: Attributes,
    scope: { readonly name: string; readonly version: string },
    spans: readonly ReadableSpan[],
): object {
    return {
        resourceSpans: [
            {
                resource: { attributes: attributes(resource) },
                scopeSpans: [
                    {
                        scope,
                        spans: spans.map((span) => ({
                            traceId: span.traceId,
                            spanId: span.spanId,
                            ...(span.parentSpanId === null ? {} : { parentSpanId: span.parentSpanId }),
                            ...(span.traceState === null ? {} : { traceState: span.traceState }),
                            name: span.name,
                            kind: kinds[span.kind],
                            startTimeUnixNano: nanos(span.startTime),
                            endTimeUnixNano: nanos(span.endTime ?? span.startTime),
                            attributes: attributes(span.attributes),
                            status: span.status.code === 'error' ? { code: 2, message: span.status.message ?? '' } : {},
                        })),
                    },
                ],
            },
        ],
    }
}

/** Sends ended spans to an OTLP/HTTP collector, as JSON, in batches. */
export class OtlpExporter implements SpanProcessor {
    readonly #options: Required<Omit<OtlpExporterOptions, 'warn' | 'fetch'>>
    readonly #warn: OtlpExporterOptions['warn']
    readonly #fetch: typeof fetch
    readonly #queue: ReadableSpan[] = []
    #timer: NodeJS.Timeout | null = null
    #sending: Promise<void> = Promise.resolve()
    #dropped = 0
    #exported = 0
    #failing = false
    #dropping = false
    #closed = false

    constructor(options: OtlpExporterOptions) {
        this.#options = {
            endpoint: options.endpoint,
            headers: options.headers ?? {},
            resource: options.resource,
            scope: options.scope,
            delay: options.delay ?? 5000,
            maxQueue: options.maxQueue ?? 2048,
            maxBatch: options.maxBatch ?? 512,
            timeout: options.timeout ?? 10_000,
        }
        this.#warn = options.warn
        this.#fetch = options.fetch ?? globalThis.fetch
    }

    /** Spans dropped because the queue was full. */
    get dropped(): number {
        return this.#dropped
    }

    /** Spans the collector accepted. */
    get exported(): number {
        return this.#exported
    }

    /** Spans waiting for an export. */
    get waiting(): number {
        return this.#queue.length
    }

    onEnd(span: ReadableSpan): void {
        if (this.#closed) return
        if (this.#queue.length >= this.#options.maxQueue) {
            this.#queue.shift()
            this.#dropped++
            if (!this.#dropping) {
                this.#dropping = true
                this.#warn?.('Tracing is dropping spans: more ended than the collector took in time.', {
                    endpoint: this.#options.endpoint,
                    maxQueue: this.#options.maxQueue,
                })
            }
        }
        this.#queue.push(span)
        if (this.#queue.length >= this.#options.maxBatch) void this.#send()
        else this.#schedule()
    }

    /** Sends every waiting span, in batches, and resolves when the collector has answered. */
    async flush(): Promise<void> {
        this.#cancel()
        while (this.#queue.length > 0) await this.#send()
        await this.#sending
    }

    async close(): Promise<void> {
        await this.flush()
        this.#closed = true
    }

    #schedule(): void {
        if (this.#timer !== null) return
        this.#timer = setTimeout(() => {
            this.#timer = null
            void this.#send()
        }, this.#options.delay)
        this.#timer.unref()
    }

    #cancel(): void {
        if (this.#timer === null) return
        clearTimeout(this.#timer)
        this.#timer = null
    }

    /** Takes a batch off the queue and sends it after the export before it. */
    #send(): Promise<void> {
        const batch = this.#queue.splice(0, this.#options.maxBatch)
        if (batch.length > 0) this.#sending = this.#sending.then(() => this.#post(batch))
        if (this.#queue.length > 0) this.#schedule()
        else this.#cancel()
        return this.#sending
    }

    async #post(batch: readonly ReadableSpan[]): Promise<void> {
        const { endpoint, headers, resource, scope, timeout } = this.#options
        try {
            const response = await this.#fetch(endpoint, {
                method: 'POST',
                headers: { ...headers, 'content-type': 'application/json' },
                body: JSON.stringify(encodeSpans(resource, scope, batch)),
                signal: AbortSignal.timeout(timeout),
            })
            await response.body?.cancel()
            if (!response.ok) throw new Error(`the collector answered ${response.status}`)
            this.#exported += batch.length
            this.#failing = false
            this.#dropping = false
        } catch (error) {
            if (this.#failing) return
            this.#failing = true
            this.#warn?.('Tracing could not export spans: they were dropped.', {
                endpoint,
                spans: batch.length,
                error: error instanceof Error ? error.message : String(error),
            })
        }
    }
}
