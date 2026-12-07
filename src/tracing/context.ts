// Trace and span ids, and the W3C Trace Context headers that carry a trace from one process to another: `traceparent`
// (version, trace id, parent span id, flags) and `tracestate` (vendors' own entries, passed on as they came).
import { randomBytes } from 'node:crypto'
import { type ActiveSpan, activeSpan } from '../scope/index.ts'

/** A trace's position in another process: an incoming request's `traceparent`, or a queued job's. */
export interface RemoteContext {
    readonly traceId: string
    readonly spanId: string
    readonly sampled: boolean
    readonly traceState: string | null
}

const zeros = /^0+$/

/** A new trace id: 32 lowercase hex characters, never all zeros. */
export function newTraceId(): string {
    for (;;) {
        const id = randomBytes(16).toString('hex')
        if (!zeros.test(id)) return id
    }
}

/** A new span id: 16 lowercase hex characters, never all zeros. */
export function newSpanId(): string {
    for (;;) {
        const id = randomBytes(8).toString('hex')
        if (!zeros.test(id)) return id
    }
}

/** The `traceparent` header of a span: `00-<trace id>-<span id>-<01 when sampled, else 00>`. */
export function formatTraceparent(span: ActiveSpan): string {
    return `00-${span.traceId}-${span.spanId}-${span.sampled ? '01' : '00'}`
}

const traceparentPattern = /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})(-.*)?$/

/**
 * Reads a `traceparent` header, with its `tracestate`. Null when there is none or it is not valid: version `ff`, ids of
 * zeros, upper case, or a version 00 header with more parts. A later version's extra parts are ignored.
 */
export function parseTraceparent(header: string | null | undefined, traceState: string | null = null): RemoteContext | null {
    if (header === null || header === undefined) return null
    const match = traceparentPattern.exec(header.trim())
    if (match === null) return null
    const [, version, traceId, spanId, flags, rest] = match as unknown as [string, string, string, string, string, string | undefined]
    if (version === 'ff' || (version === '00' && rest !== undefined)) return null
    if (zeros.test(traceId) || zeros.test(spanId)) return null
    const state = traceState?.trim() ?? ''
    return {
        traceId,
        spanId,
        sampled: (Number.parseInt(flags, 16) & 1) === 1,
        traceState: state === '' || state.length > 512 ? null : state,
    }
}

/** The current span's `traceparent`, to pass a trace on to another process; null outside a trace. */
export function currentTraceparent(): string | null {
    const span = activeSpan()
    return span === undefined ? null : formatTraceparent(span)
}
