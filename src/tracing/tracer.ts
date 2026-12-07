// The tracer: makes a span of each call traced on a framework channel in this application's units of work, keeps it
// current while the call runs (so the calls it makes are its children), and hands sampled spans to the processors
// (the OTLP exporter, or a bridge). Subsystems publish on their channels and never see the tracer.
import diagnostics from 'node:diagnostics_channel'
import type { TraceSampler } from '../config/index.ts'
import { type ActiveSpan, type ScopeApplication, type SpanStarter, traceChannels } from '../scope/index.ts'
import { newSpanId, newTraceId, type RemoteContext } from './context.ts'
import type { SpanProcessor } from './exporter.ts'
import { type Instrumentation, instrumentations } from './instrumentation.ts'
import { Span } from './span.ts'

export interface TracerOptions {
    readonly app: ScopeApplication
    readonly processors: readonly SpanProcessor[]
    readonly sampler?: TraceSampler
    /** The share of new traces the ratio samplers keep, from 0 to 1. */
    readonly ratio?: number
    /** Told when a processor throws, which never stops the traced work. */
    readonly report?: (error: unknown) => void
}

/** Whether a trace id falls in the share `ratio` keeps: the same answer for the same id, in every service. */
function inRatio(traceId: string, ratio: number): boolean {
    if (ratio >= 1) return true
    if (ratio <= 0) return false
    return Number.parseInt(traceId.slice(-14), 16) / 2 ** 56 < ratio
}

/** Makes this application's spans from the framework's tracing channels. */
export class Tracer implements SpanStarter {
    readonly #options: TracerOptions
    readonly #spans = new WeakMap<object, Span>()
    readonly #byChannel = new Map<string, Instrumentation>()
    readonly #unsubscribe: (() => void)[] = []
    #stop: (() => void) | null = null

    constructor(options: TracerOptions) {
        this.#options = options
        for (const instrumentation of instrumentations) this.#byChannel.set(instrumentation.channel, instrumentation)
    }

    /** The channels the tracer follows. */
    static get channels(): readonly string[] {
        return instrumentations.map((instrumentation) => instrumentation.channel)
    }

    /** Makes the span of a call on `channel`: called by the scope module as the call starts. Never throws. */
    start(channel: string, event: object, parent: ActiveSpan | undefined): ActiveSpan | undefined {
        try {
            return this.#begin(channel, event, parent)
        } catch (error) {
            this.#options.report?.(error)
            return undefined
        }
    }

    /** Starts following the channels. */
    listen(): this {
        if (this.#stop !== null) return this
        this.#stop = traceChannels(this.#options.app, this, Tracer.channels)
        for (const name of Tracer.channels) {
            const channel = diagnostics.tracingChannel(name)
            const handlers = {
                start: () => {},
                end: (event: unknown) => {
                    // A call that threw before it returned a promise ends here; one that returned a promise ends in asyncEnd.
                    if (typeof event === 'object' && event !== null && 'error' in event) this.#finish(name, event)
                },
                asyncStart: () => {},
                asyncEnd: (event: unknown) => this.#finish(name, event as object),
                error: (event: unknown) => this.#failed(name, event as { error: unknown }),
            }
            channel.subscribe(handlers)
            this.#unsubscribe.push(() => channel.unsubscribe(handlers))
        }
        return this
    }

    #sampled(traceId: string, parent: { readonly sampled: boolean } | undefined): boolean {
        const { sampler = 'parentbased_traceidratio', ratio = 1 } = this.#options
        switch (sampler) {
            case 'always_on':
                return true
            case 'always_off':
                return false
            case 'traceidratio':
                return inRatio(traceId, ratio)
            case 'parentbased_always_on':
                return parent?.sampled ?? true
            case 'parentbased_always_off':
                return parent?.sampled ?? false
            case 'parentbased_traceidratio':
                return parent?.sampled ?? inRatio(traceId, ratio)
        }
    }

    #begin(channel: string, event: object, current: ActiveSpan | undefined): ActiveSpan | undefined {
        const instrumentation = this.#byChannel.get(channel)
        if (instrumentation === undefined) return undefined
        let parent: ActiveSpan | RemoteContext | undefined
        let remote = false
        switch (instrumentation.parent) {
            case 'current':
                if (current === undefined) return undefined
                parent = current
                break
            case 'current-or-root':
                parent = current
                break
            case 'remote-or-current': {
                const carried = instrumentation.remote?.(event) ?? null
                remote = carried !== null
                parent = carried ?? current
                break
            }
            case 'remote-or-root': {
                const carried = instrumentation.remote?.(event) ?? null
                remote = carried !== null
                parent = carried ?? undefined
                break
            }
        }
        const traceId = parent?.traceId ?? newTraceId()
        const { name, attributes } = instrumentation.start(event)
        const span = new Span({
            name,
            kind: instrumentation.kind,
            traceId,
            spanId: newSpanId(),
            sampled: this.#sampled(traceId, parent),
            traceState: parent?.traceState ?? null,
            parentSpanId: parent?.spanId ?? null,
            remoteParent: remote,
            attributes,
        })
        this.#spans.set(event, span)
        if (span.sampled) {
            let adopted = false
            for (const processor of this.#options.processors) {
                this.#call(() => {
                    const ids = processor.onStart?.(span)
                    if (ids && !adopted) {
                        span.adopt(ids)
                        adopted = true
                    }
                })
            }
        }
        if (instrumentation.inject !== undefined) this.#call(() => instrumentation.inject?.(event, span))
        return span
    }

    #failed(channel: string, event: { error: unknown }): void {
        const span = this.#spans.get(event)
        if (span === undefined || span.ended) return
        try {
            const instrumentation = this.#byChannel.get(channel)
            if (instrumentation?.error !== undefined) instrumentation.error(event, event.error, span)
            else span.fail('failed', '_OTHER')
        } catch (error) {
            this.#options.report?.(error)
        }
    }

    #finish(channel: string, event: object): void {
        const span = this.#spans.get(event)
        if (span === undefined || span.ended) return
        this.#spans.delete(event)
        try {
            if (!('error' in event)) this.#byChannel.get(channel)?.end?.(event, span)
        } catch (error) {
            this.#options.report?.(error)
        }
        span.end()
        if (span.sampled) {
            for (const processor of this.#options.processors) this.#call(() => processor.onEnd(span))
        }
    }

    #call(work: () => void): void {
        try {
            work()
        } catch (error) {
            this.#options.report?.(error)
        }
    }

    /** Sends what every processor holds. */
    async flush(): Promise<void> {
        await Promise.all(this.#options.processors.map((processor) => processor.flush?.()))
    }

    /** Stops following the channels, then sends what the processors hold and closes them. */
    async close(): Promise<void> {
        this.#stop?.()
        this.#stop = null
        for (const unsubscribe of this.#unsubscribe.splice(0)) unsubscribe()
        for (const processor of this.#options.processors) {
            try {
                await (processor.close ?? processor.flush)?.call(processor)
            } catch (error) {
                this.#options.report?.(error)
            }
        }
    }
}
