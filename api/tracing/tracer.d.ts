import type { TraceSampler } from '../config/index.ts';
import { type ActiveSpan, type ScopeApplication, type SpanStarter } from '../scope/index.ts';
import type { SpanProcessor } from './exporter.ts';
export interface TracerOptions {
    readonly app: ScopeApplication;
    readonly processors: readonly SpanProcessor[];
    readonly sampler?: TraceSampler;
    /** The share of new traces the ratio samplers keep, from 0 to 1. */
    readonly ratio?: number;
    /** Told when a processor throws, which never stops the traced work. */
    readonly report?: (error: unknown) => void;
}
/** Makes this application's spans from the framework's tracing channels. */
export declare class Tracer implements SpanStarter {
    #private;
    constructor(options: TracerOptions);
    /** The channels the tracer follows. */
    static get channels(): readonly string[];
    /** Makes the span of a call on `channel`: called by the scope module as the call starts. Never throws. */
    start(channel: string, event: object, parent: ActiveSpan | undefined): ActiveSpan | undefined;
    /** Starts following the channels. */
    listen(): this;
    /** Sends what every processor holds. */
    flush(): Promise<void>;
    /** Stops following the channels, then sends what the processors hold and closes them. */
    close(): Promise<void>;
}
